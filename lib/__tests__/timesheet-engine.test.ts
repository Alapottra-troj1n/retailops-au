import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Tests for generateTimesheets (plan 4.2).
 *
 * The engine reconciles UTC attendance timestamps against business-local shift
 * dates. It previously derived the day from the raw UTC string
 * (`timestamp.split('T')[0]`), so for any Australian business a morning shift
 * landed on the PREVIOUS day — producing an 'Absent' timesheet for the real
 * shift plus an 'Unscheduled Work' one the day before.
 *
 * The vitest runner pins TZ=UTC, which is also what Vercel hosts run. That is
 * deliberate: it is the configuration where server-local time leakage shows up.
 */

type Result = { data?: any; error?: any };

function makeQuery(result: Result) {
    const q: any = {
        select: () => q,
        eq: () => q,
        gte: () => q,
        lte: () => q,
        filter: () => q,
        not: () => q,
        in: () => q,
        order: () => q,
        single: () => Promise.resolve(result),
        maybeSingle: () => Promise.resolve(result),
        then: (res: any, rej: any) => Promise.resolve(result).then(res, rej),
    };
    return q;
}

let tables: Record<string, Result> = {};

vi.mock('@/lib/supabase/server', () => ({
    createClient: async () => ({
        from: (t: string) => makeQuery(tables[t] ?? { data: [], error: null }),
    }),
}));

import { generateTimesheets } from '@/lib/timesheet-engine';

const SYD = 'Australia/Sydney';

const EMPLOYEE = {
    employee_id: 'EMP001',
    business_id: 'biz-1',
    Business: { timezone: SYD },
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

const log = (event_type: string, timestamp: string) => ({
    log_id: `${event_type}-${timestamp}`,
    employee_id: 'EMP001',
    business_id: 'biz-1',
    event_type,
    timestamp,
});

beforeEach(() => {
    tables = {
        Employee: { data: [EMPLOYEE], error: null },
        AttendanceLog: { data: [], error: null },
        Shift: { data: [], error: null },
        PublicHoliday: { data: [], error: null },
        LeaveRequest: { data: [], error: null },
    };
});

describe('4.2 — day boundaries follow the business timezone', () => {
    it('matches a 7am Sydney shift to its own local date, not the UTC date', async () => {
        // 07:00 and 15:00 Sydney on 6 Aug 2026 (AEST, UTC+10) are 5 Aug in UTC.
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-05T21:00:00Z'),
                log('CLOCK_OUT', '2026-08-06T05:00:00Z'),
            ],
            error: null,
        };
        tables.Shift = {
            data: [{
                shift_id: 's1',
                employee_id: 'EMP001',
                business_id: 'biz-1',
                shift_date: '2026-08-06',
                start_time: '2026-08-05T21:00:00Z',
                end_time: '2026-08-06T05:00:00Z',
                shift_type: 'morning',
            }],
            error: null,
        };

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results).toHaveLength(1);
        const ts = results[0];
        expect(ts.date).toBe('2026-08-06');
        expect(ts.actual_hours).toBe(8);
        // Regression guards: the old behaviour produced exactly these.
        expect(ts.flags).not.toContain('Absent');
        expect(ts.flags).not.toContain('Unscheduled Work');
    });

    it('does not emit a phantom Unscheduled Work row on the preceding day', async () => {
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-05T21:00:00Z'),
                log('CLOCK_OUT', '2026-08-06T05:00:00Z'),
            ],
            error: null,
        };
        tables.Shift = {
            data: [{
                shift_id: 's1',
                employee_id: 'EMP001',
                business_id: 'biz-1',
                shift_date: '2026-08-06',
                start_time: '2026-08-05T21:00:00Z',
                end_time: '2026-08-06T05:00:00Z',
                shift_type: 'morning',
            }],
            error: null,
        };

        // Range spans the UTC day the logs would previously have been filed under.
        const results = await generateTimesheets('biz-1', '2026-08-05', '2026-08-06');

        expect(results.map(r => r.date)).toEqual(['2026-08-06']);
    });

    it('records times in business-local form, not the server timezone', async () => {
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-05T21:00:00Z'),
                log('CLOCK_OUT', '2026-08-06T05:00:00Z'),
            ],
            error: null,
        };

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results).toHaveLength(1);
        // 21:00Z is 07:00 in Sydney. The old code stored "21:00:00".
        expect(results[0].actual_start).toBe('07:00:00');
        expect(results[0].actual_end).toBe('15:00:00');
    });

    it('flags a genuinely absent employee', async () => {
        tables.Shift = {
            data: [{
                shift_id: 's1',
                employee_id: 'EMP001',
                business_id: 'biz-1',
                shift_date: '2026-08-06',
                start_time: '2026-08-05T21:00:00Z',
                end_time: '2026-08-06T05:00:00Z',
                shift_type: 'morning',
            }],
            error: null,
        };

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results).toHaveLength(1);
        expect(results[0].flags).toBe('Absent');
        expect(results[0].gross_pay).toBe(0);
    });

    it('assigns weekend penalty rates by local day, not UTC day', async () => {
        // 2026-08-08T22:00Z is Saturday in UTC but SUNDAY in Sydney.
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-08T22:00:00Z'),
                log('CLOCK_OUT', '2026-08-09T02:00:00Z'),
            ],
            error: null,
        };

        const results = await generateTimesheets('biz-1', '2026-08-09', '2026-08-09');

        expect(results).toHaveLength(1);
        expect(results[0].rate_type).toBe('sunday');
        // 4h * $30 * 1.5
        expect(results[0].gross_pay).toBe(180);
    });
});
