/**
 * Tests for lib/sales-engine.ts.
 *
 * The primary fixture is a REAL end-of-shift docket (IGA Local Grocer,
 * Register Lane #02, shift #1871, 23/08/2026). Its figures are used verbatim
 * because the whole feature rests on the claim that a docket's own arithmetic
 * proves its figures — a fixture with invented round numbers would not test
 * that claim, and specifically would not catch the GST rounding drift below.
 *
 * TZ is pinned to UTC by vitest.config.ts. Several tests here depend on that:
 * they assert that week boundaries never shift, which is only meaningful when
 * the process timezone differs from the Australian business timezone.
 */

import { describe, it, expect } from 'vitest';
import {
    RECONCILE_TOLERANCE,
    computeGrossProfit,
    deriveShiftTotals,
    operatorBucketKey,
    reconcileShift,
    rollUpDaily,
    rollUpPeriod,
    roundMoney,
    periodDateKeys,
    type ShiftReportFigures,
    type ShiftSaleRow,
} from '@/lib/sales-engine';

/** SHIFT REPORT #1871, 23/08/26 08:03am - 23/08/26 08:08pm, Clerk 2. */
const DOCKET: ShiftReportFigures = {
    gross_sales: 405.94,
    rounding: 0.01,
    nett_sales: 405.95,

    cash_count: 3,
    cash_sales: 33.65,
    eftpos_count: 20,
    eftpos_sales: 372.30,

    opening_float: 350.0,
    safe_drop_count: 1,
    safe_drop_total: 32.65,
    cash_in_drawer: 351.0,

    eftpos_in_drawer: 372.30,

    gst_ex_sales: 118.35,
    gst_inc_sales: 287.60,
    gst_collected: 26.16,

    error_correct_count: 1,
    error_correct_total: 4.0,
    cancel_count: 3,
    cancel_total: 23.79,
    no_sale_count: 1,
};

function checkById(figures: ShiftReportFigures, id: string) {
    return reconcileShift(figures).checks.find((c) => c.id === id)!;
}

describe('roundMoney', () => {
    it('rounds half up where toFixed loses a cent', () => {
        // Number(1.005.toFixed(2)) is 1 on binary floats. This is why the
        // engine does not use the repo's usual toFixed idiom for money.
        expect(roundMoney(1.005)).toBe(1.01);
        expect(roundMoney(2.675)).toBe(2.68);
    });

    it('leaves already-exact cents alone', () => {
        expect(roundMoney(405.95)).toBe(405.95);
        expect(roundMoney(0)).toBe(0);
    });
});

describe('reconcileShift — the real docket', () => {
    it('passes every check', () => {
        const result = reconcileShift(DOCKET);
        expect(result.ok).toBe(true);
        expect(result.suspectFields).toEqual([]);
    });

    it('confirms nett = gross + rounding (405.94 + 0.01)', () => {
        const check = checkById(DOCKET, 'nett_sales');
        expect(check.expected).toBe(405.95);
        expect(check.actual).toBe(405.95);
        expect(check.status).toBe('ok');
    });

    it('confirms cash + card = nett (33.65 + 372.30)', () => {
        const check = checkById(DOCKET, 'tender_split');
        expect(check.actual).toBe(405.95);
        expect(check.status).toBe('ok');
    });

    it('confirms cash drawer (350.00 + 33.65 - 32.65 = 351.00)', () => {
        const check = checkById(DOCKET, 'cash_drawer');
        expect(check.expected).toBe(351.0);
        expect(check.delta).toBe(0);
        expect(check.status).toBe('ok');
    });

    it('confirms the GST split is a second, independent check on nett', () => {
        // 118.35 + 287.60 = 405.95. This does not restate the tender split —
        // it reaches the same total down a different path on the docket.
        const check = checkById(DOCKET, 'gst_split');
        expect(check.actual).toBe(405.95);
        expect(check.status).toBe('ok');
    });

    it('tolerates the 1c GST rounding drift the register actually prints', () => {
        // 287.60 / 11 = 26.1454..., which rounds to 26.15, but the docket
        // prints 26.16 because the register rounds GST per line item and only
        // then totals. This is CORRECT behaviour on a real docket.
        //
        // If someone later "fixes" this into an equality assertion, every
        // genuine docket will fail reconciliation. That is what this test
        // exists to prevent.
        const check = checkById(DOCKET, 'gst_collected');
        expect(check.expected).toBe(26.15);
        expect(check.actual).toBe(26.16);
        expect(Math.abs(check.delta!)).toBeLessThanOrEqual(RECONCILE_TOLERANCE);
        expect(check.status).toBe('ok');
        expect(check.severity).toBe('warning');
    });
});

describe('reconcileShift — catching bad figures', () => {
    it('flags a short drawer as an error and names the cash fields', () => {
        const short = { ...DOCKET, cash_in_drawer: 311.0 };
        const result = reconcileShift(short);

        expect(result.ok).toBe(false);
        const check = result.checks.find((c) => c.id === 'cash_drawer')!;
        expect(check.status).toBe('failed');
        expect(check.delta).toBe(-40);
        expect(check.severity).toBe('error');
        expect(result.suspectFields).toContain('cash_in_drawer');
        expect(result.suspectFields).toContain('safe_drop_total');
    });

    it('catches a misread gross figure, which a derived nett would have hidden', () => {
        // The exact reason nett_sales is stored as printed rather than
        // computed: an OCR misread of 405.94 as 405.34 must FAIL, not be
        // silently absorbed into a recomputed nett.
        const misread = { ...DOCKET, gross_sales: 405.34 };
        const result = reconcileShift(misread);

        expect(result.ok).toBe(false);
        expect(result.checks.find((c) => c.id === 'nett_sales')!.status).toBe('failed');
        expect(result.suspectFields).toContain('gross_sales');
    });

    it('skips checks whose inputs were not captured, without failing the shift', () => {
        const partial: ShiftReportFigures = {
            ...DOCKET,
            cash_in_drawer: null,
            eftpos_in_drawer: null,
            gst_ex_sales: null,
            gst_inc_sales: null,
            gst_collected: null,
        };
        const result = reconcileShift(partial);

        expect(result.ok).toBe(true);
        expect(checkById(partial, 'cash_drawer').status).toBe('skipped');
        expect(checkById(partial, 'gst_split').status).toBe('skipped');
        expect(checkById(partial, 'gst_collected').status).toBe('skipped');
        // The checks that CAN still run, still run.
        expect(checkById(partial, 'nett_sales').status).toBe('ok');
    });

    it('accepts a discrepancy inside tolerance but rejects one outside it', () => {
        expect(reconcileShift({ ...DOCKET, cash_in_drawer: 351.04 }).ok).toBe(true);
        expect(reconcileShift({ ...DOCKET, cash_in_drawer: 351.06 }).ok).toBe(false);
    });
});

describe('deriveShiftTotals', () => {
    it('derives totals and variances from the real docket', () => {
        const totals = deriveShiftTotals(DOCKET);

        expect(totals.total_sales).toBe(405.95);
        expect(totals.transaction_count).toBe(23);
        expect(totals.expected_cash_in_drawer).toBe(351.0);
        expect(totals.cash_variance).toBe(0);
        expect(totals.eftpos_variance).toBe(0);
        expect(totals.reconciliation.ok).toBe(true);
    });

    it('reports a null variance rather than 0 when the drawer was not counted', () => {
        // A drawer that was never counted is not a drawer that balanced.
        const totals = deriveShiftTotals({ ...DOCKET, cash_in_drawer: null });
        expect(totals.cash_variance).toBeNull();
    });
});

describe('computeGrossProfit', () => {
    it('matches what the existing sales routes compute', () => {
        expect(computeGrossProfit(1500.5, 450)).toBe(1050.5);
    });

    it('treats a missing or blank cogs as zero, as the routes do today', () => {
        expect(computeGrossProfit(1500.5, null)).toBe(1500.5);
        expect(computeGrossProfit(1500.5, '')).toBe(1500.5);
    });
});

describe('operatorBucketKey', () => {
    it('treats case and spacing variants as one clerk', () => {
        // Otherwise "clerk 2" and "Clerk 2" split one clerk's takings across
        // two columns in the weekly grid.
        expect(operatorBucketKey('Clerk 2')).toBe(operatorBucketKey('clerk 2'));
        expect(operatorBucketKey('Clerk  2 ')).toBe(operatorBucketKey('Clerk 2'));
    });

    it('keeps genuinely different clerks apart', () => {
        expect(operatorBucketKey('Clerk 1')).not.toBe(operatorBucketKey('Clerk 2'));
        expect(operatorBucketKey('Clerk 1 and 2')).not.toBe(operatorBucketKey('Clerk 1'));
    });
});

function shift(over: Partial<ShiftSaleRow>): ShiftSaleRow {
    return {
        shift_sale_id: 'ss-1',
        trading_date: '2026-08-23',
        operator_label: 'Clerk 2',
        cash_sales: 33.65,
        eftpos_sales: 372.30,
        gst_collected: 26.16,
        cash_variance: 0,
        transaction_count: 23,
        ...over,
    };
}

describe('rollUpDaily', () => {
    it('reproduces the spreadsheet row for a single-clerk day', () => {
        const [day] = rollUpDaily([shift({})]);

        expect(day.cash_sales).toBe(33.65);
        expect(day.card_sales).toBe(372.30);
        expect(day.total_sales).toBe(405.95);
        expect(day.by_clerk).toEqual([
            {
                bucket_key: 'clerk 2',
                label: 'Clerk 2',
                cash_sales: 33.65,
                card_sales: 372.30,
                total_sales: 405.95,
            },
        ]);
    });

    it('tracks card per clerk, not just cash', () => {
        // The spreadsheet had one Card Sales column for the whole day, so a
        // clerk's card takings were unattributable. The form records card
        // against a clerk, so the rollup must keep it that way.
        const [day] = rollUpDaily([
            shift({ shift_sale_id: 'a', operator_label: 'Clerk 1', cash_sales: 60, eftpos_sales: 100 }),
            shift({ shift_sale_id: 'b', operator_label: 'Clerk 2', cash_sales: 33.65, eftpos_sales: 372.30 }),
        ]);

        const clerk1 = day.by_clerk.find((c) => c.label === 'Clerk 1')!;
        expect(clerk1.cash_sales).toBe(60);
        expect(clerk1.card_sales).toBe(100);
        expect(clerk1.total_sales).toBe(160);

        // And the day still totals correctly across both clerks.
        expect(day.card_sales).toBe(472.30);
        expect(day.total_sales).toBe(565.95);
    });

    it('accumulates card across a clerk who works twice in a day', () => {
        const [day] = rollUpDaily([
            shift({ shift_sale_id: 'a', cash_sales: 20, eftpos_sales: 50 }),
            shift({ shift_sale_id: 'b', cash_sales: 15, eftpos_sales: 25 }),
        ]);

        expect(day.by_clerk).toHaveLength(1);
        expect(day.by_clerk[0].card_sales).toBe(75);
        expect(day.by_clerk[0].total_sales).toBe(110);
    });

    it('gives a shared drawer its own column instead of double-counting', () => {
        // The spreadsheet's "Cash Sales - Clerk 1 and 2" column. The owner
        // types the label the docket prints, so the shared drawer becomes its
        // own column — the money must NOT also land in either clerk's solo
        // column, which would double the day's cash.
        const [day] = rollUpDaily([
            shift({ shift_sale_id: 'a', operator_label: 'Clerk 1', cash_sales: 100 }),
            shift({ shift_sale_id: 'b', operator_label: 'Clerk 1 and 2', cash_sales: 60 }),
        ]);

        expect(day.by_clerk.map((c) => [c.label, c.cash_sales])).toEqual([
            ['Clerk 1', 100],
            ['Clerk 1 and 2', 60],
        ]);
        expect(day.cash_sales).toBe(160);
    });

    it('merges case variants of the same clerk into one column', () => {
        const [day] = rollUpDaily([
            shift({ shift_sale_id: 'a', operator_label: 'Clerk 2', cash_sales: 20 }),
            shift({ shift_sale_id: 'b', operator_label: 'clerk 2', cash_sales: 15 }),
        ]);

        expect(day.by_clerk).toHaveLength(1);
        expect(day.by_clerk[0].cash_sales).toBe(35);
    });

    it('accumulates a clerk who works two shifts into one column', () => {
        const [day] = rollUpDaily([
            shift({ shift_sale_id: 'a', cash_sales: 20 }),
            shift({ shift_sale_id: 'b', cash_sales: 15 }),
        ]);

        expect(day.by_clerk).toHaveLength(1);
        expect(day.by_clerk[0].cash_sales).toBe(35);
        expect(day.shift_count).toBe(2);
    });

    it('rounds each sum once rather than once per addend', () => {
        // Ten shifts of 0.1 must total exactly 1.00. Rounding per addition
        // compounds float error; this pins the accumulate-raw-then-round rule.
        const shifts = Array.from({ length: 10 }, (_, i) =>
            shift({ shift_sale_id: `s${i}`, cash_sales: 0.1, eftpos_sales: 0 }),
        );
        expect(rollUpDaily(shifts)[0].cash_sales).toBe(1);
    });

    it('separates trading dates and returns them in order', () => {
        const days = rollUpDaily([
            shift({ shift_sale_id: 'b', trading_date: '2026-08-24' }),
            shift({ shift_sale_id: 'a', trading_date: '2026-08-23' }),
        ]);
        expect(days.map((d) => d.trading_date)).toEqual(['2026-08-23', '2026-08-24']);
    });
});

describe('periodDateKeys', () => {
    it('returns fourteen dates for a fortnight, from the same Monday as the week', () => {
        const keys = periodDateKeys('2026-08-23', 'fortnight');
        expect(keys).toHaveLength(14);
        expect(keys[0]).toBe('2026-08-17');
        expect(keys[13]).toBe('2026-08-30');
    });

    it('starts weeks on Monday, matching the rostering convention', () => {
        // 2026-08-23 is a Sunday — it belongs to the week starting Monday
        // 2026-08-17, not the one starting the next day.
        expect(periodDateKeys('2026-08-23', 'week')[0]).toBe('2026-08-17');
        expect(periodDateKeys('2026-08-23', 'week')[6]).toBe('2026-08-23');
        expect(periodDateKeys('2026-08-17', 'week')[0]).toBe('2026-08-17');
    });

    it('does not shift a day under a UTC process timezone', () => {
        // vitest pins TZ=UTC. An Australian business is always ahead of UTC,
        // so any use of toISOString() in the date maths would surface here.
        expect(periodDateKeys('2026-08-24', 'week')).toEqual([
            '2026-08-24', '2026-08-25', '2026-08-26', '2026-08-27',
            '2026-08-28', '2026-08-29', '2026-08-30',
        ]);
    });

    it('spans a month boundary correctly for a week', () => {
        expect(periodDateKeys('2026-09-01', 'week')[0]).toBe('2026-08-31');
    });

    it('holds across the AEDT transition', () => {
        // First Sunday in October 2026 is the 4th — DST starts in NSW/VIC.
        // The engine works in calendar labels, so the week is unaffected.
        expect(periodDateKeys('2026-10-04', 'week')[0]).toBe('2026-09-28');
        expect(periodDateKeys('2026-10-05', 'week')[0]).toBe('2026-10-05');
    });

    it('covers a whole calendar month, whatever its length', () => {
        const august = periodDateKeys('2026-08-14', 'month');
        expect(august).toHaveLength(31);
        expect(august[0]).toBe('2026-08-01');
        expect(august[30]).toBe('2026-08-31');

        expect(periodDateKeys('2026-09-14', 'month')).toHaveLength(30);
    });

    it('handles February in a leap year and a common year', () => {
        expect(periodDateKeys('2028-02-10', 'month')).toHaveLength(29);
        expect(periodDateKeys('2026-02-10', 'month')).toHaveLength(28);
    });
});

describe('rollUpPeriod — a week', () => {
    const week = () =>
        rollUpPeriod(
            rollUpDaily([
                shift({ shift_sale_id: 'a', trading_date: '2026-08-17', cash_sales: 100, eftpos_sales: 400 }),
                shift({ shift_sale_id: 'b', trading_date: '2026-08-19', cash_sales: 50, eftpos_sales: 250 }),
            ]),
            'week',
            '2026-08-17',
        );

    it('zero-fills days with no trade so the grid always has 7 rows', () => {
        const w = week();
        expect(w.days).toHaveLength(7);
        expect(w.start_date).toBe('2026-08-17');
        expect(w.end_date).toBe('2026-08-23');
        expect(w.days[1].total_sales).toBe(0);
        expect(w.days[1].shift_count).toBe(0);
    });

    it('totals the week the way the spreadsheet does', () => {
        const w = week();
        expect(w.cash_sales).toBe(150);
        expect(w.card_sales).toBe(650);
        expect(w.total_sales).toBe(800);
        expect(w.shift_count).toBe(2);
    });

    it('snaps an anchor mid-week back to the Monday', () => {
        // The route passes whatever date the user is looking at; the engine
        // decides the boundaries, so a Tuesday-to-Monday week is impossible.
        const w = rollUpPeriod(
            rollUpDaily([shift({ trading_date: '2026-08-19', cash_sales: 50, eftpos_sales: 250 })]),
            'week',
            '2026-08-21',
        );
        expect(w.start_date).toBe('2026-08-17');
        expect(w.total_sales).toBe(300);
    });

    it('ignores days outside the period', () => {
        // The caller may hand over a wider query result without pre-filtering.
        const w = rollUpPeriod(
            rollUpDaily([
                shift({ shift_sale_id: 'in', trading_date: '2026-08-17', cash_sales: 100, eftpos_sales: 0 }),
                shift({ shift_sale_id: 'out', trading_date: '2026-08-31', cash_sales: 999, eftpos_sales: 0 }),
            ]),
            'week',
            '2026-08-17',
        );
        expect(w.total_sales).toBe(100);
    });
});

describe('rollUpPeriod — a fortnight', () => {
    it('returns fourteen rows spanning both weeks', () => {
        const f = rollUpPeriod(
            rollUpDaily([shift({ trading_date: '2026-08-23', cash_sales: 33.65, eftpos_sales: 372.30 })]),
            'fortnight',
            '2026-08-23',
        );

        expect(f.days).toHaveLength(14);
        expect(f.start_date).toBe('2026-08-17');
        expect(f.end_date).toBe('2026-08-30');
        expect(f.total_sales).toBe(405.95);
    });

    it('picks up trade in the SECOND week, not just the anchor week', () => {
        // The bug a fortnight invites: snapping to the anchor's week and then
        // reporting seven days of it under a fourteen-day heading.
        const f = rollUpPeriod(
            rollUpDaily([
                shift({ shift_sale_id: 'a', trading_date: '2026-08-18', cash_sales: 100, eftpos_sales: 0 }),
                shift({ shift_sale_id: 'b', trading_date: '2026-08-27', cash_sales: 50, eftpos_sales: 0 }),
            ]),
            'fortnight',
            '2026-08-17',
        );

        expect(f.total_sales).toBe(150);
    });

    it('reports days with no trade as empty rows, not absent ones', () => {
        const f = rollUpPeriod([], 'fortnight', '2026-08-23');

        expect(f.days).toHaveLength(14);
        expect(f.shift_count).toBe(0);
        expect(f.total_sales).toBe(0);
    });
});

describe('rollUpPeriod — a month', () => {
    const month = () =>
        rollUpPeriod(
            rollUpDaily([
                shift({ shift_sale_id: 'a', trading_date: '2026-08-01', operator_label: 'Clerk 1', cash_sales: 100, eftpos_sales: 200 }),
                shift({ shift_sale_id: 'b', trading_date: '2026-08-17', operator_label: 'Clerk 2', cash_sales: 50, eftpos_sales: 150 }),
                shift({ shift_sale_id: 'c', trading_date: '2026-08-31', operator_label: 'Clerk 1', cash_sales: 25, eftpos_sales: 75 }),
            ]),
            'month',
            '2026-08-17',
        );

    it('covers every day of the month including the first and last', () => {
        const m = month();
        expect(m.days).toHaveLength(31);
        expect(m.start_date).toBe('2026-08-01');
        expect(m.end_date).toBe('2026-08-31');
        expect(m.days[0].total_sales).toBe(300);
        expect(m.days[30].total_sales).toBe(100);
    });

    it('totals the whole month', () => {
        const m = month();
        expect(m.cash_sales).toBe(175);
        expect(m.card_sales).toBe(425);
        expect(m.total_sales).toBe(600);
        expect(m.shift_count).toBe(3);
    });

    it('accumulates per-clerk cash across the month for the footer row', () => {
        // Clerk 1 traded on the 1st and the 31st — the footer must add both,
        // which is the column the spreadsheet computed by hand.
        const m = month();
        expect(m.by_clerk.map((c) => [c.label, c.cash_sales])).toEqual([
            ['Clerk 1', 125],
            ['Clerk 2', 50],
        ]);
    });

    it('accumulates per-clerk card across the month too', () => {
        const m = month();
        expect(m.by_clerk.map((c) => [c.label, c.card_sales, c.total_sales])).toEqual([
            ['Clerk 1', 275, 400],
            ['Clerk 2', 150, 200],
        ]);
    });

    it('has per-clerk totals that sum to the period total', () => {
        // The footer row and the headline figure are computed separately; if
        // they ever disagree the grid is lying about one of them.
        const m = month();
        const fromClerks = m.by_clerk.reduce((sum, c) => sum + c.total_sales, 0);
        expect(Math.round(fromClerks * 100) / 100).toBe(m.total_sales);
    });

    it('agrees with the sum of its days', () => {
        // The same shifts rolled up two ways must produce the same money —
        // this is what stops the daily, weekly and monthly views disagreeing.
        const days = rollUpDaily([
            shift({ shift_sale_id: 'a', trading_date: '2026-08-03', cash_sales: 10, eftpos_sales: 20 }),
            shift({ shift_sale_id: 'b', trading_date: '2026-08-11', cash_sales: 30, eftpos_sales: 40 }),
            shift({ shift_sale_id: 'c', trading_date: '2026-08-25', cash_sales: 50, eftpos_sales: 60 }),
        ]);

        const monthTotal = rollUpPeriod(days, 'month', '2026-08-15').total_sales;
        const dayTotal = days.reduce((sum, d) => sum + d.total_sales, 0);

        expect(monthTotal).toBe(210);
        expect(dayTotal).toBe(210);
    });
});

describe('rollUpPeriod — salary', () => {
    it('reports a null salary rather than 0 when payroll has not run', () => {
        // A period with no payroll must not render as "0% labour cost", which
        // reads as an outstandingly good week rather than as missing data.
        const w = rollUpPeriod(rollUpDaily([shift({})]), 'week', '2026-08-17');
        expect(w.salary).toBeNull();
        expect(w.labour_percentage).toBeNull();
    });

    it('derives labour percentage when a salary is supplied', () => {
        const w = rollUpPeriod(
            rollUpDaily([shift({ trading_date: '2026-08-17', cash_sales: 100, eftpos_sales: 700 })]),
            'week',
            '2026-08-17',
            { '2026-08-17': 200 },
        );
        expect(w.salary).toBe(200);
        expect(w.labour_percentage).toBe(25);
    });

    it('keys the salary on the period start, not the anchor', () => {
        const w = rollUpPeriod(
            rollUpDaily([shift({ trading_date: '2026-08-19', cash_sales: 100, eftpos_sales: 700 })]),
            'week',
            '2026-08-21',
            { '2026-08-17': 200 },
        );
        expect(w.salary).toBe(200);
    });

    it('returns null rather than Infinity for a salaried period with no sales', () => {
        const w = rollUpPeriod(rollUpDaily([]), 'week', '2026-08-17', { '2026-08-17': 900 });
        expect(w.total_sales).toBe(0);
        expect(w.labour_percentage).toBeNull();
    });
});

