import { describe, it, expect } from 'vitest';
import { AU_STATES, AU_STATE_TIMEZONES, normaliseAuState, timezoneForAuState } from '../utils/au-states';
import { resolveTimezone } from '../timezone-utils';

/**
 * `state` is not a label: syncBusinessHolidays turns it into the `AU-<STATE>`
 * county filter. A value that is not one of these eight matches no county, so
 * the business quietly gets national holidays only and every state holiday is
 * paid at the ordinary rate instead of 2.5x.
 */
describe('normaliseAuState', () => {
    it('accepts every state and territory', () => {
        for (const state of AU_STATES) {
            expect(normaliseAuState(state)).toBe(state);
        }
    });

    it('canonicalises case and surrounding whitespace', () => {
        expect(normaliseAuState('nsw')).toBe('NSW');
        expect(normaliseAuState(' vic ')).toBe('VIC');
        expect(normaliseAuState('Qld')).toBe('QLD');
    });

    it('rejects a city, a full state name, and an empty value', () => {
        // These are the plausible wrong answers, not arbitrary junk.
        expect(normaliseAuState('Sydney')).toBeNull();
        expect(normaliseAuState('New South Wales')).toBeNull();
        expect(normaliseAuState('')).toBeNull();
        expect(normaliseAuState('   ')).toBeNull();
    });

    it('rejects non-strings rather than coercing them', () => {
        expect(normaliseAuState(null)).toBeNull();
        expect(normaliseAuState(undefined)).toBeNull();
        expect(normaliseAuState(42)).toBeNull();
    });
});

/**
 * Registration left Business.timezone NULL and nothing set it afterwards, so
 * every business ran on the Australia/Sydney fallback — a Perth business 2–3
 * hours out on every shift and clock-in.
 */
describe('AU_STATE_TIMEZONES', () => {
    /** The UTC offset of `tz` at `iso`, e.g. "GMT+10:30". */
    const offsetAt = (tz: string, iso: string) =>
        new Intl.DateTimeFormat('en-AU', { timeZone: tz, timeZoneName: 'longOffset' })
            .formatToParts(new Date(iso))
            .find(p => p.type === 'timeZoneName')!.value;

    it('has a zone the runtime recognises for every state and territory', () => {
        for (const state of AU_STATES) {
            const tz = AU_STATE_TIMEZONES[state];
            // resolveTimezone falls back to Sydney for anything it cannot use,
            // which would quietly reintroduce the bug.
            expect(resolveTimezone(tz)).toBe(tz);
        }
    });

    it('puts the states that are NOT on Sydney time on their own clock', () => {
        expect(AU_STATE_TIMEZONES.WA).toBe('Australia/Perth');
        expect(AU_STATE_TIMEZONES.SA).toBe('Australia/Adelaide');
        expect(AU_STATE_TIMEZONES.NT).toBe('Australia/Darwin');
        expect(AU_STATE_TIMEZONES.QLD).toBe('Australia/Brisbane');

        // Mid-January, Sydney on daylight saving: none of these may agree with it.
        const summer = '2027-01-15T00:00:00Z';
        for (const state of ['WA', 'SA', 'NT', 'QLD'] as const) {
            expect(offsetAt(AU_STATE_TIMEZONES[state], summer)).not.toBe(offsetAt('Australia/Sydney', summer));
        }
    });

    it('VIC, TAS and ACT keep Sydney\'s offset on every date — migration 069 backfills them on that basis', () => {
        // Every week of two years, so both daylight-saving changeovers are crossed.
        for (let week = 0; week < 104; week++) {
            const iso = new Date(Date.UTC(2026, 0, 1) + week * 7 * 86_400_000).toISOString();
            const sydney = offsetAt('Australia/Sydney', iso);
            for (const state of ['VIC', 'TAS', 'ACT', 'NSW'] as const) {
                expect(offsetAt(AU_STATE_TIMEZONES[state], iso)).toBe(sydney);
            }
        }
    });

    it('timezoneForAuState takes the same loose input as normaliseAuState', () => {
        expect(timezoneForAuState(' wa ')).toBe('Australia/Perth');
        expect(timezoneForAuState('Perth')).toBeNull();
        expect(timezoneForAuState(null)).toBeNull();
    });
});
