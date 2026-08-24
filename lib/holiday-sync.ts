import { createAdminClient } from '@/lib/supabase/admin';

/**
 * Syncing Australian public holidays into `PublicHoliday`.
 *
 * WHY THIS MATTERS MORE THAN IT LOOKS
 *   `rateTypeFor` decides a day is 'public Holiday' purely from whether its date
 *   is in this table, and `priceIntervals` then applies
 *   `public_holiday_multiplier` (2.5 by default). A missing row is not a missing
 *   label — it is the day being paid at the ordinary rate, a 60% underpayment
 *   applied silently to everyone who worked it.
 *
 * WHAT WAS BROKEN
 *   The upsert declared `onConflict: 'date,state,business_id'` while the only
 *   unique index was `(date, state)`. Postgres requires the ON CONFLICT column
 *   list to match a unique index, so every call raised 42P10 and inserted
 *   nothing. Both callers then tested `if (!error)` and carried on, so the
 *   failure never surfaced: registration reported success, the cron reported
 *   success, and the table stayed empty for seven businesses over five months.
 *   Migration 015 fixes the index; this file stops swallowing the error.
 *
 * WHY ONE FUNCTION FOR ONE BUSINESS AND FOR ALL OF THEM
 *   app/api/cron/sync-holidays/route.ts held a second, near-identical copy of
 *   this logic. Two copies of a pay-affecting rule drift. The cron now calls
 *   `syncHolidaysForBusinesses`, which fetches each year ONCE and applies it to
 *   every business — rather than the naive loop of calling the single-business
 *   version per business, which would hit a free community API 7 businesses ×
 *   2 years = 14 times per run to fetch the same two documents.
 */

/** What `date.nager.at` returns per holiday. `counties` is null for national days. */
interface NagerHoliday {
    date: string;
    localName: string;
    name: string;
    counties: string[] | null;
}

export interface HolidaySyncResult {
    /** Rows written (inserted or refreshed). */
    synced: number;
    /**
     * Anything that went wrong, as readable sentences.
     *
     * Returned rather than thrown: one business failing, or one year's fetch
     * being down, should not discard the holidays that DID sync. The caller
     * decides whether a partial result is acceptable — but it can no longer be
     * mistaken for a clean run, which is exactly what went wrong before.
     */
    problems: string[];
}

/** The years worth syncing: this one, and the next, so the roll-over is covered. */
function targetYears(): number[] {
    const thisYear = new Date().getFullYear();
    return [thisYear, thisYear + 1];
}

/** Fetch one year of AU holidays. Returns null when the source is unavailable. */
async function fetchAuHolidays(year: number): Promise<NagerHoliday[] | null> {
    const response = await fetch(`https://date.nager.at/api/v3/PublicHolidays/${year}/AU`);
    if (!response.ok) return null;
    return (await response.json()) as NagerHoliday[];
}

/**
 * Sync holidays for a set of businesses.
 *
 * A holiday belongs to a business when it is national (`counties` is null) or
 * when its counties include that business's state as `AU-<STATE>` — so a NSW
 * business gets the national days plus the NSW-only ones, and skips Melbourne
 * Cup.
 */
export async function syncHolidaysForBusinesses(
    businesses: Array<{ business_id: string; state: string | null }>
): Promise<HolidaySyncResult> {
    const supabase = createAdminClient();
    const problems: string[] = [];
    let synced = 0;

    const usable = businesses.filter((b) => {
        if (!b.state) {
            // `state` drives which regional holidays apply. Guessing would put
            // the wrong 2.5x days on the roster.
            problems.push(`Business ${b.business_id} has no state set — skipped.`);
            return false;
        }
        return true;
    });

    if (usable.length === 0) return { synced, problems };

    for (const year of targetYears()) {
        let holidays: NagerHoliday[] | null;
        try {
            holidays = await fetchAuHolidays(year);
        } catch (err) {
            problems.push(`Could not reach the holiday source for ${year}: ${(err as Error).message}`);
            continue;
        }

        if (!holidays) {
            problems.push(`The holiday source returned an error for ${year}.`);
            continue;
        }

        // One upsert per year covering every business, rather than one per
        // business — same result, a fraction of the round trips.
        const rows = usable.flatMap((business) => {
            const state = String(business.state).toUpperCase();
            const stateCode = `AU-${state}`;

            return holidays!
                .filter((h) => !h.counties || h.counties.includes(stateCode))
                .map((h) => ({
                    business_id: business.business_id,
                    name: h.localName || h.name,
                    date: h.date,
                    state,
                    is_national: !h.counties,
                    year,
                    source: 'nager.at',
                }));
        });

        if (rows.length === 0) {
            problems.push(`The holiday source returned no ${year} holidays for any configured state.`);
            continue;
        }

        const { error } = await supabase
            .from('PublicHoliday')
            .upsert(rows, { onConflict: 'business_id,date,state' });

        if (error) {
            // Reported, never swallowed. This is the exact line that hid the
            // 42P10 failure for five months.
            problems.push(`Saving ${year} holidays failed: ${error.message}`);
            continue;
        }

        synced += rows.length;
    }

    return { synced, problems };
}

/**
 * Sync holidays for one business. Used at registration.
 *
 * Kept as a named function because that is what the registration flow means to
 * do; it is a thin wrapper so there is only one implementation to get wrong.
 */
export async function syncBusinessHolidays(
    businessId: string,
    state: string
): Promise<HolidaySyncResult> {
    return syncHolidaysForBusinesses([{ business_id: businessId, state }]);
}
