import type { SupabaseClient } from '@supabase/supabase-js';
import { checkShiftConflictWithLeave } from '@/lib/leave-logic';
import { addDaysToDate, hasShiftStarted, localDateOf, minutesBetweenLocal, normalizeLocalTimestamp } from '@/lib/business-time';

/**
 * Shared rules for shift swaps, transfers and pool claims (ROSTER_AUDIT 5.5–5.7).
 *
 * Creating a request, accepting it and approving it used to check different
 * things — and approval checked almost nothing, acting on whatever the shifts
 * looked like when the request was made. Every step now asks the same
 * questions of the CURRENT shift rows, by the business's clock.
 */

/** A request still in flight. Everything else is history. */
export const ACTIVE_SWAP_STATUSES = ['pending_acceptance', 'pending_approval'] as const;

export function isActiveSwap(status: string | null | undefined): boolean {
    return (ACTIVE_SWAP_STATUSES as readonly string[]).includes(String(status));
}

/** Lead time a new request needs before the shift starts (matches lib/shift-utils SWAP_MIN_LEAD_MINUTES). */
export const SWAP_LEAD_MINUTES = 120;

type ShiftLike = {
    shift_id?: string;
    employee_id?: string | null;
    start_time?: string | null;
    end_time?: string | null;
    shift_date?: string | null;
    shift_status?: string | null;
};

/**
 * Has an in-flight request run out of time? Pending and either shift has
 * started, by the business's wall clock. Such a request can no longer be
 * acted on and is shown and stored as 'expired'.
 */
export function isSwapStale(
    swap: { status?: string | null },
    shifts: Array<ShiftLike | null | undefined>,
    nowLocal: string
): boolean {
    if (!isActiveSwap(swap.status)) return false;
    return shifts.some(s => !!s && hasShiftStarted(s, nowLocal));
}

/** Why a shift cannot be offered right now, or null. Business-local times throughout (§6). */
export function offerTimingError(shift: ShiftLike, nowLocal: string, leadMinutes = SWAP_LEAD_MINUTES): string | null {
    if (!shift.start_time) return 'This shift has no start time.';
    if (hasShiftStarted(shift, nowLocal)) return 'Cannot swap a shift that has already started or passed.';
    if (minutesBetweenLocal(nowLocal, shift.start_time) < leadMinutes) {
        return 'Swap requests must be made at least 2 hours before the shift starts.';
    }
    return null;
}

/** Strict overlap: back-to-back shifts (one ends 14:00, next starts 14:00) do not clash. */
export function shiftsOverlap(a: ShiftLike, b: ShiftLike): boolean {
    if (!a.start_time || !a.end_time || !b.start_time || !b.end_time) return false;
    return normalizeLocalTimestamp(a.start_time) < normalizeLocalTimestamp(b.end_time)
        && normalizeLocalTimestamp(b.start_time) < normalizeLocalTimestamp(a.end_time);
}

/**
 * The calendar days a shift touches, for the approved-leave check: its start
 * day through its end day (both, for an overnight shift). A shift ending
 * exactly at midnight does not touch the next day. Shared by the swap API
 * (receiverProblem) and the colleague picker (GET /api/employees), so the
 * picker never offers someone the API will then refuse.
 */
export function shiftLeaveDays(shift: ShiftLike): { firstDay: string; lastDay: string } {
    const firstDay = localDateOf(shift.start_time || shift.shift_date);
    let lastDay = firstDay;
    if (shift.end_time) {
        const end = normalizeLocalTimestamp(shift.end_time);
        lastDay = end.slice(0, 10);
        if (end.slice(11, 19) === '00:00:00' && lastDay > firstDay) lastDay = addDaysToDate(lastDay, -1);
        if (lastDay < firstDay) lastDay = firstDay;
    }
    return { firstDay, lastDay };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from: (table: string) => any };

/**
 * Can `employeeId` take `shift`? Active, no approved leave across the shift's
 * dates (both, for an overnight shift), and no overlapping PUBLISHED shift of
 * their own other than the ones they are giving away in the same move.
 *
 * Drafts do not count: the colleague picker only hides people with a
 * published overlap (a draft is unannounced — refusing because of one would
 * reveal it, 9.12), and the two must apply the same rule.
 *
 * Returns a user-facing reason, or null when they can.
 * @throws LeaveConflictCheckError when leave cannot be read — callers answer 503.
 */
export async function receiverProblem(
    db: Db,
    businessId: string,
    employeeId: string,
    shift: ShiftLike,
    opts: { exclude?: Array<string | null | undefined>; who?: string; leaveDb?: SupabaseClient } = {}
): Promise<string | null> {
    const who = opts.who ?? 'This person';
    const you = who === 'You';
    const be = you ? 'are' : 'is';

    const { data: emp } = await db
        .from('Employee')
        .select('employee_id, status')
        .eq('employee_id', employeeId)
        .eq('business_id', businessId)
        .maybeSingle();
    if (!emp) return `${who} was not found.`;
    if (emp.status && emp.status !== 'active') return `${who} ${be} no longer active.`;

    const { firstDay, lastDay } = shiftLeaveDays(shift);
    // opts.leaveDb: read leave through a given client instead of the caller's
    // session. The WhatsApp assistant has no session; it passes the admin
    // client only where the session would see the same rows (an owner deciding).
    const leave = await checkShiftConflictWithLeave(businessId, employeeId, firstDay, lastDay, opts.leaveDb);
    if (leave.length > 0) {
        const name = leave[0]?.LeaveType?.name;
        return `${who} ${be} on approved ${name ? `${name} ` : ''}leave on that day.`;
    }

    let q = db
        .from('Shift')
        .select('shift_id, start_time, end_time')
        .eq('business_id', businessId)
        .eq('employee_id', employeeId)
        .eq('shift_status', 'published')
        .lt('start_time', shift.end_time)
        .gt('end_time', shift.start_time);
    for (const id of (opts.exclude ?? []).filter(Boolean) as string[]) q = q.neq('shift_id', id);
    const { data: clashes, error } = await q;
    if (error) throw new Error(`Overlap check failed: ${error.message}`);
    if (Array.isArray(clashes) && clashes.some(c => c.shift_id !== shift.shift_id)) {
        return `${who} already ${you ? 'have' : 'has'} a shift that overlaps this one.`;
    }

    return null;
}
