/**
 * Resolving which pay rate applied on a given day.
 *
 * Shared deliberately. The timesheet engine and the payroll engine both need
 * this, and two copies of pay-rate logic drift — which shows up as an
 * underpayment nobody notices until someone checks a payslip by hand.
 */

export interface RateRow {
    weekday_rate: number;
    saturday_multiplier?: number | null;
    sunday_multiplier?: number | null;
    public_holiday_multiplier?: number | null;
    evening_rate?: number | null;
    evening_start_time?: number | null;
    evening_end_time?: number | null;
    effective_from?: string | null;
    effective_to?: string | null;
}

export interface ResolvedRate {
    rate: RateRow | undefined;
    /** True when no row covered the date and the earliest was used instead. */
    outsideEffectiveRange: boolean;
    /**
     * True when the employee has NO rate history at all.
     *
     * Distinct from `outsideEffectiveRange`, because the causes and the fixes
     * differ: one means "the rates on file do not reach this date", the other
     * means "nobody has ever set this person's pay". Both otherwise resolve to
     * zero, which is indistinguishable from a legitimately unpaid day.
     */
    missing: boolean;
}

/**
 * Pick the rate in force on `date` (YYYY-MM-DD).
 *
 * Was `EmployeeRateHistory?.[0]` at both call sites — whichever row the database
 * returned first, with no ordering clause to make that deterministic. For anyone
 * who has ever had a pay rise that is an arbitrary choice between their old and
 * current rate, and regenerating the same period could produce a different figure
 * each time.
 *
 * Ties break towards the later `effective_from`. When nothing covers the date —
 * a timesheet predating the employee's first recorded rate — the earliest row is
 * returned with `outsideEffectiveRange` set, so the caller can flag it rather
 * than paying zero.
 */
export function resolveRateForDate(rateHistory: unknown, date: string): ResolvedRate {
    const rows: RateRow[] = Array.isArray(rateHistory)
        ? rateHistory as RateRow[]
        : rateHistory ? [rateHistory as RateRow] : [];

    if (rows.length === 0) return { rate: undefined, outsideEffectiveRange: false, missing: true };

    const day = date.slice(0, 10);

    const byEffectiveFrom = [...rows].sort((a, b) =>
        String(a.effective_from ?? '').localeCompare(String(b.effective_from ?? ''))
    );

    const covering = byEffectiveFrom
        .filter(r => (!r.effective_from || r.effective_from.slice(0, 10) <= day) &&
                     (!r.effective_to || r.effective_to.slice(0, 10) >= day))
        .pop();

    if (covering) return { rate: covering, outsideEffectiveRange: false, missing: false };

    return { rate: byEffectiveFrom[0], outsideEffectiveRange: true, missing: false };
}
