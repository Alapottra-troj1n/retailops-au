/**
 * Owner dashboard periods: which dates a filter covers, and how those dates are
 * grouped into chart bars.
 *
 * One filter row scopes the whole dashboard, so every card reads the same
 * `{ from, to }` and the same buckets from here. Two copies of "which days are
 * in this quarter" would drift apart.
 *
 * Calendar periods, not rolling windows: "Weekly" is the business's week
 * containing the anchor (Monday start unless the pay week says otherwise),
 * "Monthly" is the calendar month, and so on. Prev / next step the anchor one
 * whole period.
 *
 * Everything works on `YYYY-MM-DD` keys built from date parts — see the note in
 * calendar-period.ts on why `new Date(key)` is never used.
 *
 * Client-safe: no DB, no clock (callers pass "today").
 */

import {
    datesBetween,
    DEFAULT_WEEK_START,
    getStartOfWeek,
    MAX_CUSTOM_RANGE_DAYS,
    shiftDateKey,
    toDateKey,
    type WeekStartDay,
} from './calendar-period';

export type DashboardPeriod =
    | 'daily'
    | 'weekly'
    | 'fortnightly'
    | 'monthly'
    | 'quarterly'
    | 'yearly'
    | 'custom';

export const DASHBOARD_PERIODS: DashboardPeriod[] = [
    'daily', 'weekly', 'fortnightly', 'monthly', 'quarterly', 'yearly', 'custom',
];

export const DEFAULT_DASHBOARD_PERIOD: DashboardPeriod = 'weekly';

export const DASHBOARD_PERIOD_LABELS: Record<DashboardPeriod, string> = {
    daily: 'Daily',
    weekly: 'Weekly',
    fortnightly: 'Fortnightly',
    monthly: 'Monthly',
    quarterly: 'Quarterly',
    yearly: 'Yearly',
    custom: 'Custom',
};

/** How a range's days are grouped into bars. */
export type BucketGrain = 'day' | 'week' | 'month';

export interface DateRange {
    from: string;
    to: string;
}

export interface Bucket extends DateRange {
    /** Stable id, e.g. `2026-11-03`, `w2026-11-02`, `m2026-11`. */
    key: string;
    /** Short axis label: "Mon 3", "3–9 Nov", "Nov". */
    label: string;
    /** Long label for tooltips and the table view. */
    fullLabel: string;
}

const KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isDateKey(value: unknown): value is string {
    if (typeof value !== 'string' || !KEY_RE.test(value)) return false;
    const [y, m, d] = value.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

export function parsePeriod(value: unknown): DashboardPeriod {
    return DASHBOARD_PERIODS.includes(value as DashboardPeriod)
        ? (value as DashboardPeriod)
        : DEFAULT_DASHBOARD_PERIOD;
}

function parts(key: string): [number, number, number] {
    const [y, m, d] = key.split('-').map(Number);
    return [y, m, d];
}

function fromParts(y: number, m: number, d: number): string {
    return toDateKey(new Date(y, m - 1, d));
}

function lastDayOfMonth(y: number, m: number): number {
    return new Date(y, m, 0).getDate();
}

/** First day of the business week containing `key`. */
export function weekStartOf(key: string, weekStartsOn: WeekStartDay = DEFAULT_WEEK_START): string {
    const [y, m, d] = parts(key);
    return toDateKey(getStartOfWeek(new Date(y, m - 1, d), weekStartsOn));
}

/** Whole days from `from` to `to` inclusive (0 when inverted). */
export function dayCount(from: string, to: string): number {
    const [y1, m1, d1] = parts(from);
    const [y2, m2, d2] = parts(to);
    const ms = new Date(y2, m2 - 1, d2).getTime() - new Date(y1, m1 - 1, d1).getTime();
    return Math.max(0, Math.round(ms / 86_400_000) + 1);
}

/**
 * The dates a preset period covers, around `anchor`.
 *
 * Fortnightly is the anchor's week and the week before it, so "this fortnight"
 * always ends with the current week rather than running a week into the future.
 */
export function resolvePresetRange(
    period: Exclude<DashboardPeriod, 'custom'>,
    anchor: string,
    weekStartsOn: WeekStartDay = DEFAULT_WEEK_START,
): DateRange {
    const [y, m] = parts(anchor);
    switch (period) {
        case 'daily':
            return { from: anchor, to: anchor };
        case 'weekly': {
            const from = weekStartOf(anchor, weekStartsOn);
            return { from, to: shiftDateKey(from, 6) };
        }
        case 'fortnightly': {
            const thisWeek = weekStartOf(anchor, weekStartsOn);
            return { from: shiftDateKey(thisWeek, -7), to: shiftDateKey(thisWeek, 6) };
        }
        case 'monthly':
            return { from: fromParts(y, m, 1), to: fromParts(y, m, lastDayOfMonth(y, m)) };
        case 'quarterly': {
            const qStart = Math.floor((m - 1) / 3) * 3 + 1;
            return {
                from: fromParts(y, qStart, 1),
                to: fromParts(y, qStart + 2, lastDayOfMonth(y, qStart + 2)),
            };
        }
        case 'yearly':
            return { from: fromParts(y, 1, 1), to: fromParts(y, 12, 31) };
    }
}

/**
 * A custom range, validated. Swapped when inverted, and cut to
 * MAX_CUSTOM_RANGE_DAYS so a typo in the year cannot ask for a decade.
 */
export function normaliseCustomRange(from: string, to: string): DateRange | null {
    if (!isDateKey(from) || !isDateKey(to)) return null;
    let a = from;
    let b = to;
    if (a > b) [a, b] = [b, a];
    if (dayCount(a, b) > MAX_CUSTOM_RANGE_DAYS) b = shiftDateKey(a, MAX_CUSTOM_RANGE_DAYS - 1);
    return { from: a, to: b };
}

/** Moves a preset anchor one whole period forward (1) or back (-1). */
export function stepAnchor(
    period: Exclude<DashboardPeriod, 'custom'>,
    anchor: string,
    dir: 1 | -1,
): string {
    const [y, m, d] = parts(anchor);
    switch (period) {
        case 'daily':
            return shiftDateKey(anchor, dir);
        case 'weekly':
            return shiftDateKey(anchor, 7 * dir);
        case 'fortnightly':
            return shiftDateKey(anchor, 14 * dir);
        case 'monthly':
        case 'quarterly': {
            const months = period === 'monthly' ? 1 : 3;
            // Day 1 avoids 31 Jan + 1 month landing in March.
            return fromParts(y, m + months * dir, 1);
        }
        case 'yearly':
            return fromParts(y + dir, m, Math.min(d, lastDayOfMonth(y + dir, m)));
    }
}

/** Which grain a period's bars use. */
export function grainFor(period: DashboardPeriod, range: DateRange): BucketGrain {
    switch (period) {
        case 'daily':
        case 'weekly':
        case 'fortnightly':
            return 'day';
        case 'monthly':
            return 'week';
        case 'quarterly':
        case 'yearly':
            return 'month';
        case 'custom': {
            const n = dayCount(range.from, range.to);
            return n <= 31 ? 'day' : n <= 92 ? 'week' : 'month';
        }
    }
}

const fmt = (key: string, opts: Intl.DateTimeFormatOptions) => {
    const [y, m, d] = parts(key);
    return new Date(y, m - 1, d).toLocaleDateString('en-AU', opts);
};

/** "3–9 Nov", "28 Oct – 3 Nov", "29 Dec 2025 – 4 Jan 2026". */
export function shortRangeLabel(from: string, to: string): string {
    if (from === to) return fmt(from, { day: 'numeric', month: 'short' });
    const [y1, m1] = parts(from);
    const [y2, m2] = parts(to);
    if (y1 !== y2) {
        return `${fmt(from, { day: 'numeric', month: 'short', year: 'numeric' })} – ${fmt(to, { day: 'numeric', month: 'short', year: 'numeric' })}`;
    }
    if (m1 !== m2) {
        return `${fmt(from, { day: 'numeric', month: 'short' })} – ${fmt(to, { day: 'numeric', month: 'short' })}`;
    }
    return `${parts(from)[2]}–${fmt(to, { day: 'numeric', month: 'short' })}`;
}

/** The headline label for the selected range, as the filter row shows it. */
export function rangeTitle(period: DashboardPeriod, range: DateRange): string {
    const { from, to } = range;
    const [y, m] = parts(from);
    switch (period) {
        case 'daily':
            return fmt(from, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
        case 'monthly':
            return fmt(from, { month: 'long', year: 'numeric' });
        case 'quarterly':
            return `Q${Math.floor((m - 1) / 3) + 1} ${y} (${fmt(from, { month: 'short' })} – ${fmt(to, { month: 'short' })})`;
        case 'yearly':
            return String(y);
        default: {
            const [y2] = parts(to);
            const base = shortRangeLabel(from, to);
            return y === y2 && !base.includes(String(y)) ? `${base} ${y}` : base;
        }
    }
}

/**
 * The bars for a range at a grain. Week and month buckets are clipped to the
 * range, so the first week of a month starts on the 1st even when the
 * business week started in the previous month. The bucket totals therefore
 * always add up to the range total.
 */
export function bucketsFor(
    range: DateRange,
    grain: BucketGrain,
    weekStartsOn: WeekStartDay = DEFAULT_WEEK_START,
): Bucket[] {
    const { from, to } = range;
    if (from > to) return [];

    if (grain === 'day') {
        return datesBetween(from, to).map((key) => ({
            key,
            from: key,
            to: key,
            label: fmt(key, { weekday: 'short', day: 'numeric' }),
            fullLabel: fmt(key, { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' }),
        }));
    }

    const out: Bucket[] = [];
    if (grain === 'week') {
        let start = weekStartOf(from, weekStartsOn);
        while (start <= to) {
            const end = shiftDateKey(start, 6);
            const bFrom = start < from ? from : start;
            const bTo = end > to ? to : end;
            out.push({
                key: `w${start}`,
                from: bFrom,
                to: bTo,
                // The start date alone: a range ("28 Sept – 4 Oct") is three times
                // as wide and collides on a phone. The tooltip carries the range.
                label: fmt(bFrom, { day: 'numeric', month: 'short' }),
                fullLabel: `Week of ${fmt(bFrom, { day: 'numeric', month: 'short', year: 'numeric' })} – ${fmt(bTo, { day: 'numeric', month: 'short' })}`,
            });
            start = shiftDateKey(start, 7);
        }
        return out;
    }

    let [y, m] = parts(from);
    for (;;) {
        const mStart = fromParts(y, m, 1);
        if (mStart > to) break;
        const mEnd = fromParts(y, m, lastDayOfMonth(y, m));
        const bFrom = mStart < from ? from : mStart;
        const bTo = mEnd > to ? to : mEnd;
        const whole = bFrom === mStart && bTo === mEnd;
        out.push({
            key: `m${mStart.slice(0, 7)}`,
            from: bFrom,
            to: bTo,
            label: fmt(mStart, { month: 'short' }),
            fullLabel: whole
                ? fmt(mStart, { month: 'long', year: 'numeric' })
                : `${fmt(mStart, { month: 'long', year: 'numeric' })} (${shortRangeLabel(bFrom, bTo)})`,
        });
        m += 1;
        if (m > 12) { m = 1; y += 1; }
    }
    return out;
}

/**
 * The trend report's buckets: the `count` whole weeks or months ending with the
 * one that contains `endKey`. Not clipped to the selected range: a trend shows
 * where the selected period sits against the ones before it.
 */
export function trendBuckets(
    grain: 'week' | 'month',
    endKey: string,
    count: number,
    weekStartsOn: WeekStartDay = DEFAULT_WEEK_START,
): Bucket[] {
    if (grain === 'week') {
        const lastStart = weekStartOf(endKey, weekStartsOn);
        const firstStart = shiftDateKey(lastStart, -7 * (count - 1));
        return bucketsFor({ from: firstStart, to: shiftDateKey(lastStart, 6) }, 'week', weekStartsOn);
    }
    const [y, m] = parts(endKey);
    const first = fromParts(y, m - (count - 1), 1);
    return bucketsFor({ from: first, to: fromParts(y, m, lastDayOfMonth(y, m)) }, 'month', weekStartsOn);
}

/** The filter state the dashboard sends, resolved to a concrete range. */
export function resolveDashboardRange(args: {
    period: DashboardPeriod;
    anchor: string;
    customFrom?: string | null;
    customTo?: string | null;
    weekStartsOn?: WeekStartDay;
}): DateRange {
    const { period, anchor, customFrom, customTo, weekStartsOn = DEFAULT_WEEK_START } = args;
    if (period === 'custom') {
        const custom = customFrom && customTo ? normaliseCustomRange(customFrom, customTo) : null;
        if (custom) return custom;
        return resolvePresetRange('weekly', anchor, weekStartsOn);
    }
    return resolvePresetRange(period, anchor, weekStartsOn);
}
