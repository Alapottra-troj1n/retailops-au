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

/**
 * The IANA timezone each state and territory keeps.
 *
 * Registration stored `state` and left `Business.timezone` NULL, and nothing in
 * the app ever set it afterwards — so every business resolved to the fallback,
 * Australia/Sydney (lib/timezone-utils.ts). A Perth business had every shift,
 * clock-in, timesheet and reminder read 2–3 hours off; Brisbane, Adelaide and
 * Darwin were out by up to an hour and a half, depending on daylight saving.
 *
 * One zone per state is right for all but a few border towns (Broken Hill keeps
 * Adelaide time, Eucla its own); those are the exception, not the default.
 * ACT keeps Sydney time — Australia/Canberra is only an alias of it.
 */
export const AU_STATE_TIMEZONES: Record<AuState, string> = {
    ACT: 'Australia/Sydney',
    NSW: 'Australia/Sydney',
    NT: 'Australia/Darwin',
    QLD: 'Australia/Brisbane',
    SA: 'Australia/Adelaide',
    TAS: 'Australia/Hobart',
    VIC: 'Australia/Melbourne',
    WA: 'Australia/Perth',
};

/** The timezone for `raw`'s state, or null if it is not an Australian state. */
export function timezoneForAuState(raw: unknown): string | null {
    const state = normaliseAuState(raw);
    return state ? AU_STATE_TIMEZONES[state] : null;
}
