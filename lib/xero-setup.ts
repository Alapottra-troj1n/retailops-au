import { MAPPABLE_RATE_TYPES, type MappableRateType } from '@/lib/xero';

/**
 * Working out what a business actually has to create in Xero, from its own data.
 *
 * WHY THIS IS DERIVED AND NOT A FIXED LIST
 *   The multipliers live in `EmployeeRateHistory`, per employee, and every
 *   business sets its own. Telling every owner to create "Saturday 1.25" would
 *   be right for the businesses on 1.25 and quietly wrong for anyone else — and
 *   a mismatched multiplier does not error, it just pays the wrong amount. So
 *   the guide reads the rates the business really uses and names those numbers.
 *
 * WHY A MISMATCH MATTERS
 *   Xero computes a penalty line as `ordinary rate x multiplier`, where the
 *   ordinary rate is the one this app pushes into the pay template. If the Xero
 *   multiplier is 1.5 and ours is 1.25, this app's payroll screen and the Xero
 *   payslip disagree, and only one of them pays anyone.
 */

/** Presentation labels for our rate types. Keys are TimeSheet.rate_type values. */
export const RATE_TYPE_LABELS: Record<string, string> = {
    weekday: 'Weekday',
    saturday: 'Saturday',
    sunday: 'Sunday',
    'public Holiday': 'Public Holiday',
};

/** The multiplier column on EmployeeRateHistory backing each rate type. */
const MULTIPLIER_COLUMN: Record<string, string | null> = {
    // Weekday IS the ordinary rate — it has no multiplier, it is what the others
    // multiply. In Xero it is a "rate per unit" item carrying the pay template.
    weekday: null,
    saturday: 'saturday_multiplier',
    sunday: 'sunday_multiplier',
    'public Holiday': 'public_holiday_multiplier',
};

/** Xero's defaults, used only when a business has no rate history at all yet. */
const FALLBACK_MULTIPLIER: Record<string, number> = {
    saturday: 1.25,
    sunday: 1.5,
    'public Holiday': 2.5,
};

export interface RequiredRate {
    rate_type: MappableRateType;
    label: string;
    /** Null for weekday — it is the ordinary rate, not a multiple of one. */
    multiplier: number | null;
    /**
     * More than one distinct multiplier across employees.
     *
     * A Xero earnings rate is organisation-wide, so it can carry exactly one
     * multiplier. Two employees on different Saturday loadings cannot both be
     * expressed by one rate, and the mapping stores one rate per type. Flagged
     * rather than silently averaged or truncated.
     */
    conflicting_multipliers: number[];
    /** What to call it in Xero. Matching our label keeps the mapping obvious. */
    suggested_name: string;
    xero_rate_type: 'RATEPERUNIT' | 'MULTIPLE';
    /** Every rate here is ordinary hours at a penalty, so super applies. */
    earnings_category: 'Ordinary Time Earnings';
}

type RateRow = Record<string, unknown>;

/**
 * Which Xero earnings rates this business needs, given its rate history.
 *
 * Returns one entry per mappable rate type, in a stable order, so the UI can
 * render a checklist whether or not the business has any rates on file yet.
 */
export function requiredXeroRates(rateRows: RateRow[]): RequiredRate[] {
    return MAPPABLE_RATE_TYPES.map((rateType) => {
        const column = MULTIPLIER_COLUMN[rateType];
        const label = RATE_TYPE_LABELS[rateType] ?? rateType;

        if (!column) {
            return {
                rate_type: rateType,
                label,
                multiplier: null,
                conflicting_multipliers: [],
                suggested_name: 'Ordinary Hours',
                xero_rate_type: 'RATEPERUNIT' as const,
                earnings_category: 'Ordinary Time Earnings' as const,
            };
        }

        // `??` not `||`: a deliberately configured 0 is a real multiplier and
        // must not be replaced by the default.
        const values = rateRows
            .map((row) => row[column])
            .filter((v) => v !== null && v !== undefined)
            .map((v) => Number(v))
            .filter((v) => Number.isFinite(v));

        const distinct = [...new Set(values)].sort((a, b) => a - b);

        return {
            rate_type: rateType,
            label,
            multiplier: distinct.length > 0 ? distinct[0] : FALLBACK_MULTIPLIER[rateType] ?? null,
            conflicting_multipliers: distinct.length > 1 ? distinct : [],
            suggested_name: label,
            xero_rate_type: 'MULTIPLE' as const,
            earnings_category: 'Ordinary Time Earnings' as const,
        };
    });
}

export interface XeroRateSummary {
    earnings_rate_id: string;
    name?: string;
    rate_type?: string;
    multiplier?: number;
    earnings_type?: string;
}

/**
 * Find the Xero rate that already satisfies a requirement.
 *
 * Matched on the MULTIPLIER, not the name. Names are free text chosen by
 * whoever configured the tenant ("Sat", "Weekend Loading", "Saturday Penalty"),
 * so name matching would miss the common cases and — worse — could match
 * "Saturday" against a rate carrying the wrong multiplier, which is the one
 * error that pays people incorrectly without failing.
 *
 * Weekday matches on shape instead: an ordinary, rate-per-unit item, since the
 * dollar value comes from the pay template rather than from Xero.
 */
export function findMatchingXeroRate(
    required: RequiredRate,
    xeroRates: XeroRateSummary[]
): XeroRateSummary | null {
    if (required.xero_rate_type === 'RATEPERUNIT') {
        return (
            xeroRates.find(
                (r) =>
                    r.rate_type === 'RATEPERUNIT' &&
                    r.earnings_type === 'ORDINARYTIMEEARNINGS'
            ) ?? null
        );
    }

    if (required.multiplier === null) return null;

    return (
        xeroRates.find(
            (r) =>
                r.rate_type === 'MULTIPLE' &&
                r.earnings_type === 'ORDINARYTIMEEARNINGS' &&
                Number(r.multiplier) === Number(required.multiplier)
        ) ?? null
    );
}
