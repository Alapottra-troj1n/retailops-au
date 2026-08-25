import { describe, it, expect } from 'vitest';
import {
    validatePassword,
    isValidPassword,
    PASSWORD_MIN_LENGTH,
    PASSWORD_RULE_TEXT,
    PASSWORD_TOO_SHORT,
} from '../utils/password';

/**
 * The rule used to be `password.length < 6` written out fifteen times across
 * twelve files, with the message hand-typed at each site and already drifting.
 * These tests pin the behaviour of the single implementation that replaced it.
 *
 * Lengths are expressed relative to PASSWORD_MIN_LENGTH rather than hard-coded,
 * so raising the minimum again does not silently invalidate the fixtures.
 */

const atMinimum = 'x'.repeat(PASSWORD_MIN_LENGTH);
const oneShort = 'x'.repeat(PASSWORD_MIN_LENGTH - 1);

describe('validatePassword', () => {
    it('accepts a password exactly at the minimum', () => {
        expect(validatePassword(atMinimum)).toEqual({ valid: true });
    });

    it('accepts a longer password', () => {
        expect(validatePassword(atMinimum + 'more').valid).toBe(true);
    });

    it('rejects one character short of the minimum', () => {
        const result = validatePassword(oneShort);

        expect(result.valid).toBe(false);
        expect(!result.valid && result.reason).toBe(PASSWORD_TOO_SHORT);
    });

    it('distinguishes "not supplied" from "too short"', () => {
        // The optional-password callers (onboarding, employee create without a
        // login) rely on this: "" must not read as a short password.
        const missing = validatePassword('');
        const short = validatePassword(oneShort);

        expect(!missing.valid && missing.reason).toBe('Password is required');
        expect(!short.valid && short.reason).toBe(PASSWORD_TOO_SHORT);
    });

    it('rejects non-strings rather than coercing them', () => {
        expect(validatePassword(null).valid).toBe(false);
        expect(validatePassword(undefined).valid).toBe(false);
        expect(validatePassword(12345678).valid).toBe(false);
    });

    it('counts leading and trailing spaces rather than trimming them', () => {
        // Trimming would accept something shorter than what the user typed, and
        // the password stored by Supabase is the untrimmed string either way.
        const padded = ' '.repeat(PASSWORD_MIN_LENGTH);

        expect(validatePassword(padded).valid).toBe(true);
    });
});

describe('the shared wording', () => {
    it('is at least 8, which is the documented floor', () => {
        // Supabase: "Anything less than 8 characters is not recommended."
        expect(PASSWORD_MIN_LENGTH).toBeGreaterThanOrEqual(8);
    });

    it('states the actual number, so UI hint and server rejection agree', () => {
        expect(PASSWORD_RULE_TEXT).toContain(String(PASSWORD_MIN_LENGTH));
        expect(PASSWORD_TOO_SHORT).toContain(PASSWORD_RULE_TEXT);
    });
});

describe('isValidPassword', () => {
    it('mirrors validatePassword, for UI enable/disable state', () => {
        expect(isValidPassword(atMinimum)).toBe(true);
        expect(isValidPassword(oneShort)).toBe(false);
        expect(isValidPassword(undefined)).toBe(false);
    });
});
