import { describe, it, expect } from 'vitest';
import {
    getShiftTypeFromTime,
    calculateShiftDuration,
    formatDurationHours,
    resolveActiveOrClosestShift,
    pickActiveShift,
    MAX_EARLY_START_MS,
    activeShiftWindow,
    classifyShiftsByTime,
    detectRosterPeriod,
    formatShiftDate,
    rosterPeriodDates,
    shiftClock,
    shiftProgressPercent,
    shiftTimeStatus,
    swapBlockReason,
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

describe('pickActiveShift — which shift the checklist unlocks', () => {
    // Times are UTC instants; the page's parser would have produced these from
    // naive Sydney strings. The scenario is the real one from 26 Sep 2026:
    // a 22:00–23:00 shift, then a 01:00–02:30 shift, clock-in at 00:30.
    const at = (iso: string) => new Date(iso);
    const parse = (iso: string) => new Date(iso);
    const late = { shift_id: 'A', start_time: '2026-09-25T12:00:00Z', end_time: '2026-09-25T13:00:00Z' }; // 22:00–23:00 Syd
    const early = { shift_id: 'B', start_time: '2026-09-25T15:00:00Z', end_time: '2026-09-25T16:30:00Z' }; // 01:00–02:30 Syd
    const shifts = [late, early];

    it('clocked in half an hour before the next shift: that shift is active, not the finished one', () => {
        expect(pickActiveShift(shifts, at('2026-09-25T14:30:00Z'), true, parse)?.shift_id).toBe('B');
    });

    it('still clocked in twenty minutes after a shift ended: that shift is active (late clock-out)', () => {
        expect(pickActiveShift(shifts, at('2026-09-25T13:20:00Z'), true, parse)?.shift_id).toBe('A');
    });

    it('inside a window, the window wins regardless of clock state', () => {
        expect(pickActiveShift(shifts, at('2026-09-25T15:30:00Z'), false, parse)?.shift_id).toBe('B');
        expect(pickActiveShift(shifts, at('2026-09-25T12:30:00Z'), true, parse)?.shift_id).toBe('A');
    });

    it('not clocked in: the next shift, never a finished one', () => {
        expect(pickActiveShift(shifts, at('2026-09-25T13:20:00Z'), false, parse)?.shift_id).toBe('B');
        expect(pickActiveShift(shifts, at('2026-09-25T17:00:00Z'), false, parse)).toBeUndefined();
    });

    it('a finished shift stops counting after 16 hours even while clocked in', () => {
        const only = [late];
        expect(pickActiveShift(only, at('2026-09-26T04:00:00Z'), true, parse)?.shift_id).toBe('A'); // 15h after
        expect(pickActiveShift(only, at('2026-09-26T05:30:00Z'), true, parse)).toBeUndefined();     // 16.5h after
    });

    it('a tie between just-finished and about-to-start goes to the coming shift', () => {
        // 13:30Z is 30m after A ends and 90m before B starts → A; 14:00Z is 60m/60m → B.
        expect(pickActiveShift(shifts, at('2026-09-25T13:30:00Z'), true, parse)?.shift_id).toBe('A');
        expect(pickActiveShift(shifts, at('2026-09-25T14:00:00Z'), true, parse)?.shift_id).toBe('B');
    });
});

describe('pickActiveShift — only the genuinely active shift (9.6)', () => {
    const parse = (iso: string) => new Date(iso);
    const tomorrow = { shift_id: 'T', start_time: '2026-09-29T23:00:00Z', end_time: '2026-09-30T07:00:00Z' };
    const soon = { shift_id: 'S', start_time: '2026-09-29T02:00:00Z', end_time: '2026-09-29T06:00:00Z' };

    it('a shift starting a day later is not active, even clocked in, when capped', () => {
        const now = new Date('2026-09-29T00:00:00Z');
        expect(pickActiveShift([tomorrow], now, true, parse, { maxLeadMs: MAX_EARLY_START_MS })).toBeUndefined();
        expect(pickActiveShift([tomorrow], now, false, parse, { maxLeadMs: MAX_EARLY_START_MS })).toBeUndefined();
    });

    it('a shift starting within the early-start window still counts', () => {
        const now = new Date('2026-09-29T00:00:00Z'); // 2h before S
        expect(pickActiveShift([soon, tomorrow], now, true, parse, { maxLeadMs: MAX_EARLY_START_MS })?.shift_id).toBe('S');
    });

    it('without the cap, behaviour is unchanged (next shift wins)', () => {
        const now = new Date('2026-09-29T00:00:00Z');
        expect(pickActiveShift([tomorrow], now, true, parse)?.shift_id).toBe('T');
    });
});

describe('activeShiftWindow', () => {
    it('is yesterday to tomorrow, across a month end', () => {
        expect(activeShiftWindow('2026-10-01')).toEqual({ from: '2026-09-30', to: '2026-10-02' });
    });
});

describe('rosterPeriodDates — business dates, Monday weeks', () => {
    it('weekly: the Monday-to-Sunday week holding today', () => {
        const days = rosterPeriodDates('2026-09-28', 'weekly', 0); // a Monday
        expect(days).toHaveLength(7);
        expect(days[0]).toBe('2026-09-28');
        expect(days[6]).toBe('2026-10-04');
        expect(rosterPeriodDates('2026-10-04', 'weekly', 0)[0]).toBe('2026-09-28'); // Sunday belongs to the same week
    });

    it('weekly offset steps whole weeks', () => {
        expect(rosterPeriodDates('2026-09-30', 'weekly', 1)[0]).toBe('2026-10-05');
        expect(rosterPeriodDates('2026-09-30', 'weekly', -1)[0]).toBe('2026-09-21');
    });

    it('fortnightly: 14 days from this Monday, stepping two weeks', () => {
        const days = rosterPeriodDates('2026-09-30', 'fortnightly', 1);
        expect(days).toHaveLength(14);
        expect(days[0]).toBe('2026-10-12');
    });

    it('monthly: the whole calendar month, stepping months across a year end', () => {
        const oct = rosterPeriodDates('2026-10-15', 'monthly', 0);
        expect(oct).toHaveLength(31);
        expect(oct[0]).toBe('2026-10-01');
        expect(oct[30]).toBe('2026-10-31');
        const feb = rosterPeriodDates('2026-12-15', 'monthly', 2);
        expect(feb[0]).toBe('2027-02-01');
        expect(feb).toHaveLength(28);
    });

    it('empty until today is known', () => {
        expect(rosterPeriodDates('', 'weekly', 0)).toEqual([]);
    });
});

describe('shiftTimeStatus / classifyShiftsByTime — business clock', () => {
    const a = { shift_id: 'a', start_time: '2026-09-28T06:00:00', end_time: '2026-09-28T10:00:00' };
    const b = { shift_id: 'b', start_time: '2026-09-28T09:00:00', end_time: '2026-09-28T17:00:00' };
    const c = { shift_id: 'c', start_time: '2026-09-29T09:00:00', end_time: '2026-09-29T17:00:00' };
    const d = { shift_id: 'd', start_time: '2026-09-28 18:00:00', end_time: '2026-09-29 02:00:00' }; // space separator, overnight

    it('status by string comparison of business-local times', () => {
        expect(shiftTimeStatus(a, '2026-09-28T12:00:00')).toBe('completed');
        expect(shiftTimeStatus(b, '2026-09-28T12:00:00')).toBe('ongoing');
        expect(shiftTimeStatus(c, '2026-09-28T12:00:00')).toBe('upcoming');
        expect(shiftTimeStatus(d, '2026-09-29T01:00:00')).toBe('ongoing');
    });

    it('sorts ongoing and upcoming by start, history newest first', () => {
        const out = classifyShiftsByTime([c, a, d, b], '2026-09-28T09:30:00');
        expect(out.ongoing.map(s => s.shift_id)).toEqual(['a', 'b']);
        expect(out.upcoming.map(s => s.shift_id)).toEqual(['d', 'c']);
        expect(out.past).toEqual([]);
        const later = classifyShiftsByTime([c, a, d, b], '2026-09-29T08:00:00');
        expect(later.past.map(s => s.shift_id)).toEqual(['d', 'b', 'a']);
    });

    it('nothing is classified before the clock is known', () => {
        expect(classifyShiftsByTime([a], '')).toEqual({ ongoing: [], upcoming: [], past: [] });
    });
});

describe('shiftProgressPercent', () => {
    const s = { start_time: '2026-09-28T09:00:00', end_time: '2026-09-28T17:00:00' };
    it('is the elapsed share of the shift, clamped to 0–100', () => {
        expect(shiftProgressPercent(s, '2026-09-28T13:00:00')).toBe(50);
        expect(shiftProgressPercent(s, '2026-09-28T08:00:00')).toBe(0);
        expect(shiftProgressPercent(s, '2026-09-28T18:00:00')).toBe(100);
    });
});

describe('detectRosterPeriod', () => {
    it.each([
        ['2026-09-28', '2026-10-04', 'weekly'],
        ['2026-09-28', '2026-10-11', 'fortnightly'],
        ['2026-10-01', '2026-10-31', 'monthly'],
    ])('%s → %s is %s', (start, end, expected) => {
        expect(detectRosterPeriod({ start_date: start, end_date: end })).toBe(expected);
    });

    it('null without both dates', () => {
        expect(detectRosterPeriod(null)).toBeNull();
        expect(detectRosterPeriod({ start_date: '2026-09-28' })).toBeNull();
    });
});

describe('formatShiftDate / shiftClock — no browser timezone', () => {
    it('formats the date part as written', () => {
        expect(formatShiftDate('2026-10-05T23:30:00', { day: 'numeric', month: 'short' })).toBe('5 Oct');
        expect(formatShiftDate('2026-10-05', { day: 'numeric', month: 'short' })).toBe('5 Oct');
        expect(formatShiftDate('', { day: 'numeric' })).toBe('');
    });

    it('reads HH:mm straight from the stored time', () => {
        expect(shiftClock('2026-10-05T07:05:00')).toBe('07:05');
        expect(shiftClock('2026-10-05 22:00')).toBe('22:00');
        expect(shiftClock(null)).toBe('');
    });
});

describe('swapBlockReason — mirrors the swap API', () => {
    const shift = { start_time: '2026-09-28T12:00:00', end_time: '2026-09-28T18:00:00' };
    it('null well before the start', () => {
        expect(swapBlockReason(shift, '2026-09-28T09:00:00')).toBeNull();
    });
    it('too close to the start (under 2 hours)', () => {
        expect(swapBlockReason(shift, '2026-09-28T10:30:00')).toMatch(/less than 2 hours/);
    });
    it('started and finished shifts can no longer be swapped', () => {
        expect(swapBlockReason(shift, '2026-09-28T12:00:00')).toMatch(/already started/);
        expect(swapBlockReason(shift, '2026-09-28T19:00:00')).toMatch(/already finished/);
    });
    it('no answer before the clock is known', () => {
        expect(swapBlockReason(shift, '')).toBeNull();
    });
});
