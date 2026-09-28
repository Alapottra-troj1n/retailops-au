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
 * Statuses a generator may never rewrite. A rejection is a manager's decision
 * exactly as an approval is: regenerating over it reset the row to pending
 * (or, with auto-approve on, approved it) and erased the decision silently.
 */
export const LOCKED_STATUSES = ['approved', 'rejected'] as const;

/** The PostgREST `in` list for LOCKED_STATUSES, for `.not('status', 'in', …)`. */
export const LOCKED_STATUS_FILTER = `(${LOCKED_STATUSES.map(s => `"${s}"`).join(',')})`;

/** Approved, rejected or paid: a record no generator may rewrite or remove. */
export function isLockedTimesheet(row: { status?: string | null; paid_in_payroll_id?: string | null }): boolean {
    return (LOCKED_STATUSES as readonly string[]).includes(String(row.status ?? '')) || !!row.paid_in_payroll_id;
}

/**
 * Every `employee|date` in the window that is already APPROVED or REJECTED.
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
            .in('status', [...LOCKED_STATUSES])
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
 * Write generated rows without ever overwriting a locked one — including one
 * approved, rejected or paid AFTER the lock above was read.
 *
 * The old write was an unconditional `upsert(onConflict: employee_id,date)`:
 * a manager approving a row between the lock read and the upsert lost that
 * approval. Now:
 *  - a row that already exists (its id is in `existingIds`) is written by a
 *    guarded UPDATE that only matches while it is still unlocked and unpaid;
 *    zero rows back means it was locked meanwhile, and it is counted skipped;
 *  - a row that does not exist is INSERTED with conflict-ignore, so a row
 *    created concurrently (and possibly approved) is never replaced.
 *
 * Updates run in small concurrent batches; the first write error stops the
 * run and is returned.
 */
export async function writeGeneratedTimesheets<T extends DatedRow>(
    supabase: LockClient,
    businessId: string,
    rows: T[],
    existingIds: Map<string, string>,
    batchSize = 10
): Promise<{ written: Array<Record<string, unknown>>; skippedLocked: number; error?: string }> {
    const written: Array<Record<string, unknown>> = [];
    let skippedLocked = 0;

    const updates: Array<{ id: string; row: T }> = [];
    const inserts: T[] = [];
    for (const row of rows) {
        const id = existingIds.get(lockKey(row));
        if (id) updates.push({ id, row });
        else inserts.push(row);
    }

    for (let i = 0; i < updates.length; i += batchSize) {
        const results = await Promise.all(updates.slice(i, i + batchSize).map(({ id, row }) =>
            supabase
                .from('TimeSheet')
                .update(row)
                .eq('timesheet_id', id)
                .eq('business_id', businessId)
                .not('status', 'in', LOCKED_STATUS_FILTER)
                .is('paid_in_payroll_id', null)
                .select()
        ));
        for (const { data, error } of results as Array<{ data: Array<Record<string, unknown>> | null; error: { message: string } | null }>) {
            if (error) return { written, skippedLocked, error: error.message };
            if (!data || data.length === 0) skippedLocked += 1;
            else written.push(...data);
        }
    }

    if (inserts.length > 0) {
        const { data, error } = await supabase
            .from('TimeSheet')
            .upsert(inserts, { onConflict: 'employee_id,date', ignoreDuplicates: true })
            .select();
        if (error) return { written, skippedLocked, error: error.message };
        const inserted = (data ?? []) as Array<Record<string, unknown>>;
        written.push(...inserted);
        // A row someone else created between our read and this insert is left
        // as they wrote it.
        skippedLocked += inserts.length - inserted.length;
    }

    return { written, skippedLocked };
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
