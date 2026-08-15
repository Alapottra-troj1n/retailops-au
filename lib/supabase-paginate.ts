/**
 * PostgREST caps a response at 1000 rows regardless of any `.limit()` on the
 * query. Anything reading a whole period — attendance events, approved
 * timesheets, roster shifts — will exceed that on a busy fortnight and lose the
 * remainder silently.
 *
 * In payroll code that truncation is an UNDERPAYMENT: a dropped clock-out reads
 * as an unfinished shift, a dropped timesheet drops an employee from the pay run
 * entirely, and neither reports anything.
 */
export const PAGE_SIZE = 1000;

/**
 * Read every row a query matches, one page at a time.
 *
 * `buildQuery` must return a FRESH query builder on each call — Supabase's
 * builders are single-use, so reusing one across pages returns the first page
 * repeatedly.
 *
 * Errors throw rather than resolving empty. A read failure that looks like "no
 * data" produces a short but entirely plausible payroll, which is worse than a
 * failure nobody can miss.
 */
export async function fetchAllRows<T = any>(
    buildQuery: () => any,
    label: string,
    errorPrefix = 'Failed reading'
): Promise<T[]> {
    const rows: T[] = [];

    for (let from = 0; ; from += PAGE_SIZE) {
        const { data, error } = await buildQuery().range(from, from + PAGE_SIZE - 1);
        if (error) throw new Error(`${errorPrefix} ${label}: ${error.message}`);

        const page = (data ?? []) as T[];
        rows.push(...page);
        if (page.length < PAGE_SIZE) break;
    }

    return rows;
}
