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

/** 0 = Sunday … 6 = Saturday, as `Date.getDay()` numbers them. */
export type WeekStartDay = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/** Monday, matching Australian rostering convention. */
export const DEFAULT_WEEK_START: WeekStartDay = 1;

export const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

/** Coerce a stored number (the business's `pay_week_start_day`) to a weekday. */
export function toWeekStartDay(value: number | null | undefined): WeekStartDay {
    return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 6
        ? (value as WeekStartDay)
        : DEFAULT_WEEK_START;
}

/**
 * The first day of the week containing `date`.
 *
 * Monday-based by default, matching Australian rostering convention. The
 * timesheet views pass the business's pay-week start so "this week" there is
 * the pay week, not the calendar one.
 */
export function getStartOfWeek(date: Date, weekStartsOn: WeekStartDay = DEFAULT_WEEK_START): Date {
    const d = new Date(date);
    const day = d.getDay();
    const back = (day - weekStartsOn + 7) % 7;
    d.setDate(d.getDate() - back);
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

/**
 * Steps a `YYYY-MM-DD` key by whole days.
 *
 * Goes through local date PARTS rather than `new Date(dateKey)`, which parses a
 * bare key as UTC midnight and so lands on the previous day for anyone behind
 * UTC — which in Australia is every user. The Date constructor normalises
 * out-of-range days on its own, so month and year rollover need no special case:
 * 31 Jan + 1 is 1 Feb, 31 Dec + 1 is 1 Jan.
 */
export function shiftDateKey(dateKey: string, days: number): string {
    const [y, m, d] = dateKey.split("-").map(Number);
    return toDateKey(new Date(y, m - 1, d + days));
}

/** Every date in the period containing `anchor`, as `YYYY-MM-DD`. */
export function generateDateRange(
    anchor: Date,
    period: CalendarPeriod,
    weekStartsOn: WeekStartDay = DEFAULT_WEEK_START
): string[] {
    let start: Date;
    let count: number;

    if (period === "week") {
        start = getStartOfWeek(anchor, weekStartsOn);
        count = 7;
    } else if (period === "fortnight") {
        start = getStartOfWeek(anchor, weekStartsOn);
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

/** The most days a custom range will expand to — a year and a day. */
export const MAX_CUSTOM_RANGE_DAYS = 366;

/**
 * Every date from `from` to `to` inclusive, as `YYYY-MM-DD`.
 *
 * The "date to date" range the timesheet list and calendar share. An inverted
 * or malformed range yields nothing rather than a year of dates the other way,
 * and a range longer than `MAX_CUSTOM_RANGE_DAYS` is cut at that many days so
 * a typo in the year cannot build a hundred-thousand-cell grid.
 */
export function datesBetween(from: string, to: string): string[] {
    const parse = (key: string) => {
        const [y, m, d] = key.split("-").map(Number);
        return y && m && d ? new Date(y, m - 1, d) : null;
    };
    const start = parse(from);
    const end = parse(to);
    if (!start || !end || start > end) return [];

    const count = Math.min(
        MAX_CUSTOM_RANGE_DAYS,
        Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1
    );

    return Array.from({ length: count }, (_, i) => {
        const d = new Date(start);
        d.setDate(start.getDate() + i);
        return toDateKey(d);
    });
}

/**
 * The `from`/`to` keys of a whole pay period.
 *
 * `offset` counts periods from the one containing `anchor`: 0 is the current
 * week/fortnight/month, -1 the previous one. What the Generate dialog's Weekly
 * / Fortnightly / Monthly options resolve to.
 */
export function payPeriodRange(
    period: CalendarPeriod,
    anchor: Date,
    weekStartsOn: WeekStartDay = DEFAULT_WEEK_START,
    offset = 0
): { from: string; to: string } {
    let base = new Date(anchor);
    const step: 1 | -1 = offset < 0 ? -1 : 1;
    for (let i = 0; i < Math.abs(offset); i++) base = shiftAnchor(base, period, step);
    const dates = generateDateRange(base, period, weekStartsOn);
    return { from: dates[0], to: dates[dates.length - 1] };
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

/**
 * "1 Aug 26" — a date key as a person reads it back, without the year taking a
 * quarter of the column.
 *
 * Built from the calendar parts, never `new Date(dateKey)`: that parses a bare
 * YYYY-MM-DD as UTC midnight, which in Australia is the previous day.
 *
 * Sales lists it in preference to "1/8", which cannot be told apart from a US
 * 8 January and carries no year at all — a real problem on a screen where you
 * can page back through months of takings.
 */
export function formatTradingDate(dateKey: string): string {
    const [y, m, d] = dateKey.split("-").map(Number);
    return new Date(y, m - 1, d).toLocaleDateString("en-AU", {
        day: "numeric",
        month: "short",
        year: "2-digit",
    });
}

/** "Sat" — the weekday of a date key. */
export function weekdayShort(dateKey: string): string {
    const [y, m, d] = dateKey.split("-").map(Number);
    return new Date(y, m - 1, d).toLocaleDateString("en-AU", { weekday: "short" });
}

/** "Sat 1 Aug 26" — the two above on one line, for aria-labels and sentences. */
export function tradingDateSentence(dateKey: string): string {
    return `${weekdayShort(dateKey)} ${formatTradingDate(dateKey)}`;
}

export function isWeekend(dateKey: string): boolean {
    const [y, m, d] = dateKey.split("-").map(Number);
    const day = new Date(y, m - 1, d).getDay();
    return day === 0 || day === 6;
}

export function isToday(dateKey: string): boolean {
    return dateKey === toDateKey(new Date());
}
