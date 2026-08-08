import { describe, it, expect } from 'vitest';
import {
    getShiftTypeFromTime,
    calculateShiftDuration,
    formatDurationHours,
    resolveActiveOrClosestShift,
} from '@/lib/shift-utils';
import { ShiftType } from '@/types/database';

const SYD = 'Australia/Sydney';

describe('getShiftTypeFromTime — boundaries', () => {
    it.each([
        ['00:00', 'night'],
        ['04:59', 'night'],
        ['05:00', 'morning'],
        ['07:59', 'morning'],
        ['08:00', 'day'],
        ['11:59', 'day'],
        ['12:00', 'afternoon'],
        ['16:59', 'afternoon'],
        ['17:00', 'evening'],
        ['20:59', 'evening'],
        ['21:00', 'night'],
        ['23:59', 'night'],
    ])('%s -> %s', (time, expected) => {
        expect(getShiftTypeFromTime(time)).toBe(expected);
    });

    it('defaults to morning for an empty input', () => {
        expect(getShiftTypeFromTime('')).toBe('morning');
    });

    it('tolerates a missing minutes component', () => {
        expect(getShiftTypeFromTime('09')).toBe('day');
    });

    it('only ever returns values inside the ShiftType union (fixed in 6.4)', () => {
        // The union in types/database.ts was narrower than this helper's output.
        // Since the roster module writes these values in production, the type was
        // wrong — not the runtime. Widened to match.
        const declared: ShiftType[] = ['morning', 'day', 'afternoon', 'evening', 'night'];
        const everyHalfHour = Array.from({ length: 48 }, (_, i) => {
            const h = String(Math.floor(i / 2)).padStart(2, '0');
            const m = i % 2 === 0 ? '00' : '30';
            return `${h}:${m}`;
        });

        for (const t of everyHalfHour) {
            expect(declared).toContain(getShiftTypeFromTime(t) as ShiftType);
        }
    });
});

describe('calculateShiftDuration', () => {
    it('computes a same-day shift', () => {
        expect(calculateShiftDuration('09:00', '17:00')).toBe(8);
    });

    it('computes fractional hours', () => {
        expect(calculateShiftDuration('09:00', '17:30')).toBe(8.5);
    });

    it('handles a shift crossing midnight', () => {
        expect(calculateShiftDuration('22:00', '06:00')).toBe(8);
    });

    it('returns 0 for missing input', () => {
        expect(calculateShiftDuration('', '17:00')).toBe(0);
        expect(calculateShiftDuration('09:00', '')).toBe(0);
    });

    it('returns 0 for unparseable input', () => {
        expect(calculateShiftDuration('abc', 'def')).toBe(0);
    });

    it('EDGE: identical start and end is treated as a full 24 hours', () => {
        // `endMinutes <= startMinutes` adds a day, so a zero-length shift becomes 24h.
        // Worth a guard at the API layer if zero-length shifts are ever creatable.
        expect(calculateShiftDuration('09:00', '09:00')).toBe(24);
    });
});

describe('formatDurationHours', () => {
    it.each([
        [8, '8h'],
        [2.75, '2h45m'],
        [0.5, '30m'],
        [0, '0h'],
        [8.25, '8h15m'],
    ])('%s -> %s', (input, expected) => {
        expect(formatDurationHours(input)).toBe(expected);
    });

    it('clamps negative input to 0h', () => {
        expect(formatDurationHours(-3)).toBe('0h');
    });

    it('returns 0h for NaN', () => {
        expect(formatDurationHours(NaN)).toBe('0h');
    });
});

describe('resolveActiveOrClosestShift', () => {
    const shift = (id: string, start: string, end: string) => ({
        shift_id: id,
        start_time: start,
        end_time: end,
    });

    it('returns null for an empty list', () => {
        expect(resolveActiveOrClosestShift([], SYD)).toBeNull();
    });

    it('returns the only shift without evaluating times', () => {
        const only = shift('s1', '2026-08-05T21:00:00Z', '2026-08-06T05:00:00Z');
        expect(resolveActiveOrClosestShift([only], SYD)).toBe(only);
    });

    it('prefers the shift that is currently active', () => {
        const morning = shift('morning', '2026-08-05T21:00:00Z', '2026-08-06T03:00:00Z');
        const evening = shift('evening', '2026-08-06T07:00:00Z', '2026-08-06T12:00:00Z');
        const now = new Date('2026-08-06T01:00:00Z'); // inside the morning shift
        expect(resolveActiveOrClosestShift([morning, evening], SYD, now)?.shift_id).toBe('morning');
    });

    it('falls back to the shift starting closest to now when none is active', () => {
        const morning = shift('morning', '2026-08-05T21:00:00Z', '2026-08-06T03:00:00Z');
        const evening = shift('evening', '2026-08-06T07:00:00Z', '2026-08-06T12:00:00Z');
        const now = new Date('2026-08-06T06:00:00Z'); // between the two, nearer the evening
        expect(resolveActiveOrClosestShift([morning, evening], SYD, now)?.shift_id).toBe('evening');
    });

    it('parses naive (offset-less) times as business-local, not server-local', () => {
        // The process runs in UTC; these times must be read as Sydney wall-clock.
        const naive = shift('naive', '2026-08-06T07:00:00', '2026-08-06T15:00:00');
        const other = shift('other', '2026-08-06T20:00:00', '2026-08-06T23:00:00');
        const now = new Date('2026-08-05T23:00:00Z'); // 09:00 Sydney -> inside `naive`
        expect(resolveActiveOrClosestShift([naive, other], SYD, now)?.shift_id).toBe('naive');
    });
});
