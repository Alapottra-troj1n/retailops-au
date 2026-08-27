/**
 * Shift-sales maths: the single place every derived sales number is computed.
 *
 * The store keeps a weekly spreadsheet whose columns are all hand-arithmetic
 * over POS end-of-shift dockets — per-clerk cash, combined cash, weekly cash,
 * card, daily total, weekly total, salary. Every one of those is derivable from
 * the docket, so none of them should ever be typed. This module derives them;
 * routes and pages only ever read the result.
 *
 * Everything here is PURE — no DB, no clock, no timezone lookups. Dates arrive
 * as `YYYY-MM-DD` calendar keys (see `lib/calendar-period.ts` for why a date is
 * a label and never an instant). Being pure is what lets the review form call
 * `reconcileShift` on every keystroke and lets the whole engine be tested
 * without a database.
 *
 * Money is `number`, matching the existing `numeric(10,2)` columns and the
 * `Number(x.toFixed(2))` convention in the payroll and timesheet engines.
 * Integer cents was considered and rejected: `SalesData.total_sales` is dollars
 * and is summed together with these figures in the weekly view, so a module
 * that spoke cents would guarantee a 100x bug at the boundary.
 */

import { generateDateRange, type CalendarPeriod } from './calendar-period';

/** Australian GST: a tax-inclusive price contains 1/11th GST. */
export const GST_DIVISOR = 11;

/**
 * Cent-level slack for reconciliation checks.
 *
 * A register rounds GST per line item and only then totals, so the docket's
 * printed "GST Collected" legitimately differs from `gst_inc_sales / 11`. The
 * real docket this module was built against prints 26.16 where the division
 * gives 26.15 — out by exactly 1c, with nothing wrong. Anything inside this
 * tolerance is arithmetic noise; anything outside is worth showing the owner.
 */
export const RECONCILE_TOLERANCE = 0.05;

/**
 * Half-up to cents, EPSILON-nudged.
 *
 * Not `Number(x.toFixed(2))` — the repo's usual idiom — because `toFixed`
 * rounds 1.005 down to "1.00" on binary floats and silently loses a cent.
 *
 * Apply this ONCE per sum, never per addend. Rounding each term before adding
 * compounds the error across a week; `rollUpDaily` and `rollUpPeriod` below
 * both accumulate raw and round at the boundary for exactly this reason.
 */
export function roundMoney(value: number): number {
    return Math.round((value + Number.EPSILON) * 100) / 100;
}

/** Coerces a possibly-null/blank numeric DB or form value to a number. */
export function toAmount(value: unknown): number {
    if (value === null || value === undefined || value === '') return 0;
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
}

/**
 * The raw figures transcribed from one end-of-shift docket.
 *
 * Field names match the `ShiftSale` columns so there is no mapping layer, and
 * they mirror the docket's own labels so a reviewer can check the form against
 * the paper line by line. Nothing derived belongs in here.
 *
 * `nett_sales` is stored AS PRINTED rather than computed from
 * `gross_sales + rounding`. That is the whole point: recording what the
 * register printed is what makes `nett <> gross + rounding` detectable. Derive
 * it instead and a misread gross figure is silently absorbed.
 *
 * The nullable fields are the ones a hand-keyed shift may legitimately omit
 * when the user is working without a docket in front of them.
 */
export interface ShiftReportFigures {
    /**
     * GROSS SALES RECONCILIATION
     *
     * Null on a SUMMARY entry — the owner recorded only cash and card, which is
     * all the store's spreadsheet ever held. Null means "not captured", and
     * `reconcileShift` skips every check that needs it. Defaulting these to 0
     * instead would make the identities pass trivially and the review form
     * would announce that a shift nobody checked balances.
     */
    gross_sales: number | null;
    rounding: number;
    nett_sales: number | null;

    /** NETT SALES RECONCILIATION */
    cash_count: number;
    cash_sales: number;
    eftpos_count: number;
    eftpos_sales: number;

    /** CASH RECONCILIATION */
    opening_float: number;
    safe_drop_count: number;
    safe_drop_total: number;
    cash_in_drawer: number | null;

    /** EFTPOS RECONCILIATION */
    eftpos_in_drawer: number | null;

    /** GST RECONCILIATION */
    gst_ex_sales: number | null;
    gst_inc_sales: number | null;
    gst_collected: number | null;

    /** SECURITY TRANSACTIONS */
    error_correct_count: number;
    error_correct_total: number;
    cancel_count: number;
    cancel_total: number;
    no_sale_count: number;
}

export type ReconcileCheckId =
    | 'nett_sales'
    | 'tender_split'
    | 'cash_drawer'
    | 'eftpos_drawer'
    | 'gst_split'
    | 'gst_collected';

export interface ReconcileCheck {
    id: ReconcileCheckId;
    /** Plain-words verdict for the UI. Never mentions a field name. */
    label: string;
    expected: number | null;
    actual: number | null;
    /** actual - expected. Negative means short. Null when the check was skipped. */
    delta: number | null;
    /** 'skipped' when an input was not captured — neither pass nor fail. */
    status: 'ok' | 'failed' | 'skipped';
    /**
     * 'warning' for gst_collected only, where per-line rounding makes an exact
     * match impossible. Everything else is a genuine arithmetic error.
     */
    severity: 'error' | 'warning';
    /** Fields implicated when this check fails — drives the form's "check this" state. */
    fields: (keyof ShiftReportFigures)[];
}

export interface ShiftReconciliation {
    /** True when no check failed. Skipped checks do not fail a shift. */
    ok: boolean;
    checks: ReconcileCheck[];
    /** Union of `fields` across every failed check, deduped. */
    suspectFields: (keyof ShiftReportFigures)[];
}

export interface ShiftTotals {
    /** cash + eftpos. Equals the printed nett on a docket that reconciles. */
    total_sales: number;
    transaction_count: number;
    /** opening_float + cash sales - safe drops. */
    expected_cash_in_drawer: number;
    /** counted - expected. Negative means the drawer is short. Null if uncounted. */
    cash_variance: number | null;
    /** settled - eftpos sales. Null if not captured. */
    eftpos_variance: number | null;
    reconciliation: ShiftReconciliation;
}

interface CheckSpec {
    id: ReconcileCheckId;
    label: string;
    expected: number | null;
    actual: number | null;
    severity?: 'error' | 'warning';
    fields: (keyof ShiftReportFigures)[];
}

function runCheck(spec: CheckSpec): ReconcileCheck {
    const severity = spec.severity ?? 'error';

    if (spec.expected === null || spec.actual === null) {
        return { ...spec, severity, delta: null, status: 'skipped' };
    }

    const delta = roundMoney(spec.actual - spec.expected);
    return {
        ...spec,
        severity,
        expected: roundMoney(spec.expected),
        actual: roundMoney(spec.actual),
        delta,
        status: Math.abs(delta) <= RECONCILE_TOLERANCE ? 'ok' : 'failed',
    };
}

/**
 * Checks one docket against its own arithmetic.
 *
 * These checks are the point of the feature. The spreadsheet can only record
 * what someone typed; the docket carries enough redundancy to prove the numbers
 * agree with themselves. That redundancy is also what makes the image path
 * trustworthy — a vision model's self-reported confidence is not calibrated,
 * but a figure that satisfies four independent identities is correct whatever
 * the model claimed. See `lib/receipt-extract.ts`, which downgrades confidence
 * for any field appearing in `suspectFields`.
 */
export function reconcileShift(figures: ShiftReportFigures): ShiftReconciliation {
    const expectedCash = roundMoney(
        figures.opening_float + figures.cash_sales - figures.safe_drop_total,
    );

    const gstSplit =
        figures.gst_ex_sales === null || figures.gst_inc_sales === null
            ? null
            : roundMoney(figures.gst_ex_sales + figures.gst_inc_sales);

    const checks: ReconcileCheck[] = [
        runCheck({
            id: 'nett_sales',
            label: 'Nett sales matches gross plus rounding',
            expected:
                figures.gross_sales === null
                    ? null
                    : roundMoney(figures.gross_sales + figures.rounding),
            actual: figures.nett_sales,
            fields: ['gross_sales', 'rounding', 'nett_sales'],
        }),
        runCheck({
            id: 'tender_split',
            label: 'Cash plus card matches nett sales',
            expected: figures.nett_sales,
            actual: roundMoney(figures.cash_sales + figures.eftpos_sales),
            fields: ['cash_sales', 'eftpos_sales', 'nett_sales'],
        }),
        runCheck({
            id: 'cash_drawer',
            label: 'Cash counted matches cash expected',
            expected: expectedCash,
            actual: figures.cash_in_drawer,
            fields: ['cash_in_drawer', 'opening_float', 'cash_sales', 'safe_drop_total'],
        }),
        runCheck({
            id: 'eftpos_drawer',
            label: 'Card settled matches card sold',
            expected: figures.eftpos_sales,
            actual: figures.eftpos_in_drawer,
            fields: ['eftpos_in_drawer', 'eftpos_sales'],
        }),
        runCheck({
            id: 'gst_split',
            label: 'GST-free plus GST-inclusive matches nett sales',
            expected: figures.nett_sales,
            actual: gstSplit,
            fields: ['gst_ex_sales', 'gst_inc_sales'],
        }),
        // Warning, not error: the register rounds GST per line item, so this is
        // expected to be a cent or two out on a perfectly good docket.
        runCheck({
            id: 'gst_collected',
            label: 'GST collected matches one eleventh of GST-inclusive sales',
            expected:
                figures.gst_inc_sales === null
                    ? null
                    : roundMoney(figures.gst_inc_sales / GST_DIVISOR),
            actual: figures.gst_collected,
            severity: 'warning',
            fields: ['gst_collected', 'gst_inc_sales'],
        }),
    ];

    const failed = checks.filter((c) => c.status === 'failed');
    const suspectFields = [...new Set(failed.flatMap((c) => c.fields))];

    return { ok: failed.length === 0, checks, suspectFields };
}

/**
 * True when the shift carries enough docket detail to be worth reconciling.
 *
 * A SUMMARY entry — cash and card only, which is all the store's spreadsheet
 * ever held — has nothing to check against: cash + card IS the total, with no
 * second figure to compare it to. Showing a reconciliation verdict there would
 * be theatre. The review form uses this to decide whether to show the
 * balance banner at all.
 */
export function hasDocketDetail(figures: ShiftReportFigures): boolean {
    return (
        figures.gross_sales !== null ||
        figures.nett_sales !== null ||
        figures.cash_in_drawer !== null ||
        figures.eftpos_in_drawer !== null ||
        figures.gst_inc_sales !== null ||
        figures.gst_ex_sales !== null ||
        figures.gst_collected !== null
    );
}

/** Cash plus card — the spreadsheet's "Total" column, derived not typed. */
export function summaryTotal(figures: ShiftReportFigures): number {
    return roundMoney(figures.cash_sales + figures.eftpos_sales);
}

/** Derives one shift's totals and reconciles it. */
export function deriveShiftTotals(figures: ShiftReportFigures): ShiftTotals {
    const expected_cash_in_drawer = roundMoney(
        figures.opening_float + figures.cash_sales - figures.safe_drop_total,
    );

    return {
        total_sales: roundMoney(figures.cash_sales + figures.eftpos_sales),
        transaction_count: figures.cash_count + figures.eftpos_count,
        expected_cash_in_drawer,
        cash_variance:
            figures.cash_in_drawer === null
                ? null
                : roundMoney(figures.cash_in_drawer - expected_cash_in_drawer),
        eftpos_variance:
            figures.eftpos_in_drawer === null
                ? null
                : roundMoney(figures.eftpos_in_drawer - figures.eftpos_sales),
        reconciliation: reconcileShift(figures),
    };
}

/** `total_sales - cogs`, extracted from the two sales routes that duplicate it. */
export function computeGrossProfit(totalSales: unknown, cogs: unknown): number {
    return roundMoney(toAmount(totalSales) - toAmount(cogs));
}

/** Docket figure columns, in the order they appear on the printed report. */
export const FIGURE_FIELDS = [
    'gross_sales', 'rounding', 'nett_sales',
    'cash_count', 'cash_sales', 'eftpos_count', 'eftpos_sales',
    'opening_float', 'safe_drop_count', 'safe_drop_total', 'cash_in_drawer',
    'eftpos_in_drawer',
    'gst_ex_sales', 'gst_inc_sales', 'gst_collected',
    'error_correct_count', 'error_correct_total',
    'cancel_count', 'cancel_total', 'no_sale_count',
] as const;

const COUNT_FIELDS = new Set<string>([
    'cash_count', 'eftpos_count', 'safe_drop_count',
    'error_correct_count', 'cancel_count', 'no_sale_count',
]);

/**
 * Money the register always prints, so an absent value means zero rather than
 * unknown. Everything else stays null when absent.
 */
const MONEY_DEFAULT_ZERO = new Set<string>([
    'rounding', 'cash_sales', 'eftpos_sales', 'opening_float', 'safe_drop_total',
    'error_correct_total', 'cancel_total',
]);

/**
 * Reads docket figures out of a request body or a DB row into engine shape.
 *
 * The null-versus-zero distinction is the whole point. A drawer that was never
 * counted is not a drawer that balanced: leaving `cash_in_drawer` null makes
 * `reconcileShift` SKIP that check, where defaulting it to 0 would report a
 * spectacular fake shortfall on every hand-keyed shift.
 */
export function readFigures(body: Record<string, unknown>): ShiftReportFigures {
    const out: Record<string, number | null> = {};

    for (const field of FIGURE_FIELDS) {
        const raw = body[field];
        const missing = raw === undefined || raw === null || raw === '';

        if (COUNT_FIELDS.has(field)) {
            out[field] = missing ? 0 : Math.trunc(Number(raw));
        } else if (missing) {
            out[field] = MONEY_DEFAULT_ZERO.has(field) ? 0 : null;
        } else {
            out[field] = Number(raw);
        }
    }

    return out as unknown as ShiftReportFigures;
}

/** One shift as the rollups need it — identity plus the two tender figures. */
export interface ShiftSaleRow {
    shift_sale_id: string;
    trading_date: string;
    /**
     * The operator VERBATIM as the docket prints it.
     *
     * This string is the entire clerk dimension. There is no mapping table and
     * no link to `Employee`: the owner types what the docket says, and that is
     * the weekly grid's column. It handles the shared-drawer case for free —
     * the docket reads "Clerk 1 and 2", so that becomes its own column, which
     * is exactly what the store's spreadsheet always did.
     */
    operator_label: string;
    cash_sales: number;
    eftpos_sales: number;
    gst_collected: number;
    cash_variance: number | null;
    transaction_count: number;
}

/**
 * Stable identity for a cash column in the weekly grid.
 *
 * Case- and spacing-insensitive so that "clerk 2", "Clerk 2" and "Clerk  2"
 * are one column rather than three. The first spelling seen supplies the
 * display label.
 */
export function operatorBucketKey(operatorLabel: string): string {
    return operatorLabel.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * One clerk's takings.
 *
 * Card is tracked per clerk as well as cash. The store's spreadsheet had a
 * single Card Sales column for the whole day, but the shift form records card
 * against a clerk like everything else, so aggregating it away would lose
 * information the owner has already typed — and leave them unable to answer
 * "whose card sales were those?".
 */
export interface ClerkCash {
    /** Matches `operatorBucketKey`. */
    bucket_key: string;
    /** "Clerk 2", or "Clerk 1 and 2" for a shared drawer, as first entered. */
    label: string;
    cash_sales: number;
    card_sales: number;
    /** cash + card for this clerk. */
    total_sales: number;
}

export interface DailySales {
    trading_date: string;
    /** One entry per operator bucket that traded, ordered by label. */
    by_clerk: ClerkCash[];
    cash_sales: number;
    card_sales: number;
    total_sales: number;
    gst_collected: number;
    cash_variance: number;
    transaction_count: number;
    shift_count: number;
}

/**
 * Collapses shifts into one row per trading date.
 *
 * `by_clerk` reproduces the spreadsheet's per-clerk cash columns, except that
 * the columns are discovered from what was actually entered rather than fixed
 * at "Clerk 1 / Clerk 2 / Clerk 1 and 2". The fixed version only works while
 * the store has exactly two clerks and forces a third to be folded into
 * someone else's total; grouping by the label the docket printed carries the
 * same information for any number of clerks, and the spreadsheet's combined
 * column is just `cash_sales`.
 *
 * Sums accumulate RAW and are rounded once at the end — see `roundMoney`.
 */
export function rollUpDaily(shifts: ShiftSaleRow[]): DailySales[] {
    interface Accum {
        trading_date: string;
        buckets: Map<string, { label: string; cash: number; card: number }>;
        cash: number;
        card: number;
        gst: number;
        variance: number;
        transaction_count: number;
        shift_count: number;
    }

    const byDate = new Map<string, Accum>();

    for (const shift of shifts) {
        let day = byDate.get(shift.trading_date);
        if (!day) {
            day = {
                trading_date: shift.trading_date,
                buckets: new Map(),
                cash: 0,
                card: 0,
                gst: 0,
                variance: 0,
                transaction_count: 0,
                shift_count: 0,
            };
            byDate.set(shift.trading_date, day);
        }

        // The same operator can run more than one shift a day — a break, or a
        // second register — so accumulate into the bucket rather than pushing
        // a duplicate column.
        const key = operatorBucketKey(shift.operator_label);
        const bucket = day.buckets.get(key);
        if (bucket) {
            bucket.cash += shift.cash_sales;
            bucket.card += shift.eftpos_sales;
        } else {
            day.buckets.set(key, {
                label: shift.operator_label.trim().replace(/\s+/g, ' '),
                cash: shift.cash_sales,
                card: shift.eftpos_sales,
            });
        }

        day.cash += shift.cash_sales;
        day.card += shift.eftpos_sales;
        day.gst += shift.gst_collected;
        day.variance += shift.cash_variance ?? 0;
        day.transaction_count += shift.transaction_count;
        day.shift_count += 1;
    }

    return [...byDate.values()]
        .map((day) => ({
            trading_date: day.trading_date,
            by_clerk: [...day.buckets.entries()]
                .map(([bucket_key, b]) => ({
                    bucket_key,
                    label: b.label,
                    cash_sales: roundMoney(b.cash),
                    card_sales: roundMoney(b.card),
                    total_sales: roundMoney(b.cash + b.card),
                }))
                .sort((a, b) => a.label.localeCompare(b.label)),
            cash_sales: roundMoney(day.cash),
            card_sales: roundMoney(day.card),
            total_sales: roundMoney(day.cash + day.card),
            gst_collected: roundMoney(day.gst),
            cash_variance: roundMoney(day.variance),
            transaction_count: day.transaction_count,
            shift_count: day.shift_count,
        }))
        .sort((a, b) => a.trading_date.localeCompare(b.trading_date));
}

/**
 * The three windows the sales screens offer.
 *
 * Exactly `CalendarPeriod` from lib/calendar-period.ts, so a sales fortnight and
 * a roster fortnight can never disagree about which dates they contain.
 *
 * There is no `day` window. A single date is not a reporting period — it made a
 * one-row grid and a one-column calendar, neither of which says anything the
 * week does not say better, and it was the only period the calendar had to be
 * disabled for. Entering ONE day's sales is still a single click: that is what
 * the Add daily sales button does, and it is unaffected by which window is on
 * screen.
 */
export type SalesPeriod = CalendarPeriod;

export const SALES_PERIOD_LABELS: Record<SalesPeriod, string> = {
    week: 'Weekly',
    fortnight: 'Fortnightly',
    month: 'Monthly',
};

export interface PeriodSales {
    period: SalesPeriod;
    /** First date of the period, `YYYY-MM-DD`. */
    start_date: string;
    /** Last date of the period, `YYYY-MM-DD`. */
    end_date: string;
    /**
     * Every date in the period, in order, with no-trade days zero-filled: 7 for
     * a week, 14 for a fortnight, 28-31 for a month. Zero-filling is what lets the
     * grid show a row for a day nobody entered, rather than silently omitting
     * it and making a gap look like a closed day.
     */
    days: DailySales[];
    /** Every clerk seen in the period, for the grid's column headers. */
    clerk_columns: { bucket_key: string; label: string }[];
    /** Per-clerk cash across the whole period — the grid's footer row. */
    by_clerk: ClerkCash[];
    cash_sales: number;
    card_sales: number;
    total_sales: number;
    gst_collected: number;
    cash_variance: number;
    transaction_count: number;
    shift_count: number;
    /** Gross wages for the period. Always null — payroll is out of scope. */
    salary: number | null;
    /** salary / total_sales * 100. Null when either input is unavailable. */
    labour_percentage: number | null;
}

function emptyDay(trading_date: string): DailySales {
    return {
        trading_date,
        by_clerk: [],
        cash_sales: 0,
        card_sales: 0,
        total_sales: 0,
        gst_collected: 0,
        cash_variance: 0,
        transaction_count: 0,
        shift_count: 0,
    };
}


/**
 * Every `YYYY-MM-DD` date in the period containing `dateKey`.
 *
 * Delegates entirely to `generateDateRange` in lib/calendar-period.ts — the same
 * function the roster and timesheet calendars use — so a sales week and a roster
 * week can never disagree about which day a week starts on. Weeks and fortnights
 * are Monday-based there, matching Australian rostering convention.
 */
export function periodDateKeys(dateKey: string, period: SalesPeriod): string[] {
    const [y, m, d] = dateKey.split('-').map(Number);
    return generateDateRange(new Date(y, m - 1, d), period);
}

/**
 * Rolls daily rows up into one period — a week, a fortnight, or a month.
 *
 * One function for all three rather than a rollUpWeekly and a rollUpMonthly:
 * the arithmetic is identical and only the set of dates differs, so a second
 * copy would be a second place for the rounding rule to drift.
 *
 * `days` may contain dates outside the period; anything outside is ignored, so
 * a caller can hand over a wider query result without pre-filtering.
 *
 * `salaryByPeriodStart` is keyed by the period's first date. Nothing supplies
 * it today — payroll is out of scope — and a missing key yields a null salary
 * and a null percentage rather than zero, so the UI can distinguish "no payroll
 * data" from "a genuinely free week".
 */
export function rollUpPeriod(
    days: DailySales[],
    period: SalesPeriod,
    anchor: string,
    salaryByPeriodStart: Record<string, number> = {},
): PeriodSales {
    const keys = periodDateKeys(anchor, period);
    const present = new Map(days.map((d) => [d.trading_date, d]));
    const filled = keys.map((k) => present.get(k) ?? emptyDay(k));

    // Raw sums, rounded once — never a sum of pre-rounded values.
    const cash_sales = roundMoney(filled.reduce((s, d) => s + d.cash_sales, 0));
    const card_sales = roundMoney(filled.reduce((s, d) => s + d.card_sales, 0));
    const total_sales = roundMoney(cash_sales + card_sales);

    // Per-clerk totals across the whole period. Accumulated here rather than in
    // the grid so the footer row is derived by the same code as everything else.
    const clerkTotals = new Map<string, { label: string; cash: number; card: number }>();
    for (const day of filled) {
        for (const clerk of day.by_clerk) {
            const running = clerkTotals.get(clerk.bucket_key);
            if (running) {
                running.cash += clerk.cash_sales;
                running.card += clerk.card_sales;
            } else {
                clerkTotals.set(clerk.bucket_key, {
                    label: clerk.label,
                    cash: clerk.cash_sales,
                    card: clerk.card_sales,
                });
            }
        }
    }

    const by_clerk: ClerkCash[] = [...clerkTotals.entries()]
        .map(([bucket_key, c]) => ({
            bucket_key,
            label: c.label,
            cash_sales: roundMoney(c.cash),
            card_sales: roundMoney(c.card),
            total_sales: roundMoney(c.cash + c.card),
        }))
        .sort((a, b) => a.label.localeCompare(b.label));

    // Keyed on the period's START, not the anchor — the caller may anchor
    // anywhere inside the period.
    const salary =
        keys[0] in salaryByPeriodStart ? roundMoney(salaryByPeriodStart[keys[0]]) : null;

    return {
        period,
        start_date: keys[0],
        end_date: keys[keys.length - 1],
        days: filled,
        clerk_columns: by_clerk.map(({ bucket_key, label }) => ({ bucket_key, label })),
        by_clerk,
        cash_sales,
        card_sales,
        total_sales,
        gst_collected: roundMoney(filled.reduce((s, d) => s + d.gst_collected, 0)),
        cash_variance: roundMoney(filled.reduce((s, d) => s + d.cash_variance, 0)),
        transaction_count: filled.reduce((s, d) => s + d.transaction_count, 0),
        shift_count: filled.reduce((s, d) => s + d.shift_count, 0),
        salary,
        labour_percentage:
            salary !== null && total_sales > 0
                ? roundMoney((salary / total_sales) * 100)
                : null,
    };
}
