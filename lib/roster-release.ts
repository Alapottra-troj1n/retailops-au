import { resyncShiftTasksSafely } from '@/lib/checklist-engine';
import { createNotification, formatShiftDay, formatShiftTimes } from '@/lib/notifications';
import { businessNow, hasShiftStarted } from '@/lib/business-time';
import {
    addMinutesLocal,
    clockInWindow,
    isTaskTouched,
    isWithinEarlyStartWindow,
    releaseBlocker,
    type ReleaseBlock,
    type ShiftWorkEvidence,
} from '@/lib/roster-rules';

/**
 * Taking shifts off someone who can no longer work them — deactivation
 * (ROSTER_AUDIT 5.2), hard delete (5.13) and approved leave (LEAVE_REPORT
 * policy B) — and telling the people who have to cover them.
 *
 * Only shifts nobody is working yet are released: not started by the
 * business's clock, starting MORE than four hours from now (staff may clock in
 * and tick tasks from four hours before the start — MAX_EARLY_START_MS), with
 * no clock-in for them and no task acted on. A shift already worked or under
 * way is a record of what happened (and the input to someone's timesheet); it
 * keeps its employee and is reported back as kept.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from: (table: string) => any };

export type ReleasedShift = {
    shift_id: string;
    shift_date: string;
    start_time: string;
    end_time: string;
    shift_status?: string | null;
};

/** A shift that was NOT released because it is (about to be) worked. */
export type KeptShift = ReleasedShift & { reason: ReleaseBlock };

/**
 * The shifts from `shifts` that have not started yet at `nowLocal` and whose
 * early-start window (four hours before the start) has not opened either — a
 * shift inside it may already have someone clocked in. Pure: the clock-in and
 * task checks need the database (screenReleasableShifts).
 */
export function futureShiftsOnly<T extends { start_time?: string | null }>(shifts: T[], nowLocal: string): T[] {
    return shifts.filter(s =>
        !!s.start_time &&
        !hasShiftStarted(s, nowLocal) &&
        !isWithinEarlyStartWindow(s, nowLocal)
    );
}

/** The business's timezone, read through `db` (falls back to the default). */
async function readBusinessTimezone(db: Db, businessId: string): Promise<string | null> {
    try {
        const { data } = await db.from('Business').select('timezone').eq('business_id', businessId).maybeSingle();
        return (data as { timezone?: string | null } | null)?.timezone ?? null;
    } catch {
        return null;
    }
}

/**
 * For each shift, the evidence that it is already being worked: clock-ins
 * of its employee (as business-local wall-clock) that fall in its window, and
 * its tasks that were acted on.
 *
 * @throws on a failed read — "nobody is working it" must not be decided
 *         because the database did not answer.
 */
export async function loadShiftWorkEvidence(
    db: Db,
    businessId: string,
    shifts: Array<{ shift_id: string; employee_id?: string | null; start_time: string; end_time: string }>,
    timezone?: string | null
): Promise<Map<string, ShiftWorkEvidence>> {
    const out = new Map<string, ShiftWorkEvidence>();
    if (shifts.length === 0) return out;
    for (const s of shifts) out.set(s.shift_id, { clockInsLocal: [], tasks: [] });

    const { data: tasks, error: taskError } = await db
        .from('ShiftChecklistItem')
        .select('shift_id, status, proof_image_url, completed_at')
        .eq('business_id', businessId)
        .in('shift_id', shifts.map(s => s.shift_id))
        .or('status.neq.pending,proof_image_url.not.is.null,completed_at.not.is.null');
    if (taskError) throw new Error(`Failed to check the shifts' tasks: ${taskError.message}`);
    for (const t of (tasks ?? []) as Array<{ shift_id: string; status?: string | null; proof_image_url?: string | null; completed_at?: string | null }>) {
        if (isTaskTouched(t)) out.get(t.shift_id)?.tasks?.push(t);
    }

    const assigned = shifts.filter(s => s.employee_id);
    if (assigned.length > 0) {
        const tz = timezone ?? (await readBusinessTimezone(db, businessId));
        const windows = assigned.map(s => clockInWindow(s));
        const from = windows.map(w => w.from).sort()[0];
        const to = windows.map(w => w.to).sort()[windows.length - 1];
        // AttendanceLog.timestamp is a real instant; the window is local
        // wall-clock. Widen by the largest UTC offset either way, then compare
        // each clock-in in business-local time.
        const { data: logs, error: logError } = await db
            .from('AttendanceLog')
            .select('employee_id, timestamp')
            .eq('business_id', businessId)
            .eq('event_type', 'CLOCK_IN')
            .in('employee_id', Array.from(new Set(assigned.map(s => s.employee_id as string))))
            .gte('timestamp', `${addMinutesLocal(from, -15 * 60)}Z`)
            .lte('timestamp', `${addMinutesLocal(to, 15 * 60)}Z`);
        if (logError) throw new Error(`Failed to check clock-ins: ${logError.message}`);
        for (const log of (logs ?? []) as Array<{ employee_id: string; timestamp: string }>) {
            const local = businessNow(tz, new Date(log.timestamp));
            for (const s of assigned) {
                if (s.employee_id === log.employee_id) out.get(s.shift_id)?.clockInsLocal?.push(local);
            }
        }
    }
    return out;
}

/**
 * Split not-yet-released shifts into those that may be released and those
 * kept because they are (about to be) worked. See releaseBlocker.
 *
 * @throws when the clock-in / task reads fail.
 */
export async function screenReleasableShifts<T extends ReleasedShift & { employee_id?: string | null }>(
    db: Db,
    businessId: string,
    shifts: T[],
    nowLocal: string,
    timezone?: string | null
): Promise<{ releasable: T[]; kept: Array<T & { reason: ReleaseBlock }> }> {
    const evidence = await loadShiftWorkEvidence(db, businessId, shifts, timezone);
    const releasable: T[] = [];
    const kept: Array<T & { reason: ReleaseBlock }> = [];
    for (const s of shifts) {
        const reason = releaseBlocker(s, nowLocal, evidence.get(s.shift_id));
        if (reason) kept.push({ ...s, reason });
        else releasable.push(s);
    }
    return { releasable, kept };
}

/** "Mon 7 Sep 09:00–17:00, Tue 8 Sep 22:00–06:00" — at most `max`, then "and N more". */
export function describeShifts(shifts: ReleasedShift[], max = 4): string {
    const sorted = [...shifts].sort((a, b) => String(a.start_time).localeCompare(String(b.start_time)));
    const shown = sorted.slice(0, max).map(s => `${formatShiftDay(s.start_time || s.shift_date)} ${formatShiftTimes(s.start_time, s.end_time)}`);
    const more = sorted.length - shown.length;
    return more > 0 ? `${shown.join(', ')} and ${more} more` : shown.join(', ');
}

/**
 * Unassign every shift an employee holds that nobody is working yet (see
 * releaseBlocker), and cancel every swap or transfer request still in flight
 * that involves them or those shifts. Task lists are re-synced for the
 * now-unassigned shifts. Not-started shifts that are kept — inside the
 * early-start window, clocked in, or with tasks acted on — come back in
 * `kept`, so the caller can say they still need handling.
 */
export async function releaseFutureShifts(
    db: Db,
    businessId: string,
    employeeId: string,
    nowLocal: string,
    opts: { timezone?: string | null } = {}
): Promise<{ released: ReleasedShift[]; kept: KeptShift[]; cancelledSwaps: number; error?: string }> {
    const { data: upcoming, error: readError } = await db
        .from('Shift')
        .select('shift_id, shift_date, start_time, end_time, shift_status, employee_id')
        .eq('business_id', businessId)
        .eq('employee_id', employeeId)
        .gt('start_time', nowLocal);
    if (readError) return { released: [], kept: [], cancelledSwaps: 0, error: readError.message };

    let screened;
    try {
        screened = await screenReleasableShifts(
            db, businessId, (upcoming ?? []) as Array<ReleasedShift & { employee_id?: string | null }>, nowLocal, opts.timezone
        );
    } catch (err) {
        return { released: [], kept: [], cancelledSwaps: 0, error: err instanceof Error ? err.message : String(err) };
    }
    const strip = <S extends ReleasedShift>(s: S): ReleasedShift => ({
        shift_id: s.shift_id, shift_date: s.shift_date, start_time: s.start_time, end_time: s.end_time, shift_status: s.shift_status,
    });
    const kept: KeptShift[] = screened.kept.map(s => ({ ...strip(s), reason: s.reason }));
    const toRelease = screened.releasable.map(strip);
    let released: ReleasedShift[] = [];

    if (toRelease.length > 0) {
        const ids = toRelease.map(s => s.shift_id);
        const { error: updateError } = await db
            .from('Shift')
            .update({ employee_id: null, updated_at: new Date().toISOString() })
            .eq('business_id', businessId)
            .eq('employee_id', employeeId)
            .in('shift_id', ids);
        if (updateError) return { released: [], kept, cancelledSwaps: 0, error: updateError.message };
        released = toRelease;
        await resyncShiftTasksSafely(ids, businessId, db as never);
    }

    const cancelledSwaps = await cancelPendingSwaps(db, businessId, employeeId, released.map(s => s.shift_id));
    return { released, kept, cancelledSwaps };
}

/**
 * Cancel the in-flight swap/transfer requests an employee is party to, or
 * that offer one of `shiftIds`. Pass `employeeId: null` to cancel only the
 * requests about `shiftIds` (leave approval: the person stays employed, only
 * the released shifts' swaps are moot). Returns how many were cancelled (0 on
 * error; a stale request also expires on its own once its shift starts).
 */
export async function cancelPendingSwaps(db: Db, businessId: string, employeeId: string | null, shiftIds: string[] = []): Promise<number> {
    const safe = (v: string) => String(v).replace(/[^A-Za-z0-9_-]/g, '');
    const clauses = employeeId ? [`requester_id.eq.${safe(employeeId)}`, `target_employee_id.eq.${safe(employeeId)}`] : [];
    if (shiftIds.length > 0) {
        const list = shiftIds.map(safe).join(',');
        clauses.push(`shift_id.in.(${list})`, `target_shift_id.in.(${list})`);
    }
    if (clauses.length === 0) return 0;

    const { data, error } = await db
        .from('ShiftSwapRequest')
        .update({ status: 'cancelled', updated_at: new Date().toISOString() })
        .eq('business_id', businessId)
        .in('status', ['pending_acceptance', 'pending_approval'])
        .or(clauses.join(','))
        .select('request_id');
    if (error) {
        console.error('[roster-release] Could not cancel pending swaps:', error.message);
        return 0;
    }
    return Array.isArray(data) ? data.length : 0;
}

/**
 * Tell the owner and managers that shifts are now open and need someone.
 * Everyone is notified regardless of the "notify managers about shifts"
 * switch: an uncovered shift is an operational problem, not a courtesy ping.
 */
export async function notifyShiftsReleased(
    db: Db,
    params: {
        businessId: string;
        shifts: ReleasedShift[];
        employeeName: string;
        why: string;
        actorUserId?: string | null;
    }
): Promise<void> {
    const { businessId, shifts, employeeName, why, actorUserId } = params;
    if (shifts.length === 0) return;

    try {
        const { data: managers } = await db
            .from('User')
            .select('user_id')
            .eq('business_id', businessId)
            .in('role', ['owner', 'manager']);

        const recipients = ((managers ?? []) as Array<{ user_id: string | null }>)
            .map(m => m.user_id)
            .filter((id): id is string => !!id && id !== actorUserId);
        if (recipients.length === 0) return;

        const n = shifts.length;
        await createNotification({
            business_id: businessId,
            user_ids: recipients,
            actor_id: actorUserId ?? null,
            type: 'SHIFT_RELEASED',
            title: `${n} shift${n === 1 ? '' : 's'} need${n === 1 ? 's' : ''} covering`,
            message: `${employeeName}'s upcoming shift${n === 1 ? ' was' : 's were'} unassigned (${why}): ${describeShifts(shifts)}. Reassign ${n === 1 ? 'it' : 'them'} from the roster.`,
            entity_type: 'shift',
            entity_id: shifts[0].shift_id,
            link_url: '/manager/roster',
        });
    } catch (err) {
        console.error('[roster-release] Could not notify managers of released shifts:', err);
    }
}
