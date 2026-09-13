/**
 * Leave dates as calendar labels, never instants.
 *
 * `LeaveRequest.start_date` / `end_date` are Postgres `date` columns and
 * arrive as `YYYY-MM-DD`. `new Date("2026-09-11")` parses that as UTC
 * midnight, so anyone whose browser sits behind UTC sees 10 September — and
 * a weekday count run through the same parse lands on the wrong days too
 * (a Friday–Saturday request estimated as two weekdays, 16h).
 *
 * Everything here builds from the year/month/day parts, the way
 * lib/calendar-period.ts does, so the date shown is the date stored. Pure and
 * free of server imports: usable from client components and route handlers
 * alike. `lib/leave-logic.ts` re-exports what it needs from here.
 */

/** `YYYY-MM-DD` from whatever shape a date/timestamp column came back in. */
export function dateKey(value: string | null | undefined): string {
    return String(value ?? '').slice(0, 10);
}

function parts(value: string): [number, number, number] | null {
    const [y, m, d] = dateKey(value).split('-').map(Number);
    return y && m && d ? [y, m, d] : null;
}

/** A local-time Date for the calendar day, or null if the value is not a date. */
export function toLocalDate(value: string): Date | null {
    const p = parts(value);
    return p ? new Date(p[0], p[1] - 1, p[2]) : null;
}

/** "Fri 11 Sep 2026" / "11 Sep" — options pick the weekday and year. */
export function formatLeaveDay(
    value: string,
    opts: { weekday?: boolean; year?: boolean } = {}
): string {
    const d = toLocalDate(value);
    if (!d) return '';
    return d.toLocaleDateString('en-AU', {
        ...(opts.weekday ? { weekday: 'short' as const } : {}),
        day: 'numeric',
        month: 'short',
        ...(opts.year ? { year: 'numeric' as const } : {}),
    });
}

/** "11 Sep – 12 Sep 2026", or "11 Sep 2026" for a single day. */
export function formatLeaveRange(startDate: string, endDate: string): string {
    if (dateKey(startDate) === dateKey(endDate)) return formatLeaveDay(startDate, { year: true });
    return `${formatLeaveDay(startDate)} – ${formatLeaveDay(endDate, { year: true })}`;
}

/**
 * The form's estimate: Monday–Friday days in the range × hours per day.
 * Walks local calendar days from the parts, so a Friday stays a Friday.
 */
export function weekdayHours(startDate: string, endDate: string, hoursPerDay = 8): number {
    const start = toLocalDate(startDate);
    const end = toLocalDate(endDate);
    if (!start || !end || end < start) return 0;
    let hours = 0;
    const d = new Date(start);
    while (d <= end) {
        const day = d.getDay();
        if (day !== 0 && day !== 6) hours += hoursPerDay;
        d.setDate(d.getDate() + 1);
    }
    return hours;
}
