/**
 * Australian state and territory codes.
 *
 * `state` is not cosmetic on a Business record: `syncBusinessHolidays` turns it
 * into the `AU-<STATE>` county code it filters the public holiday feed by. An
 * unrecognised value matches no county, so the business silently receives only
 * the NATIONAL holidays and every state-specific one is paid at the ordinary
 * rate instead of 2.5x — with nothing in the app to point that out.
 *
 * Registration accepted any string, so this list is the guard that stops a bad
 * value being stored in the first place.
 */
export const AU_STATES = ['ACT', 'NSW', 'NT', 'QLD', 'SA', 'TAS', 'VIC', 'WA'] as const;

export type AuState = (typeof AU_STATES)[number];

/**
 * Return the canonical uppercase code for `raw`, or null if it is not an
 * Australian state or territory. Accepts surrounding whitespace and any case,
 * because "nsw" and " NSW " are the same answer.
 */
export function normaliseAuState(raw: unknown): AuState | null {
    if (typeof raw !== 'string') return null;

    const value = raw.trim().toUpperCase();
    return (AU_STATES as readonly string[]).includes(value) ? (value as AuState) : null;
}
