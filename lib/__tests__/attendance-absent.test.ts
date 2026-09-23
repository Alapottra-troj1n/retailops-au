import { describe, it, expect } from 'vitest';
import {
    identifyAbsentShifts,
    hasMatchingAttendance,
    mergeAttendanceWithAbsences,
    AbsentShiftInput,
    AttendedRecordLookup
} from '@/lib/attendance-absent';

describe('Absent Attendance Engine (lib/attendance-absent.ts)', () => {
    const timezone = 'Australia/Sydney';
    // Fixed "now": 2026-03-24T18:00:00+11:00 (6:00 PM local Sydney time on 2026-03-24)
    const fixedNow = new Date('2026-03-24T07:00:00Z'); // 18:00 in Sydney (+11)

    const sampleEmployee = {
        employee_id: 'emp-1',
        first_name: 'Sarah',
        last_name: 'Connor',
        role_title: 'Barista'
    };

    const createShift = (overrides: Partial<AbsentShiftInput> = {}): AbsentShiftInput => ({
        shift_id: 'shift-1',
        employee_id: 'emp-1',
        shift_date: '2026-03-23',
        start_time: '2026-03-22T22:00:00Z', // 09:00 Sydney on 2026-03-23
        end_time: '2026-03-23T06:00:00Z',   // 17:00 Sydney on 2026-03-23
        shift_status: 'published',
        shift_type: 'morning',
        Employee: sampleEmployee,
        ...overrides,
    });

    it('identifies an assigned, published shift in the past with no attendance logs as Absent', () => {
        const shifts = [createShift()];
        const attended: AttendedRecordLookup[] = [];

        const result = identifyAbsentShifts(shifts, attended, timezone, fixedNow);

        expect(result).toHaveLength(1);
        expect(result[0].id).toBe('absent_shift-1');
        expect(result[0].employee_id).toBe('emp-1');
        expect(result[0].date).toBe('2026-03-23');
        expect(result[0].first_in).toBeNull();
        expect(result[0].last_out).toBeNull();
        expect(result[0].total_hours).toBe(0);
        expect(result[0].rostered_minutes).toBe(480); // 8 hours = 480 mins
        expect(result[0].is_absent).toBe(true);
        expect(result[0].status).toBe('absent');
    });

    it('does NOT flag as absent if the employee clocked in for that day', () => {
        const shifts = [createShift()];
        const attended: AttendedRecordLookup[] = [
            {
                employee_id: 'emp-1',
                date: '2026-03-23',
                first_in: '2026-03-22T22:05:00Z',
                last_out: '2026-03-23T06:00:00Z',
                sessions: [{ clock_in: '2026-03-22T22:05:00Z', clock_out: '2026-03-23T06:00:00Z' }]
            }
        ];

        const result = identifyAbsentShifts(shifts, attended, timezone, fixedNow);
        expect(result).toHaveLength(0);
    });

    it('does NOT flag as absent if the employee has an incomplete session (clocked in but forgot to clock out)', () => {
        const shifts = [createShift()];
        const attended: AttendedRecordLookup[] = [
            {
                employee_id: 'emp-1',
                date: '2026-03-23',
                first_in: '2026-03-22T22:00:00Z',
                last_out: null,
                sessions: [{ clock_in: '2026-03-22T22:00:00Z', clock_out: null }]
            }
        ];

        const result = identifyAbsentShifts(shifts, attended, timezone, fixedNow);
        expect(result).toHaveLength(0);
    });

    it('ignores draft shifts', () => {
        const shifts = [createShift({ shift_status: 'draft' })];
        const attended: AttendedRecordLookup[] = [];

        const result = identifyAbsentShifts(shifts, attended, timezone, fixedNow);
        expect(result).toHaveLength(0);
    });

    it('ignores unassigned shifts (employee_id is null)', () => {
        const shifts = [createShift({ employee_id: null })];
        const attended: AttendedRecordLookup[] = [];

        const result = identifyAbsentShifts(shifts, attended, timezone, fixedNow);
        expect(result).toHaveLength(0);
    });

    it('does NOT flag future shifts as absent', () => {
        // Shift on tomorrow: 2026-03-25
        const futureShift = createShift({
            shift_id: 'shift-future',
            shift_date: '2026-03-25',
            start_time: '2026-03-24T22:00:00Z', // 09:00 Sydney on 2026-03-25
            end_time: '2026-03-25T06:00:00Z',
        });

        const result = identifyAbsentShifts([futureShift], [], timezone, fixedNow);
        expect(result).toHaveLength(0);
    });

    it('flags today shift as absent if the shift has already ended without punch', () => {
        // Today is 2026-03-24. Shift was 07:00 - 15:00 Sydney (already ended by fixedNow 18:00 Sydney)
        const todayCompletedShift = createShift({
            shift_id: 'shift-today-ended',
            shift_date: '2026-03-24',
            start_time: '2026-03-23T20:00:00Z', // 07:00 Sydney
            end_time: '2026-03-24T04:00:00Z',   // 15:00 Sydney
        });

        const result = identifyAbsentShifts([todayCompletedShift], [], timezone, fixedNow);
        expect(result).toHaveLength(1);
        expect(result[0].id).toBe('absent_shift-today-ended');
    });

    it('does NOT flag today shift as absent if the shift has not ended yet', () => {
        // Today is 2026-03-24. Shift is 17:00 - 23:00 Sydney (fixedNow is 18:00 Sydney - still in progress)
        const todayInProgressShift = createShift({
            shift_id: 'shift-today-ongoing',
            shift_date: '2026-03-24',
            start_time: '2026-03-24T06:00:00Z', // 17:00 Sydney
            end_time: '2026-03-24T12:00:00Z',   // 23:00 Sydney
        });

        const result = identifyAbsentShifts([todayInProgressShift], [], timezone, fixedNow);
        expect(result).toHaveLength(0);
    });

    it('respects gracePeriodMinutes if provided for today shifts', () => {
        // Shift started at 17:00 Sydney (2026-03-24T06:00:00Z). fixedNow is 18:00 Sydney (60 mins after start)
        const shift = createShift({
            shift_id: 'shift-grace',
            shift_date: '2026-03-24',
            start_time: '2026-03-24T06:00:00Z',
            end_time: '2026-03-24T12:00:00Z',
        });

        // With 30 min grace period: 18:00 >= 17:30 -> Absent!
        const resultWithGrace = identifyAbsentShifts([shift], [], timezone, fixedNow, { gracePeriodMinutes: 30 });
        expect(resultWithGrace).toHaveLength(1);

        // With 90 min grace period: 18:00 < 18:30 -> Not absent yet
        const resultBeforeGrace = identifyAbsentShifts([shift], [], timezone, fixedNow, { gracePeriodMinutes: 90 });
        expect(resultBeforeGrace).toHaveLength(0);
    });

    it('merges attended and absent records sorted descending by date', () => {
        const attendedItem = {
            id: 'attended-1',
            employee_id: 'emp-2',
            date: '2026-03-24',
            first_in: '2026-03-23T22:00:00Z',
            Employee: { first_name: 'John', last_name: 'Doe' },
        };

        const absentItem = {
            id: 'absent_shift-1',
            employee_id: 'emp-1',
            Employee: { first_name: 'Sarah', last_name: 'Connor', role_title: 'Barista' },
            date: '2026-03-23',
            first_in: null,
            last_out: null,
            sessions: [],
            total_hours: 0,
            total_break_minutes: 0,
            rostered_minutes: 480,
            is_manual: false,
            device_info: 'No punch recorded',
            raw_logs: [],
            is_absent: true as const,
            status: 'absent' as const,
            shift: createShift(),
        };

        const merged = mergeAttendanceWithAbsences([attendedItem], [absentItem]);
        expect(merged).toHaveLength(2);
        // 2026-03-24 comes before 2026-03-23 in descending order
        expect(merged[0].date).toBe('2026-03-24');
        expect(merged[1].date).toBe('2026-03-23');
        expect(merged[1].id).toBe('absent_shift-1');
    });
});
