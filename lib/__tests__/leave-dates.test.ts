import { describe, it, expect } from 'vitest';
import { dateKey, toLocalDate, formatLeaveDay, formatLeaveRange, weekdayHours, calendarDays, maxLeaveHours } from '@/lib/leave-dates';

/**
 * Leave dates are calendar labels. `new Date("2026-09-11")` is UTC midnight,
 * which a browser behind UTC renders as 10 September — the leave pages showed
 * "10/09/2026 – 11/09/2026 · 16h" for a Friday–Saturday request. Everything
 * here is built from the parts, so what is stored is what is shown.
 */

describe('toLocalDate — parts, not the UTC parse', () => {
    it('lands on the local calendar day, never the day before', () => {
        const d = toLocalDate('2026-09-11')!;
        expect([d.getFullYear(), d.getMonth() + 1, d.getDate()]).toEqual([2026, 9, 11]);
        expect(d.getDay()).toBe(5); // Friday
    });

    it('accepts a timestamp-shaped value and rejects junk', () => {
        expect(toLocalDate('2026-09-11T00:00:00')!.getDate()).toBe(11);
        expect(toLocalDate('')).toBeNull();
        expect(toLocalDate('not a date')).toBeNull();
        expect(dateKey('2026-09-11T00:00:00')).toBe('2026-09-11');
    });
});

describe('wording', () => {
    it('formats a range and a single day', () => {
        expect(formatLeaveRange('2026-09-11', '2026-09-12')).toMatch(/^11 Sep\w* – 12 Sep\w* 2026$/);
        expect(formatLeaveRange('2026-09-11', '2026-09-11')).toMatch(/^11 Sep\w* 2026$/);
        expect(formatLeaveDay('2026-09-11', { weekday: true, year: true })).toMatch(/^Fri,? 11 Sep\w* 2026$/);
    });
});

describe('weekdayHours — the form estimate', () => {
    it('counts Friday and skips Saturday: an 11–12 Sep 2026 request is 8h, not 16h', () => {
        expect(weekdayHours('2026-09-11', '2026-09-12')).toBe(8);
    });

    it('counts a full working week and honours a custom day length', () => {
        expect(weekdayHours('2026-09-07', '2026-09-13')).toBe(40);       // Mon–Sun
        expect(weekdayHours('2026-09-07', '2026-09-13', 7.6)).toBe(38);
    });

    it('is zero for an empty or reversed range', () => {
        expect(weekdayHours('', '2026-09-12')).toBe(0);
        expect(weekdayHours('2026-09-12', '2026-09-11')).toBe(0);
    });
});

describe('calendarDays / maxLeaveHours — the ceiling on a request', () => {
    it('counts inclusive calendar days and caps at 24h each', () => {
        expect(calendarDays('2026-09-11', '2026-09-11')).toBe(1);
        expect(calendarDays('2026-09-11', '2026-09-12')).toBe(2);
        expect(calendarDays('2026-09-28', '2026-10-05')).toBe(8);   // across a month end
        expect(maxLeaveHours('2026-09-11', '2026-09-12')).toBe(48);
    });

    it('spans the Sydney DST change without losing a day', () => {
        // AEDT begins 4 Oct 2026, so that Sunday is 23 hours long in a Sydney
        // browser. This process runs in UTC (vitest.config.ts), so the case
        // only pins the arithmetic here; the Math.round in calendarDays is
        // what keeps a Sydney browser from truncating 2.96 days to 2.
        expect(calendarDays('2026-10-03', '2026-10-05')).toBe(3);
    });

    it('is zero for an empty or reversed range', () => {
        expect(calendarDays('', '2026-09-12')).toBe(0);
        expect(calendarDays('2026-09-12', '2026-09-11')).toBe(0);
        expect(maxLeaveHours('2026-09-12', '2026-09-11')).toBe(0);
    });
});
