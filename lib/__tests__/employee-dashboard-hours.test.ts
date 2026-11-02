import { describe, it, expect } from 'vitest';
import { getStartOfWeek, shiftDateKey, toDateKey, DEFAULT_WEEK_START } from '@/lib/calendar-period';

/**
 * Tests for Employee Dashboard "This Week Hours" calculation.
 *
 * Verifies that:
 * 1. The pay week boundaries in Australia always start on Monday and end on Sunday.
 * 2. Only timesheets falling within [weekStart, weekEnd] are included.
 * 3. Historical timesheets (e.g. from 2-3 weeks or months ago) are strictly excluded.
 * 4. Rejected timesheets are excluded.
 * 5. Pending and approved timesheet actual_hours are summed accurately.
 */

function calculateThisWeekHours(
    timesheets: Array<{ date: string; actual_hours?: number | null; status?: string | null }>,
    todayKey: string
): number {
    const [y, m, d] = todayKey.split('-').map(Number);
    const todayDate = new Date(y, m - 1, d);
    const startDate = getStartOfWeek(todayDate, DEFAULT_WEEK_START);
    const start = toDateKey(startDate);
    const end = shiftDateKey(start, 6);

    return timesheets
        .filter((t) => t.date >= start && t.date <= end && t.status !== 'rejected')
        .reduce((sum, t) => sum + (Number(t.actual_hours) || 0), 0);
}

describe('Employee Dashboard - This Week Hours calculation', () => {
    it('computes correct Monday-to-Sunday boundaries for mid-week date', () => {
        // Thursday 2026-11-05
        const [y, m, d] = '2026-11-05'.split('-').map(Number);
        const todayDate = new Date(y, m - 1, d);
        const start = toDateKey(getStartOfWeek(todayDate, DEFAULT_WEEK_START));
        const end = shiftDateKey(start, 6);

        expect(start).toBe('2026-11-02'); // Monday
        expect(end).toBe('2026-11-08');   // Sunday
    });

    it('computes correct boundaries when today is Monday', () => {
        // Monday 2026-11-02
        const [y, m, d] = '2026-11-02'.split('-').map(Number);
        const todayDate = new Date(y, m - 1, d);
        const start = toDateKey(getStartOfWeek(todayDate, DEFAULT_WEEK_START));
        const end = shiftDateKey(start, 6);

        expect(start).toBe('2026-11-02');
        expect(end).toBe('2026-11-08');
    });

    it('computes correct boundaries when today is Sunday', () => {
        // Sunday 2026-11-08
        const [y, m, d] = '2026-11-08'.split('-').map(Number);
        const todayDate = new Date(y, m - 1, d);
        const start = toDateKey(getStartOfWeek(todayDate, DEFAULT_WEEK_START));
        const end = shiftDateKey(start, 6);

        expect(start).toBe('2026-11-02');
        expect(end).toBe('2026-11-08');
    });

    it('only sums timesheets within this week, ignoring historical and future records', () => {
        const today = '2026-11-04'; // Wednesday
        const timesheets = [
            // Historical from 2 weeks ago (MUST be excluded)
            { date: '2026-10-21', actual_hours: 8.0, status: 'approved' },
            { date: '2026-10-22', actual_hours: 7.5, status: 'approved' },
            // Last week (MUST be excluded)
            { date: '2026-10-30', actual_hours: 8.0, status: 'approved' },
            { date: '2026-11-01', actual_hours: 6.0, status: 'approved' }, // Previous Sunday
            // This week (MUST be included)
            { date: '2026-11-02', actual_hours: 7.5, status: 'approved' }, // Monday
            { date: '2026-11-03', actual_hours: 8.0, status: 'pending' },  // Tuesday
            { date: '2026-11-04', actual_hours: 4.5, status: 'pending' },  // Wednesday
            // Next week (MUST be excluded)
            { date: '2026-11-09', actual_hours: 8.0, status: 'pending' },  // Next Monday
        ];

        const hours = calculateThisWeekHours(timesheets, today);
        // 7.5 + 8.0 + 4.5 = 20.0
        expect(hours).toBe(20.0);
    });

    it('excludes rejected timesheets from this week total', () => {
        const today = '2026-11-05';
        const timesheets = [
            { date: '2026-11-02', actual_hours: 8.0, status: 'approved' },
            { date: '2026-11-03', actual_hours: 8.0, status: 'rejected' }, // Rejected!
            { date: '2026-11-04', actual_hours: 6.5, status: 'pending' },
        ];

        const hours = calculateThisWeekHours(timesheets, today);
        // 8.0 + 6.5 = 14.5
        expect(hours).toBe(14.5);
    });

    it('handles null, missing, or zero actual_hours gracefully', () => {
        const today = '2026-11-03';
        const timesheets = [
            { date: '2026-11-02', actual_hours: null, status: 'pending' },
            { date: '2026-11-02', actual_hours: 0, status: 'pending' },
            { date: '2026-11-03', actual_hours: 7.25, status: 'approved' },
        ];

        const hours = calculateThisWeekHours(timesheets, today);
        expect(hours).toBe(7.25);
    });

    it('returns 0 when there are no timesheets for this week', () => {
        const today = '2026-11-02';
        const timesheets = [
            { date: '2026-10-25', actual_hours: 40.0, status: 'approved' },
        ];

        const hours = calculateThisWeekHours(timesheets, today);
        expect(hours).toBe(0);
    });
});

