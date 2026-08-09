import { describe, it, expect } from 'vitest';
import {
    getNextAttendanceEvent,
    getAvailableActions,
    validateAttendanceTransition,
} from '@/lib/attendance-logic';
import { EventType } from '@/types/database';

const SYD = 'Australia/Sydney';
const log = (event_type: EventType, timestamp: string) => ({ event_type, timestamp });

describe('getNextAttendanceEvent — state machine', () => {
    it('starts with CLOCK_IN when there is no history', () => {
        expect(getNextAttendanceEvent(null)).toBe('CLOCK_IN');
    });

    it('CLOCK_IN -> CLOCK_OUT', () => {
        const next = getNextAttendanceEvent(
            log('CLOCK_IN', '2026-08-05T23:00:00Z'),
            '2026-08-06T03:00:00Z',
            SYD
        );
        expect(next).toBe('CLOCK_OUT');
    });

    it('BREAK_START -> BREAK_END', () => {
        const next = getNextAttendanceEvent(
            log('BREAK_START', '2026-08-06T01:00:00Z'),
            '2026-08-06T01:30:00Z',
            SYD
        );
        expect(next).toBe('BREAK_END');
    });

    it('BREAK_END -> CLOCK_OUT', () => {
        const next = getNextAttendanceEvent(
            log('BREAK_END', '2026-08-06T01:30:00Z'),
            '2026-08-06T05:00:00Z',
            SYD
        );
        expect(next).toBe('CLOCK_OUT');
    });

    it('CLOCK_OUT -> CLOCK_IN', () => {
        const next = getNextAttendanceEvent(
            log('CLOCK_OUT', '2026-08-06T05:00:00Z'),
            '2026-08-06T06:00:00Z',
            SYD
        );
        expect(next).toBe('CLOCK_IN');
    });
});

describe('getNextAttendanceEvent — forgotten clock-out reset', () => {
    it('resets to CLOCK_IN after >14h on a different local day', () => {
        // Clocked in 7am Thu Sydney, never clocked out; now 7am Fri Sydney.
        const next = getNextAttendanceEvent(
            log('CLOCK_IN', '2026-08-05T21:00:00Z'),
            '2026-08-06T21:00:00Z',
            SYD
        );
        expect(next).toBe('CLOCK_IN');
    });

    it('does NOT reset when <14h have passed, even across a local day boundary', () => {
        // 8pm Thu -> 6am Fri Sydney is 10 hours: a genuine overnight shift.
        const next = getNextAttendanceEvent(
            log('CLOCK_IN', '2026-08-06T10:00:00Z'),
            '2026-08-06T20:00:00Z',
            SYD
        );
        expect(next).toBe('CLOCK_OUT');
    });

    it('does NOT reset when >14h have passed but it is still the same local day', () => {
        const next = getNextAttendanceEvent(
            log('CLOCK_IN', '2026-08-05T14:05:00Z'),
            '2026-08-06T05:00:00Z',
            SYD
        );
        expect(next).toBe('CLOCK_OUT');
    });

    it('uses the business timezone, not UTC, to decide "different day"', () => {
        // Both instants fall on the same Sydney day but different UTC days.
        const next = getNextAttendanceEvent(
            log('CLOCK_IN', '2026-08-05T21:00:00Z'), // Thu 07:00 Sydney
            '2026-08-06T12:00:00Z', // Thu 22:00 Sydney, 15h later
            SYD
        );
        expect(next).toBe('CLOCK_OUT');
    });
});

describe('getAvailableActions', () => {
    it('offers only Clock In with no history', () => {
        expect(getAvailableActions(null, SYD)).toEqual([
            { type: 'CLOCK_IN', label: 'Clock In', variant: 'default' },
        ]);
    });

    it('offers only Clock In when clocked out', () => {
        const actions = getAvailableActions(log('CLOCK_OUT', '2026-08-06T05:00:00Z'), SYD);
        expect(actions.map(a => a.type)).toEqual(['CLOCK_IN']);
    });

    it('offers Clock Out and Take Break when clocked in', () => {
        const actions = getAvailableActions(log('CLOCK_IN', new Date().toISOString()), SYD);
        expect(actions.map(a => a.type)).toEqual(['CLOCK_OUT', 'BREAK_START']);
    });

    it('offers Clock Out and Resume Work while on break', () => {
        const actions = getAvailableActions(log('BREAK_START', new Date().toISOString()), SYD);
        expect(actions.map(a => a.type)).toEqual(['CLOCK_OUT', 'BREAK_END']);
    });

    it('offers a fresh Clock In after a forgotten clock-out', () => {
        const actions = getAvailableActions(log('CLOCK_IN', '2020-01-01T00:00:00Z'), SYD);
        expect(actions).toEqual([
            { type: 'CLOCK_IN', label: 'Clock In (New Shift)', variant: 'default' },
        ]);
    });
});

describe('validateAttendanceTransition', () => {
    it('throttles an identical event within 60 seconds', () => {
        const err = validateAttendanceTransition(
            log('CLOCK_IN', '2026-08-06T05:00:00Z'),
            'CLOCK_IN',
            '2026-08-06T05:00:30Z'
        );
        expect(err).toMatch(/recently/);
    });

    it('allows the same event once more than 60 seconds have passed', () => {
        const err = validateAttendanceTransition(
            log('CLOCK_IN', '2026-08-06T05:00:00Z'),
            'CLOCK_IN',
            '2026-08-06T05:02:00Z'
        );
        expect(err).toBeNull();
    });

    it('allows a different event immediately', () => {
        const err = validateAttendanceTransition(
            log('CLOCK_IN', '2026-08-06T05:00:00Z'),
            'CLOCK_OUT',
            '2026-08-06T05:00:05Z'
        );
        expect(err).toBeNull();
    });

    it('allows any event when there is no history', () => {
        expect(validateAttendanceTransition(null, 'CLOCK_IN', '2026-08-06T05:00:00Z')).toBeNull();
    });
});
