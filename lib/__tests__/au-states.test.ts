import { describe, it, expect } from 'vitest';
import { AU_STATES, normaliseAuState } from '../utils/au-states';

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
