import { describe, it, expect } from 'vitest';
import {
    buildDailyMetrics,
    rangeTotals,
    rollUp,
    salesByDay,
    trendSeries,
} from '@/lib/dashboard-report';
import { bucketsFor, trendBuckets } from '@/lib/dashboard-period';
import type { RateRow } from '@/lib/rate-history';

const WEEK = ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-07', '2026-11-08'];
const TODAY = '2026-11-06';

const rate = (weekday: number): RateRow[] => [{
    weekday_rate: weekday,
    saturday_multiplier: 1.25,
    sunday_multiplier: 1.5,
    effective_from: '2020-01-01',
    effective_to: null,
} as unknown as RateRow];

const base = {
    dates: WEEK,
    today: TODAY,
    salesData: [],
    shiftSales: [],
    timesheets: [],
    rosteredByEmp: {},
    clockedByEmp: {},
    attendanceFrom: WEEK[0],
    rateMap: {},
    checklist: [],
};

describe('salesByDay', () => {
    it('splits approved shift sales into card and cash', () => {
        const s = salesByDay([], [
            { trading_date: '2026-11-03', eftpos_sales: 400, cash_sales: 100 },
            { trading_date: '2026-11-03', eftpos_sales: '50.5', cash_sales: '0' },
        ]);
        expect(s['2026-11-03']).toEqual({ card: 450.5, cash: 100, unsplit: 0, sales: 550.5 });
    });

    it('never adds the SalesData rollup on top of the shifts it was built from', () => {
        const s = salesByDay(
            [{ sales_date: '2026-11-03', total_sales: 500 }],
            [{ trading_date: '2026-11-03', eftpos_sales: 400, cash_sales: 100 }],
        );
        expect(s['2026-11-03'].sales).toBe(500);
    });

    it('uses a manual SalesData day as unsplit when there are no shift sales', () => {
        const s = salesByDay([{ sales_date: '2026-11-04', total_sales: '820' }], []);
        expect(s['2026-11-04']).toEqual({ card: 0, cash: 0, unsplit: 820, sales: 820 });
    });

    it('a shift sale with only a gross figure still counts', () => {
        const s = salesByDay([], [{ trading_date: '2026-11-05', gross_sales: 300 }]);
        expect(s['2026-11-05'].sales).toBe(300);
    });
});

describe('buildDailyMetrics: labour', () => {
    it('reports roster, attendance and timesheet hours separately', () => {
        const d = buildDailyMetrics({
            ...base,
            rosteredByEmp: { a: { '2026-11-03': 8 }, b: { '2026-11-03': 4 } },
            clockedByEmp: { a: { '2026-11-03': 7.5 } },
            timesheets: [{ employee_id: 'a', date: '2026-11-03', actual_hours: 7.5, gross_pay: 225, status: 'approved' }],
        });
        expect(d['2026-11-03']).toMatchObject({
            rostered_hours: 12, clocked_hours: 7.5, timesheet_hours: 7.5, timesheet_cost: 225, estimated_cost: 0,
        });
    });

    it('estimates cost only for employee-days with no timesheet', () => {
        const d = buildDailyMetrics({
            ...base,
            clockedByEmp: { a: { '2026-11-05': 6 }, b: { '2026-11-05': 4 } },
            timesheets: [{ employee_id: 'a', date: '2026-11-05', actual_hours: 6, gross_pay: 180, status: 'pending' }],
            rateMap: { b: rate(25) },
        });
        // a: from timesheet. b: 4h × $25 (Thursday) estimated.
        expect(d['2026-11-05'].timesheet_cost).toBe(180);
        expect(d['2026-11-05'].estimated_cost).toBe(100);
        expect(d['2026-11-05'].fallback_rate_days).toBe(0);
    });

    it('applies the weekend multiplier to estimates', () => {
        const d = buildDailyMetrics({
            ...base,
            today: '2026-11-08',
            clockedByEmp: { b: { '2026-11-07': 4, '2026-11-08': 4 } },
            rateMap: { b: rate(20) },
        });
        expect(d['2026-11-07'].estimated_cost).toBe(100); // Sat 4 × 20 × 1.25
        expect(d['2026-11-08'].estimated_cost).toBe(120); // Sun 4 × 20 × 1.5
    });

    it('rejected timesheets count for nothing and do not block the estimate', () => {
        const d = buildDailyMetrics({
            ...base,
            clockedByEmp: { a: { '2026-11-04': 5 } },
            timesheets: [{ employee_id: 'a', date: '2026-11-04', actual_hours: 9, gross_pay: 999, status: 'rejected' }],
            rateMap: { a: rate(30) },
        });
        expect(d['2026-11-04']).toMatchObject({ timesheet_hours: 0, timesheet_cost: 0, estimated_cost: 150 });
    });

    it('a $0 Absent timesheet settles the day: no estimate on top', () => {
        const d = buildDailyMetrics({
            ...base,
            clockedByEmp: { a: { '2026-11-04': 5 } },
            timesheets: [{ employee_id: 'a', date: '2026-11-04', actual_hours: 0, gross_pay: 0, status: 'approved' }],
            rateMap: { a: rate(30) },
        });
        expect(d['2026-11-04'].estimated_cost).toBe(0);
    });

    it('costs an unpriced timesheet (hours, $0 pay: no pay rate) instead of taking $0', () => {
        // Live case 2026-11-06: "No Pay Rate Set" timesheets, 6.5h at $0.
        const d = buildDailyMetrics({
            ...base,
            clockedByEmp: { x: { '2026-11-04': 6.5 } },
            timesheets: [{ employee_id: 'x', date: '2026-11-04', actual_hours: 6.5, gross_pay: 0, status: 'pending' }],
        });
        expect(d['2026-11-04']).toMatchObject({ timesheet_hours: 6.5, timesheet_cost: 0, estimated_cost: 195, fallback_rate_days: 1 });
    });

    it('an employee whose rate row is $0 also uses the stand-in and is flagged', () => {
        const d = buildDailyMetrics({ ...base, clockedByEmp: { z: { '2026-11-04': 2 } }, rateMap: { z: rate(0) } });
        expect(d['2026-11-04']).toMatchObject({ estimated_cost: 60, fallback_rate_days: 1 });
    });

    it('flags staff-days costed at the $30 stand-in', () => {
        const d = buildDailyMetrics({ ...base, clockedByEmp: { x: { '2026-11-04': 2 } } });
        expect(d['2026-11-04']).toMatchObject({ estimated_cost: 60, fallback_rate_days: 1 });
    });

    it('does not estimate before the attendance window or after today', () => {
        const d = buildDailyMetrics({
            ...base,
            attendanceFrom: '2026-11-04',
            clockedByEmp: { a: { '2026-11-03': 5, '2026-11-07': 5 } },
            rateMap: { a: rate(30) },
        });
        expect(d['2026-11-03'].estimated_cost).toBe(0);
        expect(d['2026-11-07'].estimated_cost).toBe(0);
    });
});

describe('roll-ups', () => {
    const daily = buildDailyMetrics({
        ...base,
        shiftSales: [
            { trading_date: '2026-11-02', eftpos_sales: 600, cash_sales: 400 },
            { trading_date: '2026-11-06', eftpos_sales: 1500, cash_sales: 500 },
        ],
        timesheets: [
            { employee_id: 'a', date: '2026-11-02', actual_hours: 8, gross_pay: 240, status: 'approved' },
        ],
        clockedByEmp: { a: { '2026-11-06': 8 } },
        rateMap: { a: rate(30) },
        checklist: [
            { status: 'done', shift_date: '2026-11-02' },
            { status: 'done', shift_date: '2026-11-02' },
            { status: 'not_done', shift_date: '2026-11-02' },
            { status: 'not_applicable', shift_date: '2026-11-02' },
            { status: 'pending', shift_date: '2026-11-06' },
        ],
    });

    it('range total adds up the week', () => {
        const t = rangeTotals(daily, WEEK[0], WEEK[6]);
        expect(t.sales).toBe(3000);
        expect(t.card).toBe(2100);
        expect(t.cash).toBe(900);
        expect(t.timesheet_cost).toBe(240);
        expect(t.estimated_cost).toBe(240);
        expect(t.labour_cost).toBe(480);
        expect(t.labour_percentage).toBe(16);
    });

    it('bucket totals equal the range total', () => {
        const buckets = rollUp(daily, bucketsFor({ from: WEEK[0], to: WEEK[6] }, 'day'));
        expect(buckets).toHaveLength(7);
        expect(buckets.reduce((n, b) => n + b.sales, 0)).toBe(3000);
    });

    it('completion leaves N/A out of the denominator', () => {
        const [mon] = rollUp(daily, bucketsFor({ from: WEEK[0], to: WEEK[0] }, 'day'));
        expect(mon).toMatchObject({ tasks_total: 4, tasks_done: 2, tasks_na: 1, completion_percentage: 67 });
    });

    it('labour % is null without sales, not 0 or Infinity', () => {
        const [tue] = rollUp(daily, bucketsFor({ from: WEEK[1], to: WEEK[1] }, 'day'));
        expect(tue.labour_percentage).toBeNull();
        expect(tue.completion_percentage).toBeNull();
    });
});

describe('trendSeries', () => {
    it('computes change against the bucket before and marks the current one in progress', () => {
        const dates: string[] = [];
        for (let i = 1; i <= 30; i++) dates.push(`2026-11-${String(i).padStart(2, '0')}`);
        for (let i = 1; i <= 31; i++) dates.unshift(`2026-10-${String(32 - i).padStart(2, '0')}`);
        const daily = buildDailyMetrics({
            ...base,
            dates,
            shiftSales: [
                { trading_date: '2026-10-26', eftpos_sales: 1000 },
                { trading_date: '2026-11-03', eftpos_sales: 1250 },
            ],
        });
        const weeks = trendSeries(daily, trendBuckets('week', TODAY, 3), TODAY);
        expect(weeks.map((w) => w.sales)).toEqual([0, 1000, 1250]);
        expect(weeks[0].sales_change).toBeNull();
        expect(weeks[1].sales_change).toBeNull(); // no base: previous week was $0
        expect(weeks[2].sales_change).toBe(25);
        expect(weeks[2].in_progress).toBe(true);
        expect(weeks[1].in_progress).toBe(false);
    });
});

describe('trendSeries: future buckets', () => {
    it('gives a future bucket no change figure', () => {
        const daily = buildDailyMetrics({ ...base, shiftSales: [{ trading_date: '2026-11-03', eftpos_sales: 500 }] });
        const [, , next] = trendSeries(daily, trendBuckets('week', '2026-11-13', 3), '2026-11-06').slice(-3);
        expect(next.future).toBe(true);
        expect(next.sales_change).toBeNull();
    });
});
