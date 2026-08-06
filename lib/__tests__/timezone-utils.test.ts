import { describe, it, expect } from 'vitest';
import {
    resolveTimezone,
    createBusinessTimestamp,
    getDateInTimezone,
    getTimeInTimezone,
    getDayOfWeekInTimezone,
    FALLBACK_TIMEZONE,
} from '@/lib/timezone-utils';

/**
 * The process timezone is pinned to UTC by vitest.config.ts. That is deliberate:
 * these helpers exist so business logic never depends on server-local time, and a
 * UTC runner surfaces any place that assumption leaks.
 *
 * August = AEST (UTC+10, no DST). December = AEDT (UTC+11).
 */

const SYD = 'Australia/Sydney';

describe('resolveTimezone', () => {
    it('passes through a valid IANA zone', () => {
        expect(resolveTimezone(SYD)).toBe(SYD);
    });

    it('falls back when null or empty', () => {
        expect(resolveTimezone(null)).toBe(FALLBACK_TIMEZONE);
        expect(resolveTimezone(undefined)).toBe(FALLBACK_TIMEZONE);
        expect(resolveTimezone('')).toBe(FALLBACK_TIMEZONE);
    });

    it('falls back on an unknown zone rather than throwing', () => {
        expect(resolveTimezone('Mars/Olympus_Mons')).toBe(FALLBACK_TIMEZONE);
    });
});

describe('createBusinessTimestamp', () => {
    it('converts a Sydney winter morning (AEST, UTC+10) to UTC', () => {
        expect(createBusinessTimestamp('2026-08-06', '07:00', SYD)).toBe('2026-08-05T21:00:00.000Z');
    });

    it('converts a Sydney summer morning (AEDT, UTC+11) to UTC', () => {
        expect(createBusinessTimestamp('2026-12-25', '09:00', SYD)).toBe('2026-12-24T22:00:00.000Z');
    });

    it('handles a half-hour offset (Adelaide, UTC+9:30)', () => {
        expect(createBusinessTimestamp('2026-08-06', '07:00', 'Australia/Adelaide')).toBe(
            '2026-08-05T21:30:00.000Z'
        );
    });

    it('handles a zone with no DST (Perth, UTC+8)', () => {
        expect(createBusinessTimestamp('2026-08-06', '07:00', 'Australia/Perth')).toBe(
            '2026-08-05T23:00:00.000Z'
        );
    });

    it('BUG(6.3): is off by one hour across a DST boundary', () => {
        // Sydney DST ends 03:00 AEDT on Sun 5 Apr 2026. A 01:00 local time that day
        // is still AEDT (UTC+11), so the correct answer is 2026-04-04T14:00:00.000Z.
        //
        // createBusinessTimestamp derives the offset by formatting the *UTC-interpreted*
        // instant (2026-04-05T01:00Z), which in Sydney lands at 11:00 — after the
        // transition — so it reads AEST (+10) and produces a result one hour late.
        //
        // Expected once 6.3 lands: '2026-04-04T14:00:00.000Z'
        expect(createBusinessTimestamp('2026-04-05', '01:00', SYD)).toBe('2026-04-04T15:00:00.000Z');
    });
});

describe('getDateInTimezone', () => {
    it('returns the LOCAL date, which differs from the UTC date for morning shifts', () => {
        // This is the exact case the timesheet engine gets wrong by using
        // `timestamp.split('T')[0]` (see plan 4.2): a 7am Sydney clock-in is
        // stored under the PREVIOUS UTC date.
        const clockIn = '2026-08-05T21:00:00Z';
        expect(clockIn.split('T')[0]).toBe('2026-08-05'); // naive UTC read
        expect(getDateInTimezone(clockIn, SYD)).toBe('2026-08-06'); // correct local date
    });

    it('returns the same date when local and UTC agree', () => {
        expect(getDateInTimezone('2026-08-06T03:00:00Z', SYD)).toBe('2026-08-06');
    });

    it('zero-pads month and day', () => {
        expect(getDateInTimezone('2026-01-04T03:00:00Z', SYD)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });
});

describe('getTimeInTimezone', () => {
    it('returns local wall-clock time, not UTC', () => {
        expect(getTimeInTimezone('2026-08-05T21:00:00Z', SYD)).toBe('07:00');
    });

    it('uses 24-hour format past noon', () => {
        expect(getTimeInTimezone('2026-08-06T09:30:00Z', SYD)).toBe('19:30');
    });
});

describe('getDayOfWeekInTimezone', () => {
    it('returns the LOCAL weekday when it differs from the UTC weekday', () => {
        // 2026-08-05T21:00Z is a Wednesday in UTC but Thursday in Sydney.
        const d = new Date('2026-08-05T21:00:00Z');
        expect(d.getUTCDay()).toBe(3); // Wed
        expect(getDayOfWeekInTimezone(d, SYD)).toBe(4); // Thu
    });

    it('identifies Sunday correctly (drives sunday penalty rates)', () => {
        expect(getDayOfWeekInTimezone(new Date('2026-08-08T22:00:00Z'), SYD)).toBe(0);
    });

    it('identifies Saturday correctly (drives saturday penalty rates)', () => {
        expect(getDayOfWeekInTimezone(new Date('2026-08-07T22:00:00Z'), SYD)).toBe(6);
    });
});

describe('round trip', () => {
    it.each([
        ['2026-08-06', '07:00', SYD],
        ['2026-12-25', '09:00', SYD],
        ['2026-08-06', '07:00', 'Australia/Perth'],
        ['2026-08-06', '07:00', 'Australia/Adelaide'],
        ['2026-08-06', '23:30', 'Australia/Brisbane'],
    ])('%s %s in %s survives a local -> UTC -> local round trip', (date, time, tz) => {
        const utc = createBusinessTimestamp(date, time, tz);
        expect(getDateInTimezone(utc, tz)).toBe(date);
        expect(getTimeInTimezone(utc, tz)).toBe(time);
    });
});
