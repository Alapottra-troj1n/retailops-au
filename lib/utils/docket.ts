/**
 * Field validators for POS shift dockets.
 *
 * Hand-rolled rather than schema-based because this repo has no zod — see
 * lib/utils/employee-id.ts and lib/utils/join-code.ts for the same shape.
 *
 * These check that a value is WELL-FORMED, nothing more. Whether the figures
 * are internally consistent is a separate question answered by
 * `reconcileShift()` in lib/sales-engine.ts, and a shift that fails
 * reconciliation must still save — it is evidence of a real problem.
 */

/** `YYYY-MM-DD`, and a real calendar date (rejects 2026-02-30). */
export function isDateKey(value: unknown): value is string {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;

    const [y, m, d] = value.split('-').map(Number);
    if (m < 1 || m > 12 || d < 1) return false;

    // Day count for the month, leap years included.
    const daysInMonth = new Date(y, m, 0).getDate();
    return d <= daysInMonth;
}

/**
 * A money figure the docket could plausibly print.
 *
 * Negative is allowed: rounding lines are routinely negative, and a variance
 * that comes out negative is a finding worth recording rather than an input to
 * reject. The bound is the `numeric(10,2)` column limit.
 */
export function isMoney(value: unknown): value is number {
    if (value === null || value === undefined || value === '') return false;
    const n = Number(value);
    return Number.isFinite(n) && Math.abs(n) < 100_000_000;
}

/** A non-negative whole count, e.g. `CASH Sales 3`. */
export function isCount(value: unknown): value is number {
    if (value === null || value === undefined || value === '') return false;
    const n = Number(value);
    return Number.isInteger(n) && n >= 0 && n < 1_000_000;
}

/** Optional money: absent is fine, present must be well-formed. */
export function isOptionalMoney(value: unknown): boolean {
    return value === null || value === undefined || value === '' || isMoney(value);
}

/**
 * Register identifier as printed, e.g. `Lane #02` or `02`.
 *
 * Kept as free text rather than an integer because it is a label the store
 * recognises, and normalising `Lane #02` to `2` would make the saved record
 * stop matching the paper it came from.
 */
export function isRegisterNumber(value: unknown): value is string {
    return typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 40;
}

/**
 * Collapses inner whitespace and trims, so `"Clerk  2 "` and `"Clerk 2"` are
 * the same operator.
 *
 * Case is preserved for display; the uniqueness index in migration 024 is on
 * `lower(operator_label)`, so casing cannot split one clerk into two columns.
 */
export function normaliseOperatorLabel(value: unknown): string {
    if (typeof value !== 'string') return '';
    return value.trim().replace(/\s+/g, ' ');
}

export function isOperatorLabel(value: unknown): boolean {
    const label = normaliseOperatorLabel(value);
    return label.length > 0 && label.length <= 80;
}

/**
 * Validates the money and count fields of a shift payload.
 *
 * Returns a human-readable message naming every bad field at once, or null.
 * Matches the `validateRequiredFields` contract in lib/api-helpers.ts so route
 * handlers treat both the same way.
 */
export function validateShiftFigures(body: Record<string, unknown>): string | null {
    const bad: string[] = [];

    // Every figure is OPTIONAL here. A shift may be recorded at two levels of
    // detail — cash and card only, or the full docket — and which fields must
    // be present is a question about the shift, not about a number's format.
    // The route decides that (it requires a clerk and at least one tender);
    // this function only answers "is what was supplied well-formed".
    for (const field of MONEY_FIELDS) {
        if (!isOptionalMoney(body[field])) bad.push(field);
    }

    for (const field of COUNT_FIELDS) {
        if (body[field] !== undefined && body[field] !== null && body[field] !== ''
            && !isCount(body[field])) {
            bad.push(field);
        }
    }

    return bad.length ? `Invalid numeric values: ${bad.join(', ')}` : null;
}

export const MONEY_FIELDS = [
    'gross_sales',
    'rounding',
    'nett_sales',
    'cash_sales',
    'eftpos_sales',
    'opening_float',
    'safe_drop_total',
    'cash_in_drawer',
    'eftpos_in_drawer',
    'gst_ex_sales',
    'gst_inc_sales',
    'gst_collected',
    'error_correct_total',
    'cancel_total',
] as const;

export const COUNT_FIELDS = [
    'cash_count',
    'eftpos_count',
    'safe_drop_count',
    'error_correct_count',
    'cancel_count',
    'no_sale_count',
] as const;
