import { describe, it, expect } from 'vitest';
import {
    buildEmployeeRoster,
    datesBetween,
    pairSessions,
    validateRange,
    MAX_RANGE_DAYS,
    type RosterShiftRow,
} from '@/lib/employee-roster';

/**
 * Sydney is UTC+10 in late September (AEST, before daylight saving starts on
 * the first Sunday of October). A 9:00 local clock-in is 23:00Z the day before.
 */
const TZ = 'Australia/Sydney';
const at = (localDate: string, hhmm: string) => {
    const [h, m] = hhmm.split(':').map(Number);
    return new Date(Date.UTC(
        Number(localDate.slice(0, 4)), Number(localDate.slice(5, 7)) - 1, Number(localDate.slice(8, 10)), h - 10, m
    )).toISOString();
};

const shift = (date: string, start: string, end: string, extra: Partial<RosterShiftRow> = {}): RosterShiftRow => ({
    shift_id: `s-${date}-${start}`,
    shift_date: `${date}T00:00:00`,
    start_time: `${date}T${start}:00`,
    end_time: `${date}T${end}:00`,
    shift_type: 'MORNING',
    shift_status: 'published',
    ShiftChecklistItem: [],
    ...extra,
});

const build = (shifts: RosterShiftRow[], logs: { event_type: string; timestamp: string }[], nowLocal = '2026-09-30T12:00') =>
    buildEmployeeRoster({ from: '2026-09-21', to: '2026-09-27', shifts, logs, timezone: TZ, nowLocal });

describe('pairSessions — local time, not UTC', () => {
    it('turns instants into the venue\'s wall-clock time', () => {
        const [s] = pairSessions([
            { event_type: 'CLOCK_IN', timestamp: at('2026-09-22', '09:03') },
            { event_type: 'CLOCK_OUT', timestamp: at('2026-09-22', '17:00') },
        ], TZ);
        expect(s).toEqual({ clock_in: '2026-09-22T09:03', clock_out: '2026-09-22T17:00', worked_minutes: 477 });
    });

    it('keeps a session with no clock-out, unfinished', () => {
        const sessions = pairSessions([{ event_type: 'CLOCK_IN', timestamp: at('2026-09-22', '09:00') }], TZ);
        expect(sessions).toEqual([{ clock_in: '2026-09-22T09:00', clock_out: null, worked_minutes: null }]);
    });
});

describe('buildEmployeeRoster — matching shifts to what was clocked', () => {
    it('on time within the grace period; late after it', () => {
        const r = build(
            [shift('2026-09-22', '09:00', '17:00'), shift('2026-09-23', '09:00', '17:00')],
            [
                { event_type: 'CLOCK_IN', timestamp: at('2026-09-22', '09:04') },
                { event_type: 'CLOCK_OUT', timestamp: at('2026-09-22', '17:00') },
                { event_type: 'CLOCK_IN', timestamp: at('2026-09-23', '09:20') },
                { event_type: 'CLOCK_OUT', timestamp: at('2026-09-23', '17:00') },
            ]
        );
        const [mon, tue] = [r.days[1].shifts[0], r.days[2].shifts[0]];
        expect(mon.attendance.state).toBe('on_time');
        expect(tue.attendance).toMatchObject({ state: 'late', late_minutes: 20 });
        expect(r.summary).toMatchObject({ shifts: 2, late: 1, absent: 0, rostered_minutes: 960 });
    });

    it('absent once a published shift is over with no clock-in; upcoming before it starts', () => {
        const r = build(
            [shift('2026-09-22', '09:00', '17:00'), shift('2026-09-27', '09:00', '17:00')],
            [],
            '2026-09-24T12:00'
        );
        expect(r.days[1].shifts[0].attendance.state).toBe('absent');
        expect(r.days[6].shifts[0].attendance.state).toBe('upcoming');
        expect(r.summary.absent).toBe(1);
    });

    it('a draft shift is never absent — nobody was told to come', () => {
        const r = build([shift('2026-09-22', '09:00', '17:00', { shift_status: 'draft' })], []);
        expect(r.days[1].shifts[0].attendance.state).toBe('draft');
        expect(r.summary).toMatchObject({ shifts: 0, absent: 0 });
    });

    it('still clocked in reads as working, with the lateness kept', () => {
        const r = build(
            [shift('2026-09-24', '09:00', '17:00')],
            [{ event_type: 'CLOCK_IN', timestamp: at('2026-09-24', '09:30') }],
            '2026-09-24T12:00'
        );
        expect(r.days[3].shifts[0].attendance).toMatchObject({ state: 'working', late_minutes: 30 });
    });

    it('a clock-out that never happened, days later, is not "working"', () => {
        const r = build(
            [shift('2026-09-22', '09:00', '17:00')],
            [{ event_type: 'CLOCK_IN', timestamp: at('2026-09-22', '09:00') }],
            '2026-09-24T12:00'
        );
        expect(r.days[1].shifts[0].attendance.state).toBe('no_clock_out');
    });

    it('a clock-in hours early on the same day still belongs to the shift — the real 4 Sep case', () => {
        // Rostered 23:00–23:30, clocked in at 20:18, never clocked out. This read
        // as "Absent" plus "Worked without a shift"; it is one shift, no clock-out.
        const r = buildEmployeeRoster({
            from: '2026-09-01', to: '2026-09-07', timezone: TZ, nowLocal: '2026-09-24T12:00',
            shifts: [shift('2026-09-04', '23:00', '23:30')],
            logs: [{ event_type: 'CLOCK_IN', timestamp: at('2026-09-04', '20:18') }],
        });
        const day = r.days.find((d) => d.date === '2026-09-04')!;
        expect(day.shifts[0].attendance.state).toBe('no_clock_out');
        expect(day.shifts[0].attendance.session?.clock_in).toBe('2026-09-04T20:18');
        expect(day.unscheduled).toHaveLength(0);
        expect(r.summary.absent).toBe(0);
    });

    it('a double shift gets two sessions, not the same one twice', () => {
        const r = build(
            [shift('2026-09-22', '07:00', '11:00'), shift('2026-09-22', '17:00', '22:00')],
            [
                { event_type: 'CLOCK_IN', timestamp: at('2026-09-22', '07:00') },
                { event_type: 'CLOCK_OUT', timestamp: at('2026-09-22', '11:00') },
                { event_type: 'CLOCK_IN', timestamp: at('2026-09-22', '17:02') },
                { event_type: 'CLOCK_OUT', timestamp: at('2026-09-22', '22:00') },
            ]
        );
        const [a, b] = r.days[1].shifts;
        expect(a.attendance.session?.clock_in).toBe('2026-09-22T07:00');
        expect(b.attendance.session?.clock_in).toBe('2026-09-22T17:02');
        expect(r.summary.worked_minutes).toBe(240 + 298);
    });

    it('work with no shift shows up as unscheduled, not lost', () => {
        const r = build([], [
            { event_type: 'CLOCK_IN', timestamp: at('2026-09-25', '10:00') },
            { event_type: 'CLOCK_OUT', timestamp: at('2026-09-25', '12:00') },
        ]);
        expect(r.days[4].unscheduled).toHaveLength(1);
        expect(r.summary.worked_minutes).toBe(120);
    });

    it('returns every day of the range, including empty ones', () => {
        expect(build([], []).days.map((d) => d.date)).toEqual(datesBetween('2026-09-21', '2026-09-27'));
    });
});

describe('validateRange — the pagination guard', () => {
    it('accepts a month and refuses more than the cap', () => {
        expect(validateRange('2026-09-01', '2026-09-30')).toBeNull();
        expect(validateRange('2026-01-01', '2026-12-31')).toMatch(String(MAX_RANGE_DAYS));
    });

    it('refuses a missing, malformed or backwards range', () => {
        expect(validateRange(null, '2026-09-30')).not.toBeNull();
        expect(validateRange('24/09/2026', '2026-09-30')).not.toBeNull();
        expect(validateRange('2026-09-30', '2026-09-01')).not.toBeNull();
    });
});
