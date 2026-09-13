import { getDateInTimezone, resolveTimezone } from '@/lib/timezone-utils';
import { shiftDateKey } from '@/lib/calendar-period';

/* ============================================
   The approved-timesheet lock, shared by every generator

   Generation upserts every column — including `status`, `approved_by` and
   `approved_at`, which the engine emits as pending/null — so a re-run over an
   approved timesheet silently discards the approval. The manual Generate route
   has guarded against that since 7.8; the nightly cron did not (audit finding
   3), and once auto-approval exists the cron's own output is what it would be
   destroying. One helper, so the two cannot disagree again.
   ============================================ */

/** The two fields the lock key is built from. */
export type DatedRow = { employee_id: string; date: string | Date };

/** `employee|YYYY-MM-DD` — the upsert's conflict key, as a string. */
export function lockKey(row: DatedRow): string {
    return `${row.employee_id}|${String(row.date).slice(0, 10)}`;
}

/** Anything with a PostgREST-shaped `from()` — the server client or the admin client. */
type LockClient = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    from: (table: string) => any;
};

/**
 * Every `employee|date` in the window that is already APPROVED.
 *
 * Paginated: PostgREST caps a response at 1000 rows, and 92 days across a
 * full roster exceeds that. A truncated list would leave the approvals it
 * omitted unprotected — the precise failure this exists to prevent — so a
 * read error is returned, never swallowed: callers must fail closed.
 */
export async function loadApprovedLock(
    supabase: LockClient,
    businessId: string,
    startDate: string,
    endDate: string,
    employeeIds?: string[]
): Promise<{ locked: Set<string> } | { error: string }> {
    const locked = new Set<string>();
    const PAGE = 1000;

    for (let from = 0; ; from += PAGE) {
        let query = supabase
            .from('TimeSheet')
            .select('employee_id, date')
            .eq('business_id', businessId)
            .eq('status', 'approved')
            .gte('date', startDate)
            .lte('date', endDate);

        if (employeeIds && employeeIds.length > 0) query = query.in('employee_id', employeeIds);

        const { data, error } = await query.range(from, from + PAGE - 1);
        if (error) return { error: error.message };

        const rows = (data ?? []) as DatedRow[];
        for (const row of rows) locked.add(lockKey(row));
        if (rows.length < PAGE) break;
    }

    return { locked };
}

/**
 * Split generated rows into those safe to upsert and the count held back.
 */
export function withoutLocked<T extends DatedRow>(rows: T[], locked: Set<string>): { rows: T[]; skippedApproved: number } {
    const kept = rows.filter(row => !locked.has(lockKey(row)));
    return { rows: kept, skippedApproved: rows.length - kept.length };
}

/**
 * Yesterday's date key in a business's own timezone.
 *
 * The cron used `new Date()` minus a day and `toISOString()` — yesterday in
 * UTC. At its 02:00 Sydney run that is the day BEFORE yesterday locally, so a
 * shift's timesheet appeared some 26 hours after the shift ended rather than
 * two. A business's day is its own; so is its yesterday.
 */
export function yesterdayIn(timezone: string | null | undefined, now: Date = new Date()): string {
    const today = getDateInTimezone(now.toISOString(), resolveTimezone(timezone));
    return shiftDateKey(today, -1);
}
