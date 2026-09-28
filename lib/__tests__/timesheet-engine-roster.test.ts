import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * ROSTER_AUDIT 5.1 / 5.2 — what the timesheet engine reads from the roster.
 *
 *  5.1 Published shifts only, and ALL of a day's published shifts: rostered
 *      time is their sum, each clock-in is matched to its own shift, and a day
 *      is "Absent" only when nothing at all was clocked.
 *  5.2 Staff deactivated during the period still get timesheets for the days
 *      they worked, up to their deactivation.
 *
 * Same fixture style as timesheet-engine.test.ts. Sydney is UTC+10 in August.
 */

type Result = { data?: any; error?: any };

const calls: Array<{ table: string; method: string; args: unknown[] }> = [];

function makeQuery(table: string, result: Result) {
    const rec = (method: string) => (...args: unknown[]) => { calls.push({ table, method, args }); return q; };
    const q: any = {
        select: rec('select'),
        eq: rec('eq'),
        gte: rec('gte'),
        lte: rec('lte'),
        filter: rec('filter'),
        not: rec('not'),
        in: rec('in'),
        order: rec('order'),
        range: (from: number, to: number) => {
            const all = result.data;
            if (result.error || !Array.isArray(all)) return Promise.resolve(result);
            return Promise.resolve({ data: all.slice(from, to + 1), error: null });
        },
        single: () => Promise.resolve(result),
        maybeSingle: () => Promise.resolve(result),
        then: (res: any, rej: any) => Promise.resolve(result).then(res, rej),
    };
    return q;
}

let tables: Record<string, Result> = {};

vi.mock('@/lib/supabase/server', () => ({
    createClient: async () => ({
        from: (t: string) => makeQuery(t, tables[t] ?? { data: [], error: null }),
    }),
}));

import { generateTimesheets, assignSessionsToShifts } from '@/lib/timesheet-engine';

const EMPLOYEE = {
    employee_id: 'EMP001',
    business_id: 'biz-1',
    status: 'active',
    end_date: null as string | null,
    Business: { timezone: 'Australia/Sydney' },
    EmployeeRateHistory: [{
        weekday_rate: 30,
        saturday_multiplier: 1.25,
        sunday_multiplier: 1.5,
        public_holiday_multiplier: 2.5,
        evening_rate: null,
        evening_start_time: null,
        evening_end_time: null,
    }],
};

const log = (event_type: string, timestamp: string, employee_id = 'EMP001') => ({
    log_id: `${event_type}-${timestamp}`,
    employee_id,
    business_id: 'biz-1',
    event_type,
    timestamp,
});

const shift = (id: string, start: string, end: string, over: Record<string, unknown> = {}) => ({
    shift_id: id,
    employee_id: 'EMP001',
    business_id: 'biz-1',
    shift_date: start.slice(0, 10),
    start_time: start,
    end_time: end,
    shift_type: 'morning',
    shift_status: 'published',
    ...over,
});

beforeEach(() => {
    calls.length = 0;
    tables = {
        Employee: { data: [EMPLOYEE], error: null },
        AttendanceLog: { data: [], error: null },
        Shift: { data: [], error: null },
        PublicHoliday: { data: [], error: null },
        LeaveRequest: { data: [], error: null },
    };
});

describe('5.1 — published shifts only', () => {
    it('asks the database for published shifts', async () => {
        await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');
        expect(calls).toContainEqual({ table: 'Shift', method: 'eq', args: ['shift_status', 'published'] });
    });

    it('ignores a draft shift: no Absent row and no rostered hours', async () => {
        tables.Shift = { data: [shift('d1', '2026-08-06T07:00:00', '2026-08-06T15:00:00', { shift_status: 'draft' })], error: null };
        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');
        expect(results).toHaveLength(0);
    });

    it('treats work on a draft-only day as unscheduled', async () => {
        tables.Shift = { data: [shift('d1', '2026-08-06T07:00:00', '2026-08-06T15:00:00', { shift_status: 'draft' })], error: null };
        tables.AttendanceLog = {
            data: [log('CLOCK_IN', '2026-08-05T21:00:00Z'), log('CLOCK_OUT', '2026-08-06T05:00:00Z')],
            error: null,
        };
        const [ts] = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');
        expect(ts.rostered_hours).toBe(0);
        expect(ts.flags).toContain('Unscheduled Work');
    });
});

describe('5.1 — the simple one-shift day is unchanged', () => {
    it('snaps, prices and records exactly as before', async () => {
        tables.Shift = { data: [shift('s1', '2026-08-06T07:00:00', '2026-08-06T15:00:00')], error: null };
        tables.AttendanceLog = {
            data: [log('CLOCK_IN', '2026-08-05T21:04:00Z'), log('CLOCK_OUT', '2026-08-06T05:03:00Z')],
            error: null,
        };
        const [ts] = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');
        expect(ts.actual_start).toBe('07:00:00');
        expect(ts.actual_end).toBe('15:00:00');
        expect(ts.actual_hours).toBe(8);
        expect(ts.rostered_hours).toBe(8);
        expect(ts.gross_pay).toBe(240);
        expect(ts.flags).toBe('');
        expect(ts.notes).toBe('System: Auto-generated from Roster');
    });

    it('a clock-in far from the only shift still belongs to it', async () => {
        tables.Shift = { data: [shift('s1', '2026-08-06T07:00:00', '2026-08-06T15:00:00')], error: null };
        tables.AttendanceLog = {
            data: [log('CLOCK_IN', '2026-08-06T06:00:00Z'), log('CLOCK_OUT', '2026-08-06T08:00:00Z')], // 16:00–18:00
            error: null,
        };
        const [ts] = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');
        expect(ts.flags).toContain('Late Clock-in');
        expect(ts.flags).not.toContain('Missed Rostered Shift');
        expect(ts.actual_hours).toBe(2);
    });
});

describe('5.1 — split shifts', () => {
    // 07:00–11:00 and 17:00–21:00 Sydney = 21:00Z(-1)–01:00Z and 07:00Z–11:00Z.
    const SPLIT = [
        shift('am', '2026-08-06T07:00:00', '2026-08-06T11:00:00'),
        shift('pm', '2026-08-06T17:00:00', '2026-08-06T21:00:00', { shift_type: 'evening' }),
    ];

    it('rosters the SUM of both shifts, so the second half is not "over roster"', async () => {
        tables.Shift = { data: SPLIT, error: null };
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-05T21:00:00Z'), log('CLOCK_OUT', '2026-08-06T01:00:00Z'),
                log('CLOCK_IN', '2026-08-06T07:00:00Z'), log('CLOCK_OUT', '2026-08-06T11:00:00Z'),
            ],
            error: null,
        };
        const [ts] = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');
        expect(ts.rostered_hours).toBe(8);
        expect(ts.actual_hours).toBe(8);
        expect(ts.overtime_hours).toBe(0);
        expect(ts.flags).not.toContain('Over Rostered Hours');
        expect(ts.rostered_start).toBe('07:00:00');
        expect(ts.rostered_end).toBe('21:00:00');
        expect(ts.gross_pay).toBe(240);
    });

    it('snaps each clock-in to ITS OWN shift, not to the first shift of the day', async () => {
        tables.Shift = { data: SPLIT, error: null };
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-05T21:03:00Z'), log('CLOCK_OUT', '2026-08-06T01:02:00Z'),
                // 17:05 in, 20:58 out — inside grace of the EVENING shift.
                log('CLOCK_IN', '2026-08-06T07:05:00Z'), log('CLOCK_OUT', '2026-08-06T10:58:00Z'),
            ],
            error: null,
        };
        const [ts] = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');
        expect(ts.actual_hours).toBe(8);
        expect(ts.flags).not.toContain('Late Clock-in');
        expect(ts.flags).not.toContain('Early Clock-out');
    });

    it('is not Absent when only one of the two shifts was worked — it flags the missed one', async () => {
        tables.Shift = { data: SPLIT, error: null };
        tables.AttendanceLog = {
            data: [log('CLOCK_IN', '2026-08-05T21:00:00Z'), log('CLOCK_OUT', '2026-08-06T01:00:00Z')],
            error: null,
        };
        const [ts] = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');
        expect(ts.flags).not.toContain('Absent');
        expect(ts.flags).toContain('Missed Rostered Shift');
        expect(ts.actual_hours).toBe(4);
        expect(ts.rostered_hours).toBe(8);
    });

    it('is Absent only when neither shift has any attendance', async () => {
        tables.Shift = { data: SPLIT, error: null };
        const [ts] = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');
        expect(ts.flags).toBe('Absent');
        expect(ts.rostered_hours).toBe(8);
        expect(ts.gross_pay).toBe(0);
    });

    it('auto-fills a forgotten clock-out on the evening half at THAT shift\'s end', async () => {
        tables.Shift = { data: SPLIT, error: null };
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-05T21:00:00Z'), log('CLOCK_OUT', '2026-08-06T01:00:00Z'),
                log('CLOCK_IN', '2026-08-06T07:00:00Z'), // no clock-out
            ],
            error: null,
        };
        const [ts] = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');
        expect(ts.flags).toContain('Auto-filled Clock-out');
        expect(ts.actual_hours).toBe(8);
        expect(ts.actual_end).toBe('21:00:00');
    });

    it('auto-approves a split day only when both halves match', async () => {
        tables.Business = { data: { timesheet_auto_approve: true }, error: null };
        tables.Shift = { data: SPLIT, error: null };
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-05T21:00:00Z'), log('CLOCK_OUT', '2026-08-06T01:00:00Z'),
                log('CLOCK_IN', '2026-08-06T07:00:00Z'), log('CLOCK_OUT', '2026-08-06T11:00:00Z'),
            ],
            error: null,
        };
        const [both] = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');
        expect(both.status).toBe('approved');

        tables.AttendanceLog = {
            data: [log('CLOCK_IN', '2026-08-05T21:00:00Z'), log('CLOCK_OUT', '2026-08-06T01:00:00Z')],
            error: null,
        };
        const [half] = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');
        expect(half.status).toBe('pending');
    });
});

describe('5.1 — overnight shifts use their real end timestamp', () => {
    it('rosters 22:00–06:00 as 8 hours and snaps the next-morning clock-out', async () => {
        tables.Shift = { data: [shift('n1', '2026-08-06T22:00:00', '2026-08-07T06:00:00', { shift_type: 'night' })], error: null };
        tables.AttendanceLog = {
            data: [log('CLOCK_IN', '2026-08-06T12:00:00Z'), log('CLOCK_OUT', '2026-08-06T20:02:00Z')],
            error: null,
        };
        const [ts] = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');
        expect(ts.rostered_hours).toBe(8);
        expect(ts.actual_hours).toBe(8);
        expect(ts.rostered_end).toBe('06:00:00');
        expect(ts.flags).not.toContain('Early Clock-out');
    });

    it('reads a legacy overnight row stored with its end on the START date as overnight', async () => {
        // ROSTER_AUDIT 2.1 wrote these: 22:00 → "same day" 06:00.
        tables.Shift = { data: [shift('n1', '2026-08-06T22:00:00', '2026-08-06T06:00:00', { shift_type: 'night' })], error: null };
        const [ts] = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');
        expect(ts.flags).toBe('Absent');
        expect(ts.rostered_hours).toBe(8);
    });
});

describe('5.2 — deactivated staff', () => {
    const LEFT = { ...EMPLOYEE, status: 'inactive', end_date: '2026-08-07' };

    it('loads inactive as well as active employees', async () => {
        await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');
        expect(calls).toContainEqual({ table: 'Employee', method: 'in', args: ['status', ['active', 'inactive']] });
    });

    it('generates the days they worked up to their deactivation', async () => {
        tables.Employee = { data: [LEFT], error: null };
        tables.Shift = { data: [shift('s1', '2026-08-06T07:00:00', '2026-08-06T15:00:00')], error: null };
        tables.AttendanceLog = {
            data: [log('CLOCK_IN', '2026-08-05T21:00:00Z'), log('CLOCK_OUT', '2026-08-06T05:00:00Z')],
            error: null,
        };
        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');
        expect(results).toHaveLength(1);
        expect(results[0].actual_hours).toBe(8);
        expect(results[0].gross_pay).toBe(240);
    });

    it('never generates a day after the deactivation date', async () => {
        tables.Employee = { data: [LEFT], error: null };
        tables.AttendanceLog = {
            data: [log('CLOCK_IN', '2026-08-07T21:00:00Z'), log('CLOCK_OUT', '2026-08-08T05:00:00Z')], // 8 Aug local
            error: null,
        };
        const results = await generateTimesheets('biz-1', '2026-08-08', '2026-08-08');
        expect(results).toHaveLength(0);
    });

    it('does not turn a shift still assigned to a leaver into an Absent row', async () => {
        tables.Employee = { data: [{ ...LEFT, end_date: null }], error: null };
        tables.Shift = { data: [shift('s1', '2026-08-06T07:00:00', '2026-08-06T15:00:00')], error: null };
        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');
        expect(results).toHaveLength(0);
    });

    it('skips someone deactivated before the range starts', async () => {
        tables.Employee = { data: [{ ...LEFT, end_date: '2026-08-01' }], error: null };
        tables.AttendanceLog = {
            data: [log('CLOCK_IN', '2026-08-05T21:00:00Z'), log('CLOCK_OUT', '2026-08-06T05:00:00Z')],
            error: null,
        };
        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');
        expect(results).toHaveLength(0);
    });
});

describe('assignSessionsToShifts', () => {
    const at = (h: number) => new Date(Date.UTC(2026, 7, 6, h));
    const W = [{ start: at(7), end: at(11) }, { start: at(17), end: at(21) }];

    it('puts every session on the only shift', () => {
        expect(assignSessionsToShifts([{ in: at(1), out: at(2) }], [W[0]])).toEqual([[0]]);
    });

    it('matches by overlap, then by nearest', () => {
        const out = assignSessionsToShifts(
            [{ in: at(6), out: at(10) }, { in: at(13), out: at(15) }, { in: at(16), out: at(20) }],
            W
        );
        // 13–15 is 2h from the morning shift and 2h from the evening one: first wins.
        expect(out).toEqual([[0, 1], [2]]);
    });

    it('places a dangling clock-in inside the shift that contains it', () => {
        expect(assignSessionsToShifts([{ in: at(18), out: null }], W)).toEqual([[], [0]]);
    });
});
