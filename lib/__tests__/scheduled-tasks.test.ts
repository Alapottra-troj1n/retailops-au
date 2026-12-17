import { describe, it, expect } from 'vitest';
import {
    addMinutesLocal,
    blocksClockOut,
    canTickNow,
    carriesOverOnto,
    describeDueTime,
    describeLateness,
    minutesLate,
    monthlyOccurrence,
    monthlyOccurrenceForShift,
    needsLateReason,
    openingTime,
    parseDueTimes,
    parseMonthlyWindow,
    shopTaskState,
    timedOccurrencesForShift,
    validateDueTimes,
    validateMonthlyWindow,
    validateRemindEvery,
    type ShiftSpan,
} from '@/lib/scheduled-tasks';

const shift = (id: string, date: string, start: string, end: string): ShiftSpan => {
    const endDate = end <= start ? new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10) : date;
    return { shift_id: id, shift_date: date, start_time: `${date}T${start}:00`, end_time: `${endDate}T${end}:00` };
};
const FRIDGE = parseDueTimes([{ type: 'shift_start' }, { type: 'clock', time: '12:00' }]);

describe('due times', () => {
    it('cleans stored values: drops junk and duplicates, start of day first, then by time', () => {
        expect(parseDueTimes([{ type: 'clock', time: '16:00' }, { type: 'clock', time: '12:00' }, { type: 'shift_start' }, { type: 'clock', time: '12:00' }, { type: 'nope' }, 'x', null]))
            .toEqual([{ type: 'shift_start' }, { type: 'clock', time: '12:00' }, { type: 'clock', time: '16:00' }]);
        expect(parseDueTimes(null)).toEqual([]);
        expect(parseDueTimes([{ type: 'clock', time: '25:00' }])).toEqual([]);
        expect(parseDueTimes([{ type: 'clock', time: '12:00:00' }])).toEqual([{ type: 'clock', time: '12:00' }]);
    });

    it('validates the editor input', () => {
        expect(validateDueTimes(null)).toEqual({ value: null });
        expect(validateDueTimes([])).toEqual({ value: null });
        expect(validateDueTimes([{ type: 'clock', time: '9am' }])).toHaveProperty('error');
        expect(validateDueTimes('12:00')).toHaveProperty('error');
        expect(validateDueTimes([{ type: 'shift_start' }])).toEqual({ value: [{ type: 'shift_start' }] });
        expect(validateRemindEvery(15)).toEqual({ value: 15 });
        expect(validateRemindEvery(4)).toHaveProperty('error');
        expect(validateRemindEvery(241)).toHaveProperty('error');
    });

    it('labels', () => {
        expect(describeDueTime('start')).toBe('Start of day');
        expect(describeDueTime({ type: 'clock', time: '12:00' })).toBe('12:00 pm');
        expect(describeDueTime('00:30')).toBe('12:30 am');
        expect(describeDueTime('09:05')).toBe('9:05 am');
    });
});

describe('which shifts carry a timed check (once per shop)', () => {
    const sam = shift('sam', '2026-12-17', '07:00', '11:30');
    const alex = shift('alex', '2026-12-17', '11:00', '19:00');
    const day = [sam, alex];

    it('the 12:00 check goes only on shifts working at 12:00', () => {
        expect(timedOccurrencesForShift(FRIDGE, sam, day).map((o) => o.occurrence_key)).toEqual(['start']);
        expect(timedOccurrencesForShift(FRIDGE, alex, day).map((o) => o.occurrence_key)).toEqual(['12:00']);
    });

    it('start of day is the opening (earliest shift); a later starter does not get a second one', () => {
        expect(openingTime(day)).toBe('2026-12-17T07:00:00');
        const [start] = timedOccurrencesForShift(FRIDGE, sam, day);
        expect(start).toMatchObject({ kind: 'timed', period_key: '2026-12-17', due_local: '2026-12-17T07:00:00', opens_local: '2026-12-17T06:30:00', overdue_local: '2026-12-17T07:15:00' });
    });

    it('two shifts both working at opening share it (same period and key)', () => {
        const kim = shift('kim', '2026-12-17', '07:00', '15:00');
        const a = timedOccurrencesForShift(FRIDGE, sam, [sam, kim]);
        const b = timedOccurrencesForShift(FRIDGE, kim, [sam, kim]);
        expect(a.find((o) => o.occurrence_key === 'start')).toEqual(b.find((o) => o.occurrence_key === 'start'));
        expect(b.map((o) => o.occurrence_key)).toEqual(['start', '12:00']);
    });

    it('a shift ending exactly at the due time does not carry it; one starting at it does', () => {
        expect(timedOccurrencesForShift(FRIDGE, shift('a', '2026-12-17', '06:00', '12:00'), []).map((o) => o.occurrence_key)).toEqual(['start']);
        expect(timedOccurrencesForShift(FRIDGE, shift('b', '2026-12-17', '12:00', '18:00'), []).map((o) => o.occurrence_key)).toEqual(['start', '12:00']);
    });

    it('overnight shifts carry a check after midnight, dated the next day', () => {
        const night = shift('n', '2026-12-17', '22:00', '06:00');
        const occ = timedOccurrencesForShift(parseDueTimes([{ type: 'clock', time: '02:00' }]), night, [night]);
        expect(occ).toHaveLength(1);
        expect(occ[0]).toMatchObject({ period_key: '2026-12-18', due_local: '2026-12-18T02:00:00' });
    });

    it('no times, or no due times, means nothing', () => {
        expect(timedOccurrencesForShift(FRIDGE, { shift_id: 'x', shift_date: '2026-12-17', start_time: null, end_time: null }, [])).toEqual([]);
        expect(timedOccurrencesForShift([], sam, day)).toEqual([]);
    });
});

describe('monthly window', () => {
    const w = parseMonthlyWindow({ window_start_day: 1, window_due_day: 15, window_due_time: '17:00' })!;

    it('parses and validates', () => {
        expect(w).toEqual({ start_day: 1, due_day: 15, due_time: '17:00' });
        expect(parseMonthlyWindow({ window_start_day: 16, window_due_day: 15, window_due_time: '17:00' })).toBeNull();
        expect(parseMonthlyWindow({})).toBeNull();
        expect(validateMonthlyWindow({})).toEqual({ value: null });
        expect(validateMonthlyWindow({ window_start_day: 1, window_due_day: 32, window_due_time: '17:00' })).toHaveProperty('error');
    });

    it('opens on the start day and is due (and overdue) at the deadline', () => {
        expect(monthlyOccurrence(w, '2026-12-09')).toEqual({
            kind: 'monthly', occurrence_key: 'month', period_key: '2026-12',
            opens_local: '2026-12-01T00:00:00', due_local: '2026-12-15T17:00:00', overdue_local: '2026-12-15T17:00:00',
        });
    });

    it('day 31 means the last day of a short month', () => {
        const end = parseMonthlyWindow({ window_start_day: 25, window_due_day: 31, window_due_time: '17:00' })!;
        expect(monthlyOccurrence(end, '2026-11-03').due_local).toBe('2026-11-30T17:00:00');
        expect(monthlyOccurrence(end, '2027-02-10').due_local).toBe('2027-02-28T17:00:00');
        expect(monthlyOccurrence(end, '2028-02-10').due_local).toBe('2028-02-29T17:00:00');
    });

    it('is offered to shifts inside the window only', () => {
        expect(monthlyOccurrenceForShift(w, shift('a', '2026-12-01', '09:00', '17:00'))).not.toBeNull();
        expect(monthlyOccurrenceForShift(w, shift('b', '2026-12-15', '09:00', '17:00'))).not.toBeNull();
        expect(monthlyOccurrenceForShift(w, shift('c', '2026-12-16', '09:00', '17:00'))).toBeNull();
    });

    it('carries over onto later shifts while still pending, never once done', () => {
        const overdue = { status: 'pending', overdue_local: '2026-12-15T17:00:00' };
        expect(carriesOverOnto(overdue, shift('a', '2026-12-16', '09:00', '17:00'))).toBe(true);
        expect(carriesOverOnto(overdue, shift('b', '2027-01-04', '09:00', '17:00'))).toBe(true);
        expect(carriesOverOnto(overdue, shift('c', '2026-12-15', '09:00', '16:00'))).toBe(false);
        expect(carriesOverOnto({ ...overdue, status: 'done' }, shift('d', '2026-12-16', '09:00', '17:00'))).toBe(false);
    });
});

describe('ticking, lateness and clock-out', () => {
    const noon = { kind: 'timed' as const, status: 'pending', opens_local: '2026-12-17T11:30:00', due_local: '2026-12-17T12:00:00', overdue_local: '2026-12-17T12:15:00' };

    it('can be ticked from 30 minutes before, and any time after', () => {
        expect(canTickNow(noon, '2026-12-17T11:29:00')).toBe(false);
        expect(canTickNow(noon, '2026-12-17T11:30:00')).toBe(true);
        expect(canTickNow(noon, '2026-12-17T15:00:00')).toBe(true);
    });

    it('states: upcoming → open → overdue at due + 15 min; done and answered win', () => {
        expect(shopTaskState(noon, '2026-12-17T11:00:00')).toBe('upcoming');
        expect(shopTaskState(noon, '2026-12-17T12:14:00')).toBe('open');
        expect(shopTaskState(noon, '2026-12-17T12:15:00')).toBe('overdue');
        expect(shopTaskState({ ...noon, status: 'done' }, '2026-12-17T15:00:00')).toBe('done');
        expect(shopTaskState({ ...noon, status: 'not_done', reason: 'Fridge broken' }, '2026-12-17T15:00:00')).toBe('answered');
        expect(shopTaskState({ ...noon, status: 'not_done', reason: '  ' }, '2026-12-17T15:00:00')).toBe('overdue');
        expect(shopTaskState({ ...noon, status: 'not_applicable' }, '2026-12-17T15:00:00')).toBe('answered');
    });

    it('a required timed task blocks clock-out only once overdue and unanswered', () => {
        const req = { ...noon, is_required: true };
        expect(blocksClockOut(req, '2026-12-17T11:45:00')).toBe(false); // not due yet: never blocks
        expect(blocksClockOut(req, '2026-12-17T12:14:00')).toBe(false); // within the grace
        expect(blocksClockOut(req, '2026-12-17T15:00:00')).toBe(true);  // 3 pm, not done
        expect(blocksClockOut({ ...req, status: 'done' }, '2026-12-17T15:00:00')).toBe(false);
        expect(blocksClockOut({ ...req, status: 'not_done', reason: 'Fridge broken' }, '2026-12-17T15:00:00')).toBe(false);
        expect(blocksClockOut({ ...req, is_required: false }, '2026-12-17T15:00:00')).toBe(false);
    });

    it('a monthly task never blocks clock-out, even overdue', () => {
        const month = { kind: 'monthly' as const, status: 'pending', is_required: true, opens_local: '2026-12-01T00:00:00', due_local: '2026-12-15T17:00:00', overdue_local: '2026-12-15T17:00:00' };
        expect(blocksClockOut(month, '2026-12-20T09:00:00')).toBe(false);
    });

    it('more than an hour late needs a reason (timed only)', () => {
        expect(needsLateReason(noon, '2026-12-17T12:59:00')).toBe(false);
        expect(needsLateReason(noon, '2026-12-17T13:00:00')).toBe(false); // exactly 60
        expect(needsLateReason(noon, '2026-12-17T13:01:00')).toBe(true);
        expect(needsLateReason({ kind: 'monthly', due_local: noon.due_local }, '2026-12-20T13:01:00')).toBe(false);
    });

    it('describes lateness', () => {
        expect(minutesLate(noon.due_local, '2026-12-17T11:50:00')).toBe(0);
        expect(describeLateness(noon.due_local, '2026-12-17T11:50:00')).toBe('on time');
        expect(describeLateness(noon.due_local, '2026-12-17T12:09:00')).toBe('9 min late');
        expect(describeLateness(noon.due_local, '2026-12-17T15:02:00')).toBe('3 h 2 min late');
        expect(describeLateness(noon.due_local, '2026-12-17T15:00:00')).toBe('3 h late');
    });

    it('local arithmetic crosses midnight and month ends', () => {
        expect(addMinutesLocal('2026-12-31T23:50:00', 15)).toBe('2027-01-01T00:05:00');
        expect(addMinutesLocal('2026-12-01T00:10:00', -30)).toBe('2026-11-30T23:40:00');
    });
});

import { coverageGaps } from '@/lib/scheduled-tasks';

describe('coverage warning', () => {
    const due = parseDueTimes([{ type: 'shift_start' }, { type: 'clock', time: '12:00' }, { type: 'clock', time: '02:00' }]);
    it('flags a clock time nobody is rostered for, on days the shop is open', () => {
        const shifts = [
            shift('a', '2026-12-20', '07:00', '11:30'),               // Sun: nobody at 12:00 or 02:00
            shift('b', '2026-12-21', '09:00', '17:00'),               // Mon: noon covered
            shift('n', '2026-12-21', '22:00', '06:00'),               // Mon night covers Tue 02:00
        ];
        expect(coverageGaps(due, ['2026-12-19', '2026-12-20', '2026-12-21', '2026-12-22'], shifts)).toEqual([
            { date: '2026-12-20', time: '02:00' },
            { date: '2026-12-20', time: '12:00' },
            { date: '2026-12-21', time: '02:00' },
        ]);
    });
});
