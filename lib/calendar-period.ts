/**
 * Week / fortnight / month period maths, shared by the attendance and timesheet
 * calendars.
 *
 * Kept in one place deliberately. Two copies of "which dates are in this
 * fortnight" drift, and the drift shows up as a calendar that disagrees with the
 * list it sits next to.
 *
 * Everything here works in CALENDAR terms — a date is a label, not an instant.
 * `new Date("2026-08-06")` parses as UTC midnight and renders as the previous day
 * for anyone behind UTC, so dates are built and formatted from their parts.
 */

export type CalendarPeriod = "week" | "fortnight" | "month";

export const PERIOD_LABELS: Record<CalendarPeriod, string> = {
    week: "Week",
    fortnight: "Fortnight",
    month: "Month",
};

/** Monday-based, matching Australian rostering convention. */
export function getStartOfWeek(date: Date): Date {
    const d = new Date(date);
    const day = d.getDay();
    const diff = d.getDate() - day + (day === 0 ? -6 : 1);
    d.setDate(diff);
    d.setHours(0, 0, 0, 0);
    return d;
}

export function getStartOfMonth(date: Date): Date {
    return new Date(date.getFullYear(), date.getMonth(), 1);
}

/** `YYYY-MM-DD` from local date parts — never via `toISOString`, which shifts. */
export function toDateKey(d: Date): string {
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
}

/** Every date in the period containing `anchor`, as `YYYY-MM-DD`. */
export function generateDateRange(anchor: Date, period: CalendarPeriod): string[] {
    let start: Date;
    let count: number;

    if (period === "week") {
        start = getStartOfWeek(anchor);
        count = 7;
    } else if (period === "fortnight") {
        start = getStartOfWeek(anchor);
        count = 14;
    } else {
        start = getStartOfMonth(anchor);
        count = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0).getDate();
    }

    return Array.from({ length: count }, (_, i) => {
        const d = new Date(start);
        d.setDate(start.getDate() + i);
        return toDateKey(d);
    });
}

/** Moves the anchor one period forward (`dir` 1) or back (`dir` -1). */
export function shiftAnchor(anchor: Date, period: CalendarPeriod, dir: 1 | -1): Date {
    const d = new Date(anchor);
    if (period === "week") d.setDate(d.getDate() + 7 * dir);
    else if (period === "fortnight") d.setDate(d.getDate() + 14 * dir);
    else d.setMonth(d.getMonth() + dir);
    return d;
}

export function getRangeLabel(dates: string[]): string {
    if (dates.length === 0) return "";

    const parse = (key: string) => {
        const [y, m, d] = key.split("-").map(Number);
        return new Date(y, m - 1, d);
    };

    const first = parse(dates[0]);
    const last = parse(dates[dates.length - 1]);

    return `${first.toLocaleDateString("en-AU", { day: "numeric", month: "short" })} – ${last.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" })}`;
}

export function isWeekend(dateKey: string): boolean {
    const [y, m, d] = dateKey.split("-").map(Number);
    const day = new Date(y, m - 1, d).getDay();
    return day === 0 || day === 6;
}

export function isToday(dateKey: string): boolean {
    return dateKey === toDateKey(new Date());
}
