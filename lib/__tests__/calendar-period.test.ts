import { describe, it, expect } from 'vitest';
import {
    getStartOfWeek, generateDateRange, shiftAnchor, isWeekend, toDateKey, getRangeLabel,
} from '@/lib/calendar-period';

/**
 * Shared by the attendance and timesheet calendars, so a defect here shows up as
 * two views disagreeing about which fortnight it is.
 *
 * The runner pins TZ=UTC. These functions work in CALENDAR terms — the tests
 * assert that a date label never shifts, which is the failure mode that has bitten
 * this codebase repeatedly.
 */

describe('calendar-period', () => {
    it('starts the week on Monday', () => {
        // 2026-08-06 is a Thursday.
        expect(toDateKey(getStartOfWeek(new Date(2026, 7, 6)))).toBe('2026-08-03');
    });

    it('treats Sunday as the END of the week, not the start', () => {
        // 2026-08-09 is a Sunday; its week began Monday the 3rd.
        expect(toDateKey(getStartOfWeek(new Date(2026, 7, 9)))).toBe('2026-08-03');
    });

    it('produces 7, 14 and a full month of dates', () => {
        const anchor = new Date(2026, 7, 6);
        expect(generateDateRange(anchor, 'week')).toHaveLength(7);
        expect(generateDateRange(anchor, 'fortnight')).toHaveLength(14);
        expect(generateDateRange(anchor, 'month')).toHaveLength(31);   // August
    });

    it('handles a short month', () => {
        expect(generateDateRange(new Date(2026, 1, 10), 'month')).toHaveLength(28);
    });

    it('never emits a date label that has shifted a day', () => {
        // The bug this guards: `toISOString()` on a local midnight renders the
        // previous day for anyone behind UTC.
        const dates = generateDateRange(new Date(2026, 7, 6), 'week');
        expect(dates[0]).toBe('2026-08-03');
        expect(dates[6]).toBe('2026-08-09');
    });

    it('steps a month back across a year boundary', () => {
        expect(toDateKey(shiftAnchor(new Date(2026, 0, 15), 'month', -1))).toBe('2025-12-15');
    });

    it('steps a fortnight forward across a month boundary', () => {
        expect(toDateKey(shiftAnchor(new Date(2026, 7, 25), 'fortnight', 1))).toBe('2026-09-08');
    });

    it('identifies weekends', () => {
        expect(isWeekend('2026-08-08')).toBe(true);    // Saturday
        expect(isWeekend('2026-08-09')).toBe(true);    // Sunday
        expect(isWeekend('2026-08-06')).toBe(false);   // Thursday
    });

    it('labels a range from its own dates', () => {
        expect(getRangeLabel(['2026-08-03', '2026-08-09'])).toMatch(/3 Aug.*9 Aug 2026/);
    });
});
