import { describe, it, expect } from 'vitest';
import {
    getStartOfWeek, generateDateRange, shiftAnchor, isWeekend, toDateKey, getRangeLabel,
    toWeekStartDay, datesBetween, payPeriodRange, MAX_CUSTOM_RANGE_DAYS,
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

describe('calendar-period — pay-week start, custom ranges, pay periods', () => {
    it('starts the week on the configured day', () => {
        // 2026-08-06 is a Thursday.
        const thu = new Date(2026, 7, 6);
        expect(toDateKey(getStartOfWeek(thu, 0))).toBe('2026-08-02');   // Sunday
        expect(toDateKey(getStartOfWeek(thu, 3))).toBe('2026-08-05');   // Wednesday
        expect(toDateKey(getStartOfWeek(thu, 4))).toBe('2026-08-06');   // Thursday itself
        expect(toDateKey(getStartOfWeek(thu, 5))).toBe('2026-07-31');   // last Friday
    });

    it('keeps Monday as the default so every other calendar is unchanged', () => {
        expect(toDateKey(getStartOfWeek(new Date(2026, 7, 6)))).toBe('2026-08-03');
        expect(generateDateRange(new Date(2026, 7, 6), 'week')[0]).toBe('2026-08-03');
    });

    it('builds a fortnight from the configured start', () => {
        const dates = generateDateRange(new Date(2026, 7, 6), 'fortnight', 0);
        expect(dates).toHaveLength(14);
        expect(dates[0]).toBe('2026-08-02');
        expect(dates[13]).toBe('2026-08-15');
    });

    it('coerces a stored start day and falls back to Monday for junk', () => {
        expect(toWeekStartDay(0)).toBe(0);
        expect(toWeekStartDay(6)).toBe(6);
        expect(toWeekStartDay(7)).toBe(1);
        expect(toWeekStartDay(null)).toBe(1);
        expect(toWeekStartDay(undefined)).toBe(1);
        expect(toWeekStartDay(2.5)).toBe(1);
    });

    it('lists every date between two keys, inclusive', () => {
        expect(datesBetween('2026-08-30', '2026-09-02')).toEqual([
            '2026-08-30', '2026-08-31', '2026-09-01', '2026-09-02',
        ]);
        expect(datesBetween('2026-08-06', '2026-08-06')).toEqual(['2026-08-06']);
    });

    it('yields nothing for an inverted or incomplete range', () => {
        expect(datesBetween('2026-08-07', '2026-08-06')).toEqual([]);
        expect(datesBetween('', '2026-08-06')).toEqual([]);
        expect(datesBetween('2026-08-06', '')).toEqual([]);
    });

    it('caps a runaway range at a year', () => {
        expect(datesBetween('2020-01-01', '2030-01-01')).toHaveLength(MAX_CUSTOM_RANGE_DAYS);
    });

    it('resolves the current and previous pay period', () => {
        const thu = new Date(2026, 7, 6);
        expect(payPeriodRange('week', thu)).toEqual({ from: '2026-08-03', to: '2026-08-09' });
        expect(payPeriodRange('week', thu, 1, -1)).toEqual({ from: '2026-07-27', to: '2026-08-02' });
        expect(payPeriodRange('fortnight', thu, 1, -1)).toEqual({ from: '2026-07-20', to: '2026-08-02' });
        expect(payPeriodRange('month', thu, 1, -1)).toEqual({ from: '2026-07-01', to: '2026-07-31' });
        expect(payPeriodRange('week', thu, 0)).toEqual({ from: '2026-08-02', to: '2026-08-08' });
    });
});
