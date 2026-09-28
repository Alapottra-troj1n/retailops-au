import { generateTimesheets } from '@/lib/timesheet-engine';
import {
    isLockedTimesheet,
    loadApprovedLock,
    lockKey,
    LOCKED_STATUS_FILTER,
    withoutLocked,
    writeGeneratedTimesheets,
} from '@/lib/timesheet-approved-lock';
import { logAudit } from '@/lib/audit';
import { shiftDateKey } from '@/lib/calendar-period';
import type { TimeSheetInsert } from '@/types/database';
import { normaliseTimesheetSettings, TIMESHEET_SETTINGS_COLUMNS } from '@/lib/timesheet-settings';
import { generationWindow, isGenerationDue, type GenerationWindow } from '@/lib/timesheet-schedule';
import { getDateInTimezone, resolveTimezone } from '@/lib/timezone-utils';
import type { SupabaseClient } from '@supabase/supabase-js';

/* ============================================
   The scheduled generation run for ONE business

   Called by the hourly cron for every business, and by the owner's
   "Generate now" button for theirs. Both go through the same function so
   the window, the approved-row lock and the marker update cannot drift.

   `supabase` must be the ADMIN client. The cron has no session, and the
   engine reads Employee, AttendanceLog and Shift, all behind authenticated-
   only RLS — the exact gap that had the cron reporting "generated 0" for
   ten weeks.
   ============================================ */

/** The Business columns the runner needs: identity, timezone and the schedule. */
export const BUSINESS_SCHEDULE_SELECT = ['business_id', 'business_name', 'timezone', ...TIMESHEET_SETTINGS_COLUMNS].join(', ');

export type BusinessScheduleRow = {
    business_id: string;
    business_name?: string | null;
    timezone?: string | null;
} & Record<string, unknown>;

export type AutoRunOutcome = {
    business_id: string;
    /** Business-local date the run was evaluated on. */
    today: string;
    due: boolean;
    ran: boolean;
    window: GenerationWindow | null;
    generated: number;
    /** Rows left alone because they are approved, rejected or paid (incl. locked mid-run). */
    skippedApproved: number;
    /** The marker after this run, when it moved. */
    generated_through?: string;
    /** Older unapproved rows whose ROSTERED snapshot was brought up to date (5.3). */
    refreshed?: number;
    /** Stale system "Absent" rows removed because their shift is gone (5.3). */
    removedStale?: number;
    error?: string;
};

/**
 * How far behind the new window a scheduled run re-checks already generated,
 * unapproved days for roster changes. Two weeks covers a fortnightly pay
 * cycle, which is when those rows are reviewed and approved.
 */
export const REFRESH_LOOKBACK_DAYS = 14;

/** An existing timesheet row, as far as the refresh needs it. */
export type ExistingTimesheet = {
    timesheet_id: string;
    employee_id: string;
    date: string;
    status: string | null;
    paid_in_payroll_id?: string | null;
    rostered_start: string | null;
    rostered_end: string | null;
    rostered_hours: number | null;
    actual_hours: number | null;
    actual_start?: string | null;
    gross_pay?: number | null;
    flags: string | null;
    notes: string | null;
};

/** The only columns a roster-change refresh may write. */
export type RosterSnapshot = Pick<ExistingTimesheet, 'rostered_start' | 'rostered_end' | 'rostered_hours'>;

/** One stale row's roster snapshot, before and after. */
export type RosterRefresh = { timesheet_id: string; before: RosterSnapshot; after: RosterSnapshot };

/** The engine's "no attendance for a rostered shift" row, and nothing else. */
export function isSystemAbsentRow(row: Pick<ExistingTimesheet, 'flags' | 'notes' | 'actual_hours'>): boolean {
    return String(row.flags ?? '').trim() === 'Absent'
        && String(row.notes ?? '').startsWith('System: Scheduled shift')
        && Number(row.actual_hours ?? 0) === 0;
}

/** Approved, rejected or paid: a payroll record that generation must never rewrite. */
export function isLockedRow(row: Pick<ExistingTimesheet, 'status' | 'paid_in_payroll_id'>): boolean {
    return isLockedTimesheet(row);
}

/** A stale system Absent row that may be deleted: pending, unpaid, $0, no attendance. */
function isDeletableAbsentRow(row: ExistingTimesheet): boolean {
    return row.status === 'pending'
        && !row.paid_in_payroll_id
        && isSystemAbsentRow(row)
        && !row.actual_start
        && Number(row.gross_pay ?? 0) === 0;
}

const snapshotOf = (r: RosterSnapshot | TimeSheetInsert): RosterSnapshot => ({
    rostered_start: (r.rostered_start ?? null) as string | null,
    rostered_end: (r.rostered_end ?? null) as string | null,
    rostered_hours: (r.rostered_hours ?? null) as number | null,
});

const sameRosterSnapshot = (existing: RosterSnapshot, fresh: RosterSnapshot) =>
    String(existing.rostered_start ?? '').slice(0, 8) === String(fresh.rostered_start ?? '').slice(0, 8) &&
    String(existing.rostered_end ?? '').slice(0, 8) === String(fresh.rostered_end ?? '').slice(0, 8) &&
    Number(existing.rostered_hours ?? 0).toFixed(2) === Number(fresh.rostered_hours ?? 0).toFixed(2);

/**
 * Decide which already-generated rows are stale (ROSTER_AUDIT 5.3).
 *
 *  - An unlocked (not approved, not rejected, unpaid) row whose roster
 *    snapshot no longer matches what the engine now produces for that day
 *    gets ONLY its rostered_start / rostered_end / rostered_hours refreshed.
 *    Actual hours, pay, status, approval and notes are never touched: those
 *    may be a manager's correction, and a regenerated row may carry an
 *    engine auto-approval that no refresh must ever apply.
 *  - A pending, unpaid, $0 system "Absent" row for a day the engine no longer
 *    produces anything for is DELETED: its shift was deleted or moved away,
 *    and it would otherwise sit in the review queue as a no-show forever.
 *  - Everything else is left exactly as it is.
 *
 * Pure, so the payroll-sensitive rule is unit-tested on its own.
 */
export function planStaleRefresh(
    existing: ExistingTimesheet[],
    fresh: TimeSheetInsert[]
): { refreshes: RosterRefresh[]; deletes: string[] } {
    const freshByKey = new Map(fresh.map(r => [lockKey(r), r]));
    const refreshes: RosterRefresh[] = [];
    const deletes: string[] = [];

    for (const row of existing) {
        if (isLockedRow(row)) continue;
        const next = freshByKey.get(lockKey(row));

        if (next) {
            const after = snapshotOf(next);
            if (!sameRosterSnapshot(row, after)) {
                refreshes.push({ timesheet_id: row.timesheet_id, before: snapshotOf(row), after });
            }
        } else if (isDeletableAbsentRow(row)) {
            deletes.push(row.timesheet_id);
        }
    }

    return { refreshes, deletes };
}

type Writer = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    from: (table: string) => any;
};

/**
 * Apply roster-snapshot refreshes with a guarded UPDATE per row: only the
 * three rostered_* columns, and only while the row is still unlocked and
 * unpaid at write time. Each row actually changed gets an audit entry.
 */
export async function applyRosterRefreshes(
    supabase: Writer,
    businessId: string,
    refreshes: RosterRefresh[],
    changedBy: string | null
): Promise<{ refreshed: number; skipped: number; error?: string }> {
    let refreshed = 0;
    let skipped = 0;
    for (const r of refreshes) {
        const { data, error } = await supabase
            .from('TimeSheet')
            .update({ ...r.after, updated_at: new Date().toISOString() })
            .eq('timesheet_id', r.timesheet_id)
            .eq('business_id', businessId)
            .not('status', 'in', LOCKED_STATUS_FILTER)
            .is('paid_in_payroll_id', null)
            .select('timesheet_id');
        if (error) return { refreshed, skipped, error: error.message };
        if (!data || data.length === 0) { skipped += 1; continue; }
        refreshed += 1;
        await logAudit({
            businessId,
            tableName: 'TimeSheet',
            recordId: r.timesheet_id,
            action: 'UPDATE',
            changedBy,
            beforeValue: r.before,
            afterValue: r.after,
            reason: 'System: rostered shift changed after this timesheet was generated; rostered times refreshed (actual hours and pay unchanged).',
        });
    }
    return { refreshed, skipped };
}

/**
 * Delete stale system "Absent" rows, guarded at write time (pending, unpaid,
 * no hours, $0), with an audit entry per row actually removed.
 */
export async function removeStaleAbsentRows(
    supabase: Writer,
    businessId: string,
    ids: string[],
    rowsById: Map<string, ExistingTimesheet>,
    changedBy: string | null
): Promise<{ removed: number; error?: string }> {
    if (ids.length === 0) return { removed: 0 };
    const { data, error } = await supabase
        .from('TimeSheet')
        .delete()
        .eq('business_id', businessId)
        .eq('status', 'pending')
        .is('paid_in_payroll_id', null)
        .eq('actual_hours', 0)
        .eq('gross_pay', 0)
        .is('actual_start', null)
        .in('timesheet_id', ids)
        .select('timesheet_id');
    if (error) return { removed: 0, error: error.message };
    const removedIds = ((data ?? []) as Array<{ timesheet_id: string }>).map(r => r.timesheet_id);
    for (const id of removedIds) {
        await logAudit({
            businessId,
            tableName: 'TimeSheet',
            recordId: id,
            action: 'DELETE',
            changedBy,
            beforeValue: rowsById.get(id) ?? null,
            reason: 'System: "Absent" timesheet removed because its rostered shift no longer exists.',
        });
    }
    return { removed: removedIds.length };
}

/**
 * Every existing timesheet in a window, plus the set of PAID keys, which join
 * the approved lock. Paginated like the lock; a read error is returned so the
 * caller fails closed.
 */
export async function loadRefreshCandidates(
    supabase: Writer,
    businessId: string,
    startDate: string,
    endDate: string,
    employeeIds?: string[]
): Promise<{ rows: ExistingTimesheet[]; paid: Set<string> } | { error: string }> {
    const rows: ExistingTimesheet[] = [];
    const paid = new Set<string>();
    const PAGE = 1000;

    for (let from = 0; ; from += PAGE) {
        let query = supabase
            .from('TimeSheet')
            .select('timesheet_id, employee_id, date, status, paid_in_payroll_id, rostered_start, rostered_end, rostered_hours, actual_hours, actual_start, gross_pay, flags, notes')
            .eq('business_id', businessId)
            .gte('date', startDate)
            .lte('date', endDate);
        if (employeeIds && employeeIds.length > 0) query = query.in('employee_id', employeeIds);

        const { data, error } = await query.order('timesheet_id').range(from, from + PAGE - 1);
        if (error) return { error: error.message };

        const page = (data ?? []) as ExistingTimesheet[];
        for (const row of page) {
            if (row.paid_in_payroll_id) paid.add(lockKey(row));
            rows.push(row);
        }
        if (page.length < PAGE) break;
    }

    return { rows, paid };
}

/** Minutes since local midnight of `now` in a business's timezone. */
export function localMinuteOfDay(now: Date, timezone: string): number {
    const parts = new Intl.DateTimeFormat('en-AU', {
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: timezone,
    }).formatToParts(now);
    const read = (type: string) => Number(parts.find(p => p.type === type)?.value.replace(/\D/g, '') || 0);
    return (read('hour') % 24) * 60 + read('minute');
}

export async function runScheduledGeneration(
    supabase: SupabaseClient,
    business: BusinessScheduleRow,
    options: { now?: Date; force?: boolean } = {}
): Promise<AutoRunOutcome> {
    const now = options.now ?? new Date();
    const timezone = resolveTimezone(business.timezone);
    const today = getDateInTimezone(now.toISOString(), timezone);
    const nowMinutes = localMinuteOfDay(now, timezone);
    const settings = normaliseTimesheetSettings(business);

    const base: AutoRunOutcome = {
        business_id: business.business_id,
        today,
        due: false,
        ran: false,
        window: null,
        generated: 0,
        skippedApproved: 0,
    };

    const due = options.force || isGenerationDue(settings, today, nowMinutes);
    if (!due) return base;
    base.due = true;

    const window = generationWindow(settings, today);
    if (!window) return base; // Yesterday is already covered.
    base.window = window;

    const lock = await loadApprovedLock(supabase, business.business_id, window.start, window.end);
    if ('error' in lock) {
        // Fail closed: writing without the lock is what destroys approvals.
        return { ...base, error: `Could not check approved timesheets: ${lock.error}` };
    }

    const generated = await generateTimesheets(business.business_id, window.start, window.end, undefined, supabase);

    // ROSTER_AUDIT 5.3 — days already generated drift from the roster when a
    // shift is edited, deleted or reassigned afterwards. Look back over the
    // recent past and bring the ROSTERED snapshot of unlocked rows back in
    // line. Approved, rejected or paid rows are never touched.
    const refreshStart = shiftDateKey(window.start, -REFRESH_LOOKBACK_DAYS);
    const candidates = await loadRefreshCandidates(supabase, business.business_id, refreshStart, window.end);
    if ('error' in candidates) {
        // Fail closed, like the lock: without it a paid row could be rewritten.
        return { ...base, error: `Could not read existing timesheets: ${candidates.error}` };
    }

    // Paid and locked rows already in the main window join the lock.
    for (const key of candidates.paid) lock.locked.add(key);
    for (const r of candidates.rows) if (isLockedRow(r)) lock.locked.add(lockKey(r));
    const { rows, skippedApproved } = withoutLocked(generated, lock.locked);
    base.skippedApproved = skippedApproved;

    const inWindow = candidates.rows.filter(r => String(r.date).slice(0, 10) >= window.start);
    const existingIds = new Map(inWindow.map(r => [lockKey(r), r.timesheet_id]));
    const rowsById = new Map(candidates.rows.map(r => [r.timesheet_id, r]));

    let refreshes: RosterRefresh[] = [];
    const staleIds: string[] = [];
    const lookbackEnd = shiftDateKey(window.start, -1);
    const lookbackRows = candidates.rows.filter(r => String(r.date).slice(0, 10) <= lookbackEnd);

    if (lookbackRows.some(r => !isLockedRow(r))) {
        // Only the rostered_* columns of this regeneration are ever used — its
        // status (possibly an engine auto-approval), hours and pay are ignored.
        const regenerated = await generateTimesheets(business.business_id, refreshStart, lookbackEnd, undefined, supabase);
        const plan = planStaleRefresh(lookbackRows, regenerated);
        refreshes = plan.refreshes;
        staleIds.push(...plan.deletes);
    }
    // Stale "Absent" rows inside the main window (e.g. from an earlier manual
    // Generate, before the shift was deleted) go too.
    staleIds.push(...planStaleRefresh(inWindow, generated).deletes);

    // Normal window generation: existing rows by guarded UPDATE, new rows by
    // conflict-ignoring INSERT, so a row locked mid-run is never overwritten.
    if (rows.length > 0) {
        const write = await writeGeneratedTimesheets(supabase, business.business_id, rows, existingIds);
        if (write.error) return { ...base, error: `Write failed: ${write.error}` };
        base.generated = rows.length - write.skippedLocked;
        base.skippedApproved += write.skippedLocked;
    }

    if (refreshes.length > 0) {
        const applied = await applyRosterRefreshes(supabase, business.business_id, refreshes, null);
        if (applied.error) return { ...base, error: `Roster refresh failed: ${applied.error}` };
        base.refreshed = applied.refreshed;
    }

    if (staleIds.length > 0) {
        const removed = await removeStaleAbsentRows(supabase, business.business_id, staleIds, rowsById, null);
        if (removed.error) return { ...base, error: `Could not remove stale timesheets: ${removed.error}` };
        base.removedStale = removed.removed;
    }

    // Advance the marker only once the rows are safely written, so a failed
    // write is retried on the next tick rather than skipped forever.
    const { error: markError } = await supabase
        .from('Business')
        .update({ timesheet_generated_through: window.end })
        .eq('business_id', business.business_id);
    if (markError) return { ...base, ran: true, error: `Generated, but could not record progress: ${markError.message}` };

    return { ...base, ran: true, generated_through: window.end };
}
