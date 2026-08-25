import { describe, it, expect } from 'vitest';
import {
    generateJoinCode,
    normaliseJoinCode,
    joinCodeExpiry,
    isJoinCodeExpired,
    isMissingJoinCodeColumn,
    DEFAULT_JOIN_CODE_DAYS,
} from '../utils/join-code';

/**
 * The join code is the only thing in front of a public endpoint that mints a
 * working staff account. It used to be one deployment-wide environment
 * variable with no expiry — and before that, a Math.random() value that was
 * displayed to the owner and stored nowhere, while the join route accepted any
 * non-empty string.
 */

describe('generateJoinCode', () => {
    it('produces a code of the documented length', () => {
        expect(generateJoinCode()).toHaveLength(10);
    });

    it('avoids characters that are misread when typed off a screen', () => {
        // No O/0, I/1/L, or U.
        const codes = Array.from({ length: 200 }, generateJoinCode).join('');

        expect(codes).toMatch(/^[ABCDEFGHJKMNPQRSTVWXYZ23456789]+$/);
    });

    it('does not repeat itself', () => {
        // Not a randomness test — a guard against the constant-value mistake
        // (and against Math.random being swapped back in).
        const codes = new Set(Array.from({ length: 500 }, generateJoinCode));

        expect(codes.size).toBe(500);
    });
});

describe('normaliseJoinCode', () => {
    it('uppercases and strips the spacing people add when reading it aloud', () => {
        expect(normaliseJoinCode('  abcd-efgh  ')).toBe('ABCDEFGH');
        expect(normaliseJoinCode('abcd efgh')).toBe('ABCDEFGH');
    });

    it('rejects blank and non-string input rather than returning something falsy-ish', () => {
        expect(normaliseJoinCode('')).toBeNull();
        expect(normaliseJoinCode('   ')).toBeNull();
        expect(normaliseJoinCode(null)).toBeNull();
        expect(normaliseJoinCode(42)).toBeNull();
    });

    it('leaves a wildcard intact so it cannot be mistaken for a valid code', () => {
        // The route compares with eq() against the stored value, so '%' matches
        // nothing. This pins that it is not silently stripped into something
        // that could match.
        expect(normaliseJoinCode('%')).toBe('%');
    });
});

describe('isJoinCodeExpired', () => {
    const now = new Date('2026-08-25T00:00:00Z');

    it('accepts a code that has not reached its expiry', () => {
        expect(isJoinCodeExpired('2026-08-26T00:00:00Z', now)).toBe(false);
    });

    it('refuses one that has', () => {
        expect(isJoinCodeExpired('2026-08-24T23:59:59Z', now)).toBe(true);
    });

    it('refuses one expiring exactly now', () => {
        expect(isJoinCodeExpired('2026-08-25T00:00:00Z', now)).toBe(true);
    });

    it('treats a null expiry as never expiring', () => {
        expect(isJoinCodeExpired(null, now)).toBe(false);
        expect(isJoinCodeExpired(undefined, now)).toBe(false);
    });

    it('FAILS CLOSED on an expiry nobody can parse', () => {
        // A credential whose lifetime is unreadable must not be honoured.
        expect(isJoinCodeExpired('whenever', now)).toBe(true);
    });
});

describe('joinCodeExpiry', () => {
    it('defaults to the documented window', () => {
        const from = new Date('2026-08-25T00:00:00Z');

        const expiry = joinCodeExpiry(DEFAULT_JOIN_CODE_DAYS, from);

        expect(isJoinCodeExpired(expiry, new Date('2026-09-23T00:00:00Z'))).toBe(false);
        expect(isJoinCodeExpired(expiry, new Date('2026-09-25T00:00:00Z'))).toBe(true);
    });
});

describe('isMissingJoinCodeColumn', () => {
    it('recognises the undefined-column error, so the routes can fall back', () => {
        expect(isMissingJoinCodeColumn({ code: '42703', message: 'column does not exist' })).toBe(true);
        expect(isMissingJoinCodeColumn({ message: 'column Business.join_code does not exist' })).toBe(true);
    });

    it('does not swallow unrelated failures', () => {
        expect(isMissingJoinCodeColumn({ code: '23505', message: 'duplicate key' })).toBe(false);
        expect(isMissingJoinCodeColumn(null)).toBe(false);
    });
});
