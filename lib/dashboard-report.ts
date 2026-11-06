/**
 * Owner dashboard report: per-day sales, labour and checklist figures, rolled
 * into whatever buckets the selected filter uses.
 *
 * Pure: the route reads the rows, this module does the arithmetic, and vitest
 * covers it without a database.
 *
 * Sources, per the dashboard brief:
 *
 *  - Sales: approved ShiftSale rows give the card / cash split. A day with no
 *    approved shift sales falls back to its SalesData total (the quick-entry
 *    form, used for history), shown as "unsplit" because it has no tender
 *    breakdown. ShiftSale and its SalesData rollup are never added together:
 *    the rollup is the same money.
 *
 *  - Labour hours, three ways: ROSTERED (published, assigned shifts),
 *    CLOCKED (attendance clock-in to clock-out, less breaks) and TIMESHEET
 *    (actual_hours on non-rejected timesheets).
 *
 *  - Labour cost: timesheet gross pay. A timesheet with hours but $0 pay (no
 *    pay rate on file) is costed as an estimate rather than taken as $0.
 *    Timesheets are generated on the owner's
 *    schedule, so recent days usually have none yet. For an employee-day with
 *    no timesheet but with clocked hours, cost is ESTIMATED as clocked hours ×
 *    the employee's rate for that day, and reported separately so the owner can
 *    see how much of the figure is not yet from timesheets. Future days carry no
 *    cost: nothing has been worked.
 *
 *  - Checklists: tasks on published shifts by status. Waste is not recorded by
 *    any checklist yet (2026-11-06); the report says so instead of showing $0.
 */

import { getEffectivePayRate } from './labour-revenue-calc';
import type { RateRow } from './rate-history';
import type { Bucket } from './dashboard-period';

const round2 = (n: number) => Math.round(n * 100) / 100;
const round1 = (n: number) => Math.round(n * 10) / 10;

export interface SalesDataRow {
    sales_date: string;
    total_sales: number | string | null;
}

export interface ShiftSaleRow {
    trading_date: string;
    cash_sales?: number | string | null;
    eftpos_sales?: number | string | null;
    gross_sales?: number | string | null;
}

export interface TimesheetRow {
    employee_id?: string | null;
    date: string;
    gross_pay?: number | string | null;
    actual_hours?: number | string | null;
    status?: string | null;
}

export interface ChecklistRow {
    status: string | null;
    shift_date: string;
}

export interface DayMetrics {
    card: number;
    cash: number;
    /** SalesData total for a day with no approved shift sales. */
    unsplit: number;
    sales: number;
    rostered_hours: number;
    clocked_hours: number;
    timesheet_hours: number;
    timesheet_cost: number;
    estimated_cost: number;
    /** Employee-days costed at the $30 fallback because no pay rate is on file. */
    fallback_rate_days: number;
    tasks_total: number;
    tasks_done: number;
    tasks_not_done: number;
    tasks_na: number;
}

export function emptyDay(): DayMetrics {
    return {
        card: 0, cash: 0, unsplit: 0, sales: 0,
        rostered_hours: 0, clocked_hours: 0, timesheet_hours: 0,
        timesheet_cost: 0, estimated_cost: 0, fallback_rate_days: 0,
        tasks_total: 0, tasks_done: 0, tasks_not_done: 0, tasks_na: 0,
    };
}

const num = (v: unknown) => {
    const n = Number(v ?? 0);
    return Number.isFinite(n) ? n : 0;
};

/** Sales per day, by the rule in the header. */
export function salesByDay(
    salesData: SalesDataRow[],
    shiftSales: ShiftSaleRow[],
): Record<string, { card: number; cash: number; unsplit: number; sales: number }> {
    const out: Record<string, { card: number; cash: number; unsplit: number; sales: number }> = {};
    const fromShifts = new Set<string>();

    for (const s of shiftSales) {
        if (!s.trading_date) continue;
        const d = s.trading_date.slice(0, 10);
        fromShifts.add(d);
        const day = (out[d] ??= { card: 0, cash: 0, unsplit: 0, sales: 0 });
        const card = num(s.eftpos_sales);
        const cash = num(s.cash_sales);
        if (card + cash > 0) {
            day.card += card;
            day.cash += cash;
        } else {
            // An entry with only a gross figure still counts as takings.
            day.unsplit += num(s.gross_sales);
        }
    }

    for (const r of salesData) {
        if (!r.sales_date) continue;
        const d = r.sales_date.slice(0, 10);
        if (fromShifts.has(d)) continue;
        const day = (out[d] ??= { card: 0, cash: 0, unsplit: 0, sales: 0 });
        day.unsplit += num(r.total_sales);
    }

    for (const day of Object.values(out)) {
        day.card = round2(day.card);
        day.cash = round2(day.cash);
        day.unsplit = round2(day.unsplit);
        day.sales = round2(day.card + day.cash + day.unsplit);
    }
    return out;
}

/** Hours per employee per day → hours per day. */
function sumByDay(byEmp: Record<string, Record<string, number>>): Record<string, number> {
    const out: Record<string, number> = {};
    for (const days of Object.values(byEmp)) {
        for (const [d, h] of Object.entries(days)) out[d] = (out[d] || 0) + h;
    }
    return out;
}

export function buildDailyMetrics(args: {
    dates: string[];
    today: string;
    salesData: SalesDataRow[];
    shiftSales: ShiftSaleRow[];
    timesheets: TimesheetRow[];
    /** employee → date → rostered hours (calculateShiftHoursByDate). */
    rosteredByEmp: Record<string, Record<string, number>>;
    /** employee → date → clocked hours (calculateAttendanceHoursByDate). */
    clockedByEmp: Record<string, Record<string, number>>;
    /** Dates whose attendance was read. Outside it, cost is timesheets only. */
    attendanceFrom: string;
    rateMap: Record<string, RateRow[]>;
    checklist: ChecklistRow[];
    defaultHourlyRate?: number;
}): Record<string, DayMetrics> {
    const {
        dates, today, salesData, shiftSales, timesheets, rosteredByEmp, clockedByEmp,
        attendanceFrom, rateMap, checklist, defaultHourlyRate = 30,
    } = args;

    const out: Record<string, DayMetrics> = {};
    for (const d of dates) out[d] = emptyDay();

    const sales = salesByDay(salesData, shiftSales);
    for (const [d, s] of Object.entries(sales)) {
        const day = out[d];
        if (!day) continue;
        day.card = s.card;
        day.cash = s.cash;
        day.unsplit = s.unsplit;
        day.sales = s.sales;
    }

    for (const [d, h] of Object.entries(sumByDay(rosteredByEmp))) {
        if (out[d]) out[d].rostered_hours = h;
    }
    for (const [d, h] of Object.entries(sumByDay(clockedByEmp))) {
        if (out[d]) out[d].clocked_hours = h;
    }

    // Cost of `hours` for one employee on one day at their rate. With no usable
    // rate on file it falls back to the stand-in and counts the staff-day, so
    // the dashboard can say how much of the figure rests on it.
    const costAt = (empId: string | null | undefined, d: string, hours: number, day: DayMetrics) => {
        const rates = (empId && rateMap[empId]) || [];
        if (getEffectivePayRate(rates, d, 0) <= 0) day.fallback_rate_days += 1;
        return hours * getEffectivePayRate(rates, d, defaultHourlyRate);
    };

    // Timesheets. A non-rejected row settles that employee-day, with two cases:
    //  - priced (gross > 0), or $0 with no hours (Absent): its gross pay is the cost;
    //  - UNPRICED: hours but $0 gross. The generator writes these when the
    //    employee has no pay rate ("No Pay Rate Set"). Taking $0 at face value
    //    hid real labour (found on live data 2026-11-06: 6.5h a day for one
    //    employee), so the hours are costed as an estimate instead.
    const covered = new Set<string>();
    for (const t of timesheets) {
        if (!t.date || t.status === 'rejected') continue;
        const d = t.date.slice(0, 10);
        const day = out[d];
        if (!day) continue;
        const hrs = num(t.actual_hours);
        const gross = num(t.gross_pay);
        day.timesheet_hours += hrs;
        if (gross <= 0 && hrs > 0) {
            day.estimated_cost += costAt(t.employee_id, d, hrs, day);
        } else {
            day.timesheet_cost += gross;
        }
        if (t.employee_id) covered.add(`${t.employee_id}|${d}`);
    }

    // Estimate the employee-days that have clocked hours but no timesheet yet.
    // Clocked hours only, never rostered: today's figure is what has been
    // worked so far, not the rest of the shift.
    for (const [empId, days] of Object.entries(clockedByEmp)) {
        for (const [d, hours] of Object.entries(days)) {
            const day = out[d];
            if (!day || hours <= 0 || d > today || d < attendanceFrom) continue;
            if (covered.has(`${empId}|${d}`)) continue;
            day.estimated_cost += costAt(empId, d, hours, day);
        }
    }

    for (const c of checklist) {
        const day = out[c.shift_date?.slice(0, 10)];
        if (!day) continue;
        day.tasks_total += 1;
        if (c.status === 'done') day.tasks_done += 1;
        else if (c.status === 'not_done') day.tasks_not_done += 1;
        else if (c.status === 'not_applicable') day.tasks_na += 1;
    }

    for (const day of Object.values(out)) {
        day.rostered_hours = round1(day.rostered_hours);
        day.clocked_hours = round1(day.clocked_hours);
        day.timesheet_hours = round1(day.timesheet_hours);
        day.timesheet_cost = round2(day.timesheet_cost);
        day.estimated_cost = round2(day.estimated_cost);
    }
    return out;
}

export interface BucketMetrics {
    key: string;
    label: string;
    fullLabel: string;
    from: string;
    to: string;
    card: number;
    cash: number;
    unsplit: number;
    sales: number;
    rostered_hours: number;
    clocked_hours: number;
    timesheet_hours: number;
    timesheet_cost: number;
    estimated_cost: number;
    labour_cost: number;
    /** Labour cost as a % of sales; null when there were no sales. */
    labour_percentage: number | null;
    tasks_total: number;
    tasks_done: number;
    tasks_not_done: number;
    tasks_na: number;
    /** Done ÷ (total − not applicable); null when nothing was due. */
    completion_percentage: number | null;
    fallback_rate_days: number;
}

export function labourPercentage(cost: number, sales: number): number | null {
    return sales > 0 ? round1((cost / sales) * 100) : null;
}

function completion(done: number, total: number, na: number): number | null {
    const due = total - na;
    return due > 0 ? Math.round((done / due) * 100) : null;
}

/** Sum a set of days into one figure set. Dates with no entry count as zero. */
export function sumDays(daily: Record<string, DayMetrics>, from: string, to: string): DayMetrics {
    const acc = emptyDay();
    for (const [d, m] of Object.entries(daily)) {
        if (d < from || d > to) continue;
        for (const k of Object.keys(acc) as (keyof DayMetrics)[]) acc[k] += m[k];
    }
    return acc;
}

function finish(base: { key: string; label: string; fullLabel: string; from: string; to: string }, m: DayMetrics): BucketMetrics {
    const labour = round2(m.timesheet_cost + m.estimated_cost);
    const sales = round2(m.sales);
    return {
        ...base,
        card: round2(m.card),
        cash: round2(m.cash),
        unsplit: round2(m.unsplit),
        sales,
        rostered_hours: round1(m.rostered_hours),
        clocked_hours: round1(m.clocked_hours),
        timesheet_hours: round1(m.timesheet_hours),
        timesheet_cost: round2(m.timesheet_cost),
        estimated_cost: round2(m.estimated_cost),
        labour_cost: labour,
        labour_percentage: labourPercentage(labour, sales),
        tasks_total: m.tasks_total,
        tasks_done: m.tasks_done,
        tasks_not_done: m.tasks_not_done,
        tasks_na: m.tasks_na,
        completion_percentage: completion(m.tasks_done, m.tasks_total, m.tasks_na),
        fallback_rate_days: m.fallback_rate_days,
    };
}

export function rollUp(daily: Record<string, DayMetrics>, buckets: Bucket[]): BucketMetrics[] {
    return buckets.map((b) => finish(b, sumDays(daily, b.from, b.to)));
}

export function rangeTotals(daily: Record<string, DayMetrics>, from: string, to: string): BucketMetrics {
    return finish({ key: 'total', label: 'Total', fullLabel: 'Total', from, to }, sumDays(daily, from, to));
}

export interface TrendPoint {
    key: string;
    label: string;
    fullLabel: string;
    from: string;
    to: string;
    sales: number;
    labour_cost: number;
    labour_percentage: number | null;
    /** % change in sales against the bucket before; null without a base. */
    sales_change: number | null;
    labour_change: number | null;
    /** The bucket runs past today, so its figures are to date. */
    in_progress: boolean;
    /** The bucket starts after today. */
    future: boolean;
}

function change(curr: number, prev: number | undefined): number | null {
    if (prev === undefined || prev <= 0) return null;
    return round1(((curr - prev) / prev) * 100);
}

export function trendSeries(
    daily: Record<string, DayMetrics>,
    buckets: Bucket[],
    today: string,
): TrendPoint[] {
    const rolled = rollUp(daily, buckets);
    return rolled.map((b, i) => {
        const future = b.from > today;
        return {
        key: b.key,
        label: b.label,
        fullLabel: b.fullLabel,
        from: b.from,
        to: b.to,
        sales: b.sales,
        labour_cost: b.labour_cost,
        labour_percentage: b.labour_percentage,
        // No change figure for a future bucket: "-100% on last week" for a week that hasn't happened is noise.
        sales_change: future ? null : change(b.sales, rolled[i - 1]?.sales),
        labour_change: future ? null : change(b.labour_cost, rolled[i - 1]?.labour_cost),
        in_progress: b.from <= today && b.to > today,
        future,
        };
    });
}
