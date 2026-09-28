import { describe, it, expect } from 'vitest';
import {
    mondayOf, weekBounds, rosterDateKeys, offsetForDate, periodStartFor, fortnightAnchor, FORTNIGHT_EPOCH,
    periodOptions, copyPeriodPayload, normalizeCopyResult, shiftHours, isOvernightTimes, isOvernightShift,
    defaultNewShiftTimes, isOutsideAvailableHours, canMoveShift, singleRosterForRange, rostersOverlapping,
    employeeRoleLabel, roleOptionLabel, employeeName, employeeInitials, monthStartOffset, timeOfDay,
    dateKeyOfLocalDate, toLocalDate, refusedShifts, describeRefused,
} from '@/lib/roster-view';

describe('week and period maths', () => {
    it('finds the Monday of a week, Sunday included', () => {
        expect(mondayOf('2026-09-28')).toBe('2026-09-28'); // Monday
        expect(mondayOf('2026-10-04')).toBe('2026-09-28'); // Sunday
        expect(weekBounds('2026-10-01')).toEqual({ start: '2026-09-28', end: '2026-10-04' });
    });

    it('builds weekly and monthly views from the business date, not the browser', () => {
        const week = rosterDateKeys('2026-10-04', 'weekly', 0);
        expect(week[0]).toBe('2026-09-28');
        expect(week).toHaveLength(7);
        expect(rosterDateKeys('2026-10-04', 'weekly', 1)[0]).toBe('2026-10-05');
        const feb = rosterDateKeys('2026-01-31', 'monthly', 1);
        expect(feb[0]).toBe('2026-02-01');
        expect(feb).toHaveLength(28);
        expect(rosterDateKeys('2026-01-15', 'monthly', -1)[0]).toBe('2025-12-01');
    });

    it('keeps a fortnight fixed for its whole two weeks (does not slide weekly)', () => {
        const anchor = '2026-09-21';
        const a = periodStartFor('2026-09-22', 'fortnightly', 0, anchor);
        const b = periodStartFor('2026-09-29', 'fortnightly', 0, anchor);
        expect(a).toBe('2026-09-21');
        expect(b).toBe('2026-09-21');
        expect(periodStartFor('2026-10-06', 'fortnightly', 0, anchor)).toBe('2026-10-05');
        expect(rosterDateKeys('2026-09-29', 'fortnightly', 0, anchor)).toHaveLength(14);
    });

    it('inverts date -> offset for every period type', () => {
        const today = '2026-09-30';
        for (const period of ['weekly', 'fortnightly', 'monthly'] as const) {
            for (const off of [-3, 0, 1, 5]) {
                const dates = rosterDateKeys(today, period, off, FORTNIGHT_EPOCH);
                expect(offsetForDate(today, period, dates[0])).toBe(off);
                expect(offsetForDate(today, period, dates[dates.length - 1])).toBe(off);
            }
        }
    });

    it('anchors fortnights to a fortnightly Monday roster when there is one', () => {
        expect(fortnightAnchor([{ start_date: '2026-09-14', end_date: '2026-09-27' }])).toBe('2026-09-14');
        expect(fortnightAnchor([{ start_date: '2026-09-14', end_date: '2026-09-20' }])).toBe(FORTNIGHT_EPOCH);
        expect(fortnightAnchor([])).toBe(FORTNIGHT_EPOCH);
    });

    it('does month arithmetic on strings across year ends', () => {
        expect(monthStartOffset('2026-12-31', 1)).toBe('2027-01-01');
        expect(monthStartOffset('2026-01-10', -1)).toBe('2025-12-01');
    });

    it('labels period options', () => {
        const opts = periodOptions('2026-09-30', 'weekly');
        const current = opts.find(o => o.offset === 0)!;
        expect(current.label).toBe('This week, Sep 28 - Oct 4');
        expect(current.start).toBe('2026-09-28');
    });
});

describe('copy payloads', () => {
    it('copies a week to the next week and the previous week onto this one', () => {
        expect(copyPeriodPayload('weekly', '2026-09-28', '2026-10-04', 'next'))
            .toEqual({ source_from: '2026-09-28', source_to: '2026-10-04', target_start: '2026-10-05' });
        expect(copyPeriodPayload('fortnightly', '2026-09-28', '2026-10-11', 'prev'))
            .toEqual({ source_from: '2026-09-14', source_to: '2026-09-27', target_start: '2026-09-28' });
    });

    it('never spills a 31-day month into the month after a 30-day one', () => {
        expect(copyPeriodPayload('monthly', '2026-10-01', '2026-10-31', 'next'))
            .toEqual({ source_from: '2026-10-01', source_to: '2026-10-30', target_start: '2026-11-01' });
        expect(copyPeriodPayload('monthly', '2026-11-01', '2026-11-30', 'prev'))
            .toEqual({ source_from: '2026-10-01', source_to: '2026-10-30', target_start: '2026-11-01' });
        expect(copyPeriodPayload('monthly', '2027-01-01', '2027-01-31', 'next').source_to).toBe('2027-01-28');
    });

    it('reads old and new copy responses alike', () => {
        expect(normalizeCopyResult({ copiedCount: 3, overlapCount: 1, overlapDetails: ['A overlaps'], newShiftIds: ['1', '2', '3'] }))
            .toEqual({ copiedCount: 3, issueCount: 1, issueDetails: ['A overlaps'], newShiftIds: ['1', '2', '3'] });
        const res = normalizeCopyResult({ newShiftIds: ['x'], overlapCount: 0, skippedCount: 2, skippedDetails: [{ message: 'on leave' }, 'inactive'] });
        expect(res).toEqual({ copiedCount: 1, issueCount: 2, issueDetails: ['on leave', 'inactive'], newShiftIds: ['x'] });
        expect(normalizeCopyResult(null)).toEqual({ copiedCount: 0, issueCount: 0, issueDetails: [], newShiftIds: [] });
        // `skipped` mirrored into overlapDetails is not counted twice…
        expect(normalizeCopyResult({
            copiedCount: 2, overlapCount: 1, overlapDetails: ['Jo is on leave'],
            skipped: [{ source_shift_id: 's1', code: 'leave', reason: 'Jo is on leave' }],
        }).issueDetails).toEqual(['Jo is on leave']);
        // …and is used when the mirror is missing.
        expect(normalizeCopyResult({ copiedCount: 0, skipped: [{ source_shift_id: 's1', code: 'inactive', reason: 'Sam is inactive' }] }))
            .toMatchObject({ issueCount: 1, issueDetails: ['Sam is inactive'] });
    });

    it('reads refused publishes and describes them', () => {
        expect(refusedShifts({ publishedCount: 1 })).toEqual([]);
        const refused = refusedShifts({ refused: [{ shift_id: 'a', reason: 'on approved leave' }, { shift_id: 'b' }] });
        expect(refused).toEqual([{ shift_id: 'a', reason: 'on approved leave' }, { shift_id: 'b', reason: 'Not published' }]);
        expect(describeRefused(refused, (id) => `Shift ${id}`, 1)).toBe('Shift a: on approved leave; and 1 more');
    });
});

describe('shift times', () => {
    it('counts overnight hours from the stored dates', () => {
        expect(shiftHours('2026-09-07T22:00:00', '2026-09-08T06:00:00')).toBe(8);
        expect(shiftHours('2026-09-07T09:00:00', '2026-09-07T17:30:00')).toBe(8.5);
        // Legacy corrupt row with end-before-start on the same date: wrap the clock.
        expect(shiftHours('2026-09-07T22:00:00', '2026-09-07T06:00:00')).toBe(8);
        expect(shiftHours('09:00', '17:00')).toBe(8);
        expect(shiftHours(null, '17:00')).toBe(0);
    });

    it('recognises overnight times and shifts', () => {
        expect(isOvernightTimes('22:00', '06:00')).toBe(true);
        expect(isOvernightTimes('09:00', '17:00')).toBe(false);
        expect(isOvernightShift({ start_time: '2026-09-07T22:00:00', end_time: '2026-09-08T06:00:00' })).toBe(true);
        expect(isOvernightShift({ start_time: '2026-09-07T09:00:00', end_time: '2026-09-07T17:00:00' })).toBe(false);
        expect(timeOfDay('2026-09-07 22:05:00')).toBe('22:05');
    });

    it('defaults new shifts to the next hour today and never 23:00-23:00', () => {
        expect(defaultNewShiftTimes('2026-09-28', '2026-09-28T10:20:00')).toEqual({ start: '11:00', end: '19:00' });
        expect(defaultNewShiftTimes('2026-09-28', '2026-09-28T23:10:00')).toEqual({ start: '23:00', end: '07:00' });
        expect(defaultNewShiftTimes('2026-09-28', '2026-09-28T17:00:00')).toEqual({ start: '18:00', end: '02:00' });
        expect(defaultNewShiftTimes('2026-09-29', '2026-09-28T23:10:00')).toEqual({ start: '09:00', end: '17:00' });
    });

    it('checks a shift against available-from/to hours', () => {
        expect(isOutsideAvailableHours('09:00', '17:00', '08:00:00', '18:00:00')).toBe(false);
        expect(isOutsideAvailableHours('07:00', '12:00', '08:00', '18:00')).toBe(true);
        expect(isOutsideAvailableHours('12:00', '19:00', '08:00', '18:00')).toBe(true);
        expect(isOutsideAvailableHours('22:00', '06:00', '08:00', '18:00')).toBe(true);
        expect(isOutsideAvailableHours('22:00', '04:00', '20:00', '06:00')).toBe(false);
        expect(isOutsideAvailableHours('07:00', '12:00', null, null)).toBe(false);
    });

    it('lets drafts move but not published shifts that have ended on the business clock', () => {
        const now = '2026-09-28T10:00:00';
        expect(canMoveShift({ shift_status: 'draft', end_time: '2026-09-01T10:00:00' }, now)).toBe(true);
        expect(canMoveShift({ shift_status: 'published', end_time: '2026-09-28T09:59:00' }, now)).toBe(false);
        expect(canMoveShift({ shift_status: 'published', end_time: '2026-09-28T17:00:00' }, now)).toBe(true);
        expect(canMoveShift(null, now)).toBe(false);
    });
});

describe('rosters in view', () => {
    const rosters = [
        { roster_id: 'a', start_date: '2026-09-28', end_date: '2026-10-04' },
        { roster_id: 'b', start_date: '2026-10-05', end_date: '2026-10-11' },
    ];
    it('names the roster only when exactly one touches the view', () => {
        expect(singleRosterForRange(rosters, '2026-09-28', '2026-10-04')?.roster_id).toBe('a');
        expect(singleRosterForRange(rosters, '2026-09-28', '2026-10-11')).toBeNull();
        expect(singleRosterForRange(rosters, '2026-11-01', '2026-11-30')).toBeNull();
        expect(rostersOverlapping(rosters, '2026-10-01', '2026-10-31')).toHaveLength(2);
    });
});

describe('employee labels', () => {
    it('reads the same role label everywhere', () => {
        expect(employeeRoleLabel({ role: 'custom', role_title: ' Head Chef ' })).toBe('Head Chef');
        expect(employeeRoleLabel({ role: 'custom', role_title: null })).toBe('Custom role');
        expect(employeeRoleLabel({ role: 'manager' })).toBe('Manager');
        expect(employeeRoleLabel({ role: 'employee' })).toBe('Staff');
        expect(roleOptionLabel('custom:staff')).toBe('Staff (custom role)');
        expect(roleOptionLabel('custom:head chef')).toBe('Head Chef');
    });

    it('is null-safe about names', () => {
        expect(employeeName({ first_name: 'Jo', last_name: null })).toBe('Jo');
        expect(employeeName({})).toBe('Unnamed');
        expect(employeeInitials({ first_name: 'jo', last_name: 'smith' })).toBe('JS');
        expect(employeeInitials(null)).toBe('?');
    });

    it('round-trips local display dates', () => {
        expect(dateKeyOfLocalDate(toLocalDate('2026-02-28'))).toBe('2026-02-28');
    });
});
