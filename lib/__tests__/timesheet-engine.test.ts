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

/** Every `.range(from, to)` the engine issued, so pagination can be asserted. */
let rangeCalls: Array<{ table: string; from: number; to: number }> = [];

function makeQuery(table: string, result: Result) {
    const q: any = {
        select: () => q,
        eq: () => q,
        gte: () => q,
        lte: () => q,
        filter: () => q,
        not: () => q,
        in: () => q,
        order: () => q,
        /**
         * Slices the fixture the way PostgREST would. Fixtures under a page long
         * are returned whole on the first call, so existing tests are unaffected.
         */
        range: (from: number, to: number) => {
            rangeCalls.push({ table, from, to });
            const all = Array.isArray(result.data) ? result.data : result.data;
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
    rangeCalls = [];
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

/**
 * Phase 7 — roster times are NAIVE BUSINESS-LOCAL strings.
 *
 * The fixtures above use `…Z`, which is not what the application writes.
 * `app/owner/roster/page.tsx:2233` builds the value as:
 *
 *     start_time: `${selectedDate}T${formattedStart}:00`     // "2026-08-06T07:00:00"
 *
 * — no offset, no `Z`. `new Date()` therefore reads it in the SERVER's zone, so
 * on a UTC host a 07:00 Sydney roster start becomes 07:00Z, ten hours away from
 * the 21:00Z instant the employee actually clocked in at.
 *
 * The `Z` in the older fixtures is exactly why the Batch 6 timezone pass did not
 * surface this. The tests below use the production format.
 */
describe('7.1 — roster times are read in the business timezone', () => {
    /** Sydney is UTC+10 in August (AEST, no DST). 07:00 local = 21:00Z the day before. */
    const NAIVE_SHIFT = {
        shift_id: 's1',
        employee_id: 'EMP001',
        business_id: 'biz-1',
        shift_date: '2026-08-06',
        start_time: '2026-08-06T07:00:00',
        end_time: '2026-08-06T15:00:00',
        shift_type: 'morning',
    };

    it('snaps an on-time clock-in to the roster instead of flagging it early', async () => {
        tables.Shift = { data: [NAIVE_SHIFT], error: null };
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-05T21:00:00Z'),   // exactly 07:00 Sydney
                log('CLOCK_OUT', '2026-08-06T05:00:00Z'),  // exactly 15:00 Sydney
            ],
            error: null,
        };

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results).toHaveLength(1);
        // Was: 'Early Clock-in, Did Overtime, …' on EVERY shift, because the
        // comparison was ten hours out.
        expect(results[0].flags).not.toContain('Early Clock-in');
        expect(results[0].flags).not.toContain('Late Clock-in');
        expect(results[0].actual_hours).toBe(8);
    });

    it('still flags a genuinely late clock-in', async () => {
        // The guard above must not be achieved by disabling the flag entirely.
        tables.Shift = { data: [NAIVE_SHIFT], error: null };
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-05T21:30:00Z'),   // 07:30 Sydney — 30 min late
                log('CLOCK_OUT', '2026-08-06T05:00:00Z'),
            ],
            error: null,
        };

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results[0].flags).toContain('Late Clock-in');
    });

    it('computes rostered hours from the roster, unaffected by the fix', async () => {
        tables.Shift = { data: [NAIVE_SHIFT], error: null };
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-05T21:00:00Z'),
                log('CLOCK_OUT', '2026-08-06T05:00:00Z'),
            ],
            error: null,
        };

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results[0].rostered_hours).toBe(8);
        expect(results[0].overtime_hours).toBe(0);
    });

    it('7.2 — auto-fills a forgotten clock-out at the ROSTER end, not ten hours past it', async () => {
        // The money bug. With no CLOCK_OUT the engine fills in `rosterEnd`. Read as
        // 15:00Z instead of 15:00 Sydney, the shift measured 21:00Z→15:00Z = 18h.
        // At $30/h that paid $540 for an 8-hour shift.
        tables.Shift = { data: [NAIVE_SHIFT], error: null };
        tables.AttendanceLog = {
            data: [log('CLOCK_IN', '2026-08-05T21:00:00Z')],
            error: null,
        };

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results).toHaveLength(1);
        expect(results[0].actual_hours).toBe(8);
        expect(results[0].gross_pay).toBe(240);
        expect(results[0].flags).toContain('Auto-filled Clock-out');
    });

    it('records roster times in business-local form on a worked timesheet', async () => {
        tables.Shift = { data: [NAIVE_SHIFT], error: null };
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-05T21:00:00Z'),
                log('CLOCK_OUT', '2026-08-06T05:00:00Z'),
            ],
            error: null,
        };

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results[0].rostered_start).toBe('07:00:00');
        expect(results[0].rostered_end).toBe('15:00:00');
    });

    it('7.3 — records roster times identically on an ABSENT timesheet', async () => {
        // These two branches disagreed: the absent path converted to business time
        // while the worked path used the server zone. Same column, two formats,
        // depending on whether the employee turned up.
        tables.Shift = { data: [NAIVE_SHIFT], error: null };

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results[0].flags).toBe('Absent');
        expect(results[0].rostered_start).toBe('07:00:00');
        expect(results[0].rostered_end).toBe('15:00:00');
    });

    it('7.6 — an approved leave day appears on the timesheet, at ZERO hours', async () => {
        // Superseded deliberately. `onLeave` used to be computed and then ignored,
        // so processDay returned null and anyone on leave had a BLANK DAY on the
        // one record they check to see the week is accounted for.
        //
        // The row must stay at zero hours and zero pay: leave is paid by the
        // payroll engine from LeaveRequest, never from a timesheet. Hours here
        // would pay the same leave twice.
        tables.LeaveRequest = {
            data: [{
                employee_id: 'EMP001',
                business_id: 'biz-1',
                status: 'approved',
                start_date: '2026-08-06',
                end_date: '2026-08-06',
                total_hours: 8,
                LeaveType: { name: 'Annual Leave' },
            }],
            error: null,
        };

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results).toHaveLength(1);
        expect(results[0].date).toBe('2026-08-06');
        expect(results[0].flags).toBe('On Leave');
        expect(results[0].actual_hours).toBe(0);
        expect(results[0].gross_pay).toBe(0);
        expect(results[0].overtime_hours).toBe(0);
        expect(results[0].notes).toContain('Annual Leave');
    });

    it('7.6 — leave does not override a day that was actually worked', async () => {
        // Someone recalled from leave, or leave logged over a day they came in.
        // The worked record wins; the leave row is only for days with nothing on
        // them.
        tables.LeaveRequest = {
            data: [{
                employee_id: 'EMP001',
                business_id: 'biz-1',
                status: 'approved',
                start_date: '2026-08-06',
                end_date: '2026-08-06',
                total_hours: 8,
                LeaveType: { name: 'Annual Leave' },
            }],
            error: null,
        };
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-05T21:00:00Z'),
                log('CLOCK_OUT', '2026-08-06T05:00:00Z'),
            ],
            error: null,
        };

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results).toHaveLength(1);
        expect(results[0].actual_hours).toBe(8);
        expect(results[0].flags).not.toContain('On Leave');
    });

    it('7.6 — falls back to a generic label when the leave type has no name', async () => {
        tables.LeaveRequest = {
            data: [{
                employee_id: 'EMP001',
                business_id: 'biz-1',
                status: 'approved',
                start_date: '2026-08-06',
                end_date: '2026-08-06',
                total_hours: 8,
            }],
            error: null,
        };

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results).toHaveLength(1);
        expect(results[0].flags).toBe('On Leave');
        expect(results[0].actual_hours).toBe(0);
    });

    it('9.2 — variance from the roster is not called "overtime"', async () => {
        // `overtime_hours` is `actual - rostered` and is paid at ordinary rates.
        // Labelling it Overtime invites reading it as an award entitlement.
        tables.Shift = {
            data: [{
                shift_id: 's1',
                employee_id: 'EMP001',
                business_id: 'biz-1',
                shift_date: '2026-08-06',
                start_time: '2026-08-06T07:00:00',
                end_time: '2026-08-06T13:00:00',   // rostered 6h
                shift_type: 'morning',
            }],
            error: null,
        };
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-05T21:00:00Z'),   // 07:00
                log('CLOCK_OUT', '2026-08-06T05:00:00Z'),  // 15:00 — worked 8h
            ],
            error: null,
        };

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results[0].overtime_hours).toBe(2);
        expect(results[0].flags).toContain('Over Rostered Hours');
        expect(results[0].flags).toContain('2h Over Roster');
        expect(results[0].flags).not.toContain('Overtime');
    });

    it('still reads a legacy offset-bearing roster time correctly', async () => {
        // `copy-shifts` rebuilds start_time from the stored value, so rows carrying
        // an explicit offset exist. Those are already absolute and must NOT be
        // re-interpreted as local.
        tables.Shift = {
            data: [{ ...NAIVE_SHIFT, start_time: '2026-08-05T21:00:00Z', end_time: '2026-08-06T05:00:00Z' }],
            error: null,
        };
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-05T21:00:00Z'),
                log('CLOCK_OUT', '2026-08-06T05:00:00Z'),
            ],
            error: null,
        };

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results[0].flags).not.toContain('Early Clock-in');
        expect(results[0].actual_hours).toBe(8);
    });
});

/**
 * 7.4 — PostgREST returns at most 1000 rows per request regardless of `.limit()`.
 *
 * Every fetch here was an unpaginated `.select('*')`, so a busy fortnight lost
 * everything past row 1000 — including clock-outs. A missing clock-out reads as
 * an unfinished shift, so the failure mode is UNDERPAYMENT with nothing reported.
 */
describe('7.4 — reads are paginated past the 1000-row cap', () => {
    it('keeps requesting pages while a full page comes back', async () => {
        // 1200 events: two full days for 150 staff. One page would drop 200.
        const many: any[] = [];
        for (let i = 0; i < 1200; i++) {
            many.push(log('CLOCK_IN', `2026-08-05T21:00:00Z`));
        }
        tables.AttendanceLog = { data: many, error: null };

        await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        const logPages = rangeCalls.filter(r => r.table === 'AttendanceLog');
        expect(logPages.length).toBeGreaterThanOrEqual(2);
        expect(logPages[0]).toMatchObject({ from: 0, to: 999 });
        expect(logPages[1]).toMatchObject({ from: 1000, to: 1999 });
    });

    it('stops after one page when the result is short', async () => {
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-05T21:00:00Z'),
                log('CLOCK_OUT', '2026-08-06T05:00:00Z'),
            ],
            error: null,
        };

        await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(rangeCalls.filter(r => r.table === 'AttendanceLog')).toHaveLength(1);
    });
});

describe('7.5 — read failures are reported, not silently treated as "no data"', () => {
    it('throws when the attendance fetch fails', async () => {
        // Previously the destructured `data` was simply undefined and the engine
        // carried on, producing a short but entirely plausible-looking payroll.
        tables.AttendanceLog = { data: null, error: { message: 'connection reset' } };

        await expect(
            generateTimesheets('biz-1', '2026-08-06', '2026-08-06')
        ).rejects.toThrow(/attendance logs.*connection reset/i);
    });

    it('throws when the roster fetch fails', async () => {
        tables.Shift = { data: null, error: { message: 'timeout' } };

        await expect(
            generateTimesheets('biz-1', '2026-08-06', '2026-08-06')
        ).rejects.toThrow(/roster shifts.*timeout/i);
    });
});

/**
 * 7.7 — the pay rate must be the one in force on the day being generated.
 *
 * Was `EmployeeRateHistory?.[0]` with no ordering clause, so after any pay rise
 * the row chosen was whatever the database returned first.
 */
describe('7.7 — rate history is resolved by effective date', () => {
    const rate = (weekday_rate: number, effective_from: string, effective_to: string | null) => ({
        weekday_rate,
        saturday_multiplier: 1.25,
        sunday_multiplier: 1.5,
        public_holiday_multiplier: 2.5,
        evening_rate: null,
        evening_start_time: null,
        evening_end_time: null,
        effective_from,
        effective_to,
    });

    const workedEightHours = () => {
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-05T21:00:00Z'),
                log('CLOCK_OUT', '2026-08-06T05:00:00Z'),
            ],
            error: null,
        };
    };

    it('uses the current rate, not the first row returned', async () => {
        // Old rate listed first — exactly the ordering that produced silent underpay.
        tables.Employee = {
            data: [{
                ...EMPLOYEE,
                EmployeeRateHistory: [
                    rate(25, '2024-01-01', '2026-06-30'),
                    rate(30, '2026-07-01', null),
                ],
            }],
            error: null,
        };
        workedEightHours();

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results[0].hourly_rate).toBe(30);
        expect(results[0].gross_pay).toBe(240);
    });

    it('uses the historic rate when regenerating an older period', async () => {
        // Backdated corrections must pay what the employee was on AT THE TIME.
        tables.Employee = {
            data: [{
                ...EMPLOYEE,
                EmployeeRateHistory: [
                    rate(30, '2026-07-01', null),
                    rate(25, '2024-01-01', '2026-06-30'),
                ],
            }],
            error: null,
        };
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-06-14T21:00:00Z'),
                log('CLOCK_OUT', '2026-06-15T05:00:00Z'),
            ],
            error: null,
        };

        const results = await generateTimesheets('biz-1', '2026-06-15', '2026-06-15');

        expect(results[0].hourly_rate).toBe(25);
        expect(results[0].gross_pay).toBe(200);
    });

    it('falls back to the earliest rate and flags a date no row covers', async () => {
        tables.Employee = {
            data: [{ ...EMPLOYEE, EmployeeRateHistory: [rate(30, '2027-01-01', null)] }],
            error: null,
        };
        workedEightHours();

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results[0].hourly_rate).toBe(30);
        expect(results[0].flags).toContain('Rate Outside Effective Range');
    });
});

/**
 * Phase 8A — paid time is split before it is priced.
 *
 * The engine priced a whole day as one block: `actualHours * rate * multiplier`,
 * where the multiplier came from the day the shift STARTED. Three consequences,
 * all of which under-pay the employee:
 *
 *   8.1  a shift crossing midnight was paid entirely at the starting day's rate
 *   8.2  an evening window that wraps past midnight matched nothing at all
 *   8.3  the gap between clocking out and clocking back in was paid
 *
 * Sydney is UTC+10 in August (AEST, no DST).
 */
describe('8.1 — shifts crossing midnight are split at the local day boundary', () => {
    it('pays Saturday hours at Saturday rates and Sunday hours at Sunday rates', async () => {
        // Sat 8 Aug 22:00 -> Sun 9 Aug 06:00 Sydney.
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-08T12:00:00Z'),   // Sat 22:00
                log('CLOCK_OUT', '2026-08-08T20:00:00Z'),  // Sun 06:00
            ],
            error: null,
        };

        const results = await generateTimesheets('biz-1', '2026-08-08', '2026-08-08');

        expect(results).toHaveLength(1);
        expect(results[0].actual_hours).toBe(8);
        //   2h Saturday @ 30 x 1.25 =  75.00
        // + 6h Sunday   @ 30 x 1.50 = 270.00
        //                             -------
        //                              345.00
        // Was 8 x 30 x 1.25 = 300.00 — the whole shift at Saturday rates.
        expect(results[0].gross_pay).toBe(345);
        expect(results[0].flags).toContain('Split Across Days');
    });

    it('leaves a shift inside one day priced exactly as before', async () => {
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-08T00:00:00Z'),   // Sat 10:00
                log('CLOCK_OUT', '2026-08-08T08:00:00Z'),  // Sat 18:00
            ],
            error: null,
        };

        const results = await generateTimesheets('biz-1', '2026-08-08', '2026-08-08');

        expect(results[0].gross_pay).toBe(300);            // 8 x 30 x 1.25
        expect(results[0].flags).not.toContain('Split Across Days');
    });
});

describe('8.2 — an evening window that wraps past midnight', () => {
    const EVENING_EMPLOYEE = {
        ...EMPLOYEE,
        EmployeeRateHistory: [{
            weekday_rate: 30,
            saturday_multiplier: 1.25,
            sunday_multiplier: 1.5,
            public_holiday_multiplier: 2.5,
            evening_rate: 40,
            evening_start_time: 22,   // 22:00 ...
            evening_end_time: 2,      // ... to 02:00 the next day
            effective_from: '2024-01-01',
            effective_to: null,
        }],
    };

    it('pays the evening rate on both sides of midnight', async () => {
        tables.Employee = { data: [EVENING_EMPLOYEE], error: null };
        // Mon 10 Aug 21:00 -> Tue 11 Aug 03:00 Sydney. Both days are weekdays, so
        // the day multiplier is 1.0 throughout and only the evening split moves.
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-10T11:00:00Z'),   // Mon 21:00
                log('CLOCK_OUT', '2026-08-10T17:00:00Z'),  // Tue 03:00
            ],
            error: null,
        };

        const results = await generateTimesheets('biz-1', '2026-08-10', '2026-08-10');

        expect(results[0].actual_hours).toBe(6);
        //   2h ordinary (21:00-22:00, 02:00-03:00) @ 30 =  60.00
        // + 4h evening  (22:00-24:00, 00:00-02:00) @ 40 = 160.00
        //                                                 -------
        //                                                  220.00
        // Was: overlapStart = max(21, 22) = 22, overlapEnd = min(3, 2) = 2,
        // giving -20 hours, clamped to 0. No evening loading at all: 6 x 30 = 180.
        expect(results[0].gross_pay).toBe(220);
        expect(results[0].flags).toContain('4h Evening Rate');
    });

    it('still handles a same-day evening window', async () => {
        tables.Employee = {
            data: [{
                ...EVENING_EMPLOYEE,
                EmployeeRateHistory: [{
                    ...EVENING_EMPLOYEE.EmployeeRateHistory[0],
                    evening_start_time: 18,
                    evening_end_time: 22,
                }],
            }],
            error: null,
        };
        // Thu 6 Aug 16:00 -> 20:00 Sydney: 2h ordinary + 2h evening.
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-06T06:00:00Z'),
                log('CLOCK_OUT', '2026-08-06T10:00:00Z'),
            ],
            error: null,
        };

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results[0].gross_pay).toBe(140);            // 2x30 + 2x40
    });
});

describe('8.3 — unworked gaps between segments are not paid', () => {
    it('pays two separate sessions, not the span that contains them', async () => {
        // Thu 6 Aug: 09:00-12:00, then back 15:00-18:00 Sydney. Six hours worked,
        // three hours off. Nothing was logged as a break, so the old code took
        // firstIn -> lastOut and paid the whole nine-hour span.
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-05T23:00:00Z'),   // 09:00
                log('CLOCK_OUT', '2026-08-06T02:00:00Z'),  // 12:00
                log('CLOCK_IN', '2026-08-06T05:00:00Z'),   // 15:00
                log('CLOCK_OUT', '2026-08-06T08:00:00Z'),  // 18:00
            ],
            error: null,
        };

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results[0].actual_hours).toBe(6);
        expect(results[0].gross_pay).toBe(180);            // was 9h -> 270
    });

    it('still deducts a logged break from a single session', async () => {
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-05T23:00:00Z'),   // 09:00
                log('BREAK_START', '2026-08-06T02:00:00Z'),// 12:00
                log('BREAK_END', '2026-08-06T02:30:00Z'),  // 12:30
                log('CLOCK_OUT', '2026-08-06T08:00:00Z'),  // 18:00
            ],
            error: null,
        };

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results[0].actual_hours).toBe(8.5);
        expect(results[0].break_hours).toBe(0.5);
        expect(results[0].gross_pay).toBe(255);
    });
});

/**
 * 8.4 — the evening rate must never pay LESS than the ordinary rate for that day.
 *
 * The evening rate replaced the day-multiplied rate outright. With a $30 base and
 * a $40 evening rate that is a loading on a weekday ($30 -> $40) but a PAY CUT on
 * a Sunday ($45 -> $40) and a rout on a public holiday ($75 -> $40): the premium
 * rate penalised exactly the least desirable shifts.
 *
 * Modern awards apply the HIGHER of competing penalties rather than stacking
 * them, so the two are compared and the better one wins.
 */
describe('8.4 — evening rate competes with the day rate, it does not undercut it', () => {
    const eveningEmployee = (over: Record<string, any> = {}) => ({
        ...EMPLOYEE,
        EmployeeRateHistory: [{
            weekday_rate: 30,
            saturday_multiplier: 1.25,
            sunday_multiplier: 1.5,
            public_holiday_multiplier: 2.5,
            evening_rate: 40,
            evening_start_time: 18,
            evening_end_time: 22,
            effective_from: '2024-01-01',
            effective_to: null,
            ...over,
        }],
    });

    it('uses the Sunday rate when it beats the evening rate', async () => {
        tables.Employee = { data: [eveningEmployee()], error: null };
        // Sun 9 Aug 16:00 -> 20:00 Sydney: 2h ordinary Sunday + 2h evening.
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-09T06:00:00Z'),
                log('CLOCK_OUT', '2026-08-09T10:00:00Z'),
            ],
            error: null,
        };

        const results = await generateTimesheets('biz-1', '2026-08-09', '2026-08-09');

        //   2h @ 30 x 1.5 = 90.00   (ordinary Sunday)
        // + 2h @ max(40, 45) = 90.00
        //                     ------
        //                      180.00
        // Was 90 + (2 x 40) = 170.00 — the evening hours paid BELOW Sunday rate.
        expect(results[0].gross_pay).toBe(180);
    });

    it('still applies the evening rate on a weekday, where it is the higher one', async () => {
        tables.Employee = { data: [eveningEmployee()], error: null };
        // Thu 6 Aug 16:00 -> 20:00 Sydney.
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-06T06:00:00Z'),
                log('CLOCK_OUT', '2026-08-06T10:00:00Z'),
            ],
            error: null,
        };

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results[0].gross_pay).toBe(140);       // 2x30 + 2x40
        expect(results[0].flags).toContain('2h Evening Rate');
    });

    it('never pays below the public holiday rate', async () => {
        tables.Employee = { data: [eveningEmployee()], error: null };
        tables.PublicHoliday = { data: [{ date: '2026-08-06' }], error: null };
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-06T06:00:00Z'),   // 16:00
                log('CLOCK_OUT', '2026-08-06T10:00:00Z'),  // 20:00
            ],
            error: null,
        };

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        // 4h @ 30 x 2.5 = 300.00. Was 2x75 + 2x40 = 230.00.
        expect(results[0].gross_pay).toBe(300);
    });

    /**
     * The stored string, not just the money.
     *
     * `rate_type` is a Postgres enum whose label is 'public Holiday' — space,
     * capital H. `rateTypeFor` returned 'public_holiday', which Postgres rejects
     * outright, failing the whole generation run. It never fired in production
     * only because no public holidays had been configured yet.
     *
     * The mock database accepts any string, so the assertion above cannot catch
     * this — it passes whichever label is used, as long as `multiplierFor`
     * agrees. This pins the label itself.
     */
    it('stores the rate_type as the Rate_types enum label', async () => {
        tables.Employee = { data: [eveningEmployee()], error: null };
        tables.PublicHoliday = { data: [{ date: '2026-08-06' }], error: null };
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-06T06:00:00Z'),
                log('CLOCK_OUT', '2026-08-06T10:00:00Z'),
            ],
            error: null,
        };

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results[0].rate_type).toBe('public Holiday');
    });
});

/**
 * 9.1 — an employee with no pay rate on file.
 *
 * `resolveRateForDate` flagged 'Rate Outside Effective Range' when rate history
 * existed but did not cover the date, and said NOTHING when there was no rate at
 * all — the timesheet simply read $0.00, indistinguishable from a genuinely
 * unpaid day.
 *
 * This is not hypothetical: 12 of 14 active employees in production have no row
 * in EmployeeRateHistory, which is why 50 of 55 live timesheets carry
 * hourly_rate = 0. Nobody noticed, because nothing said anything.
 */
describe('9.1 — a missing pay rate is flagged, not silently paid as zero', () => {
    const worked = () => {
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-05T21:00:00Z'),
                log('CLOCK_OUT', '2026-08-06T05:00:00Z'),
            ],
            error: null,
        };
    };

    it('flags an employee with no rate history', async () => {
        tables.Employee = { data: [{ ...EMPLOYEE, EmployeeRateHistory: [] }], error: null };
        worked();

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results).toHaveLength(1);
        expect(results[0].flags).toContain('No Pay Rate Set');
        expect(results[0].hourly_rate).toBe(0);
        expect(results[0].gross_pay).toBe(0);
        // The hours are still correct — only the money is unknown.
        expect(results[0].actual_hours).toBe(8);
    });

    it('does not confuse it with a rate that exists but misses the date', async () => {
        // Different cause, different fix: one means "set this person's pay", the
        // other means "extend the effective range".
        tables.Employee = {
            data: [{
                ...EMPLOYEE,
                EmployeeRateHistory: [{
                    weekday_rate: 30,
                    saturday_multiplier: 1.25,
                    sunday_multiplier: 1.5,
                    public_holiday_multiplier: 2.5,
                    evening_rate: null,
                    evening_start_time: null,
                    evening_end_time: null,
                    effective_from: '2027-01-01',
                    effective_to: null,
                }],
            }],
            error: null,
        };
        worked();

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results[0].flags).toContain('Rate Outside Effective Range');
        expect(results[0].flags).not.toContain('No Pay Rate Set');
    });

    it('stays quiet when a rate is properly in force', async () => {
        worked();

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results[0].flags).not.toContain('No Pay Rate Set');
        expect(results[0].flags).not.toContain('Rate Outside Effective Range');
    });
});

/**
 * 9.3 — durations are written as hours and minutes, never as a decimal.
 *
 * The flags carried `${x.toFixed(2)}h`, so a 37-minute overrun read "0.62h
 * Overtime" — a number the reader has to convert in their head before it means
 * anything, and one that invites being misread as 62 minutes.
 */
describe('9.3 — durations read as hours and minutes', () => {
    it('writes a part-hour overrun in minutes, not as a decimal', async () => {
        tables.Shift = {
            data: [{
                shift_id: 's1',
                employee_id: 'EMP001',
                business_id: 'biz-1',
                shift_date: '2026-08-06',
                start_time: '2026-08-06T07:00:00',
                end_time: '2026-08-06T15:00:00',    // rostered 8h
                shift_type: 'morning',
            }],
            error: null,
        };
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-05T21:00:00Z'),   // 07:00
                log('CLOCK_OUT', '2026-08-06T05:37:00Z'),  // 15:37 — 37 minutes over
            ],
            error: null,
        };
        // This test is about how a duration is WRITTEN, so the business's
        // rounding is switched off — with the default 10-minute round-up the
        // 37 minutes would legitimately become 40.
        tables.Business = { data: { timesheet_rounding_minutes: 0 }, error: null };

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results[0].flags).toContain('37m Over Roster');
        // The shape being guarded against, in case anyone reverts to toFixed.
        expect(results[0].flags).not.toMatch(/\d\.\d\dh/);
    });

    it('writes a mixed duration as hours AND minutes', async () => {
        tables.Shift = {
            data: [{
                shift_id: 's1',
                employee_id: 'EMP001',
                business_id: 'biz-1',
                shift_date: '2026-08-06',
                start_time: '2026-08-06T07:00:00',
                end_time: '2026-08-06T13:00:00',    // rostered 6h
                shift_type: 'morning',
            }],
            error: null,
        };
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-05T21:00:00Z'),   // 07:00
                log('CLOCK_OUT', '2026-08-06T04:30:00Z'),  // 14:30 — worked 7h30m, 1h30m over
            ],
            error: null,
        };

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results[0].flags).toContain('1h30m Over Roster');
    });
});

/**
 * Migration 036 — the owner's timesheet rules.
 *
 * Grace, rounding and auto-approval are read from the Business row. With no
 * row in the fixture the engine uses the defaults (10-minute grace, round up
 * to 10 minutes, auto-approve off), which is also what a database that has not
 * run the migration gets.
 */
describe('10 — grace period is the business setting, not a hard-coded 5', () => {
    const SHIFT = {
        shift_id: 's1',
        employee_id: 'EMP001',
        business_id: 'biz-1',
        shift_date: '2026-08-06',
        start_time: '2026-08-06T07:00:00',
        end_time: '2026-08-06T15:00:00',
        shift_type: 'morning',
    };

    it('snaps a clock-in 8 minutes late under the default 10-minute grace', async () => {
        tables.Shift = { data: [SHIFT], error: null };
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-05T21:08:00Z'),   // 07:08 — inside 10, outside the old 5
                log('CLOCK_OUT', '2026-08-06T05:00:00Z'),
            ],
            error: null,
        };

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results[0].flags).not.toContain('Late Clock-in');
        expect(results[0].actual_start).toBe('07:00:00');
        expect(results[0].actual_hours).toBe(8);
    });

    it('still flags a clock-in outside the grace window', async () => {
        tables.Shift = { data: [SHIFT], error: null };
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-05T21:12:00Z'),   // 07:12
                log('CLOCK_OUT', '2026-08-06T05:00:00Z'),
            ],
            error: null,
        };

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results[0].flags).toContain('Late Clock-in');
    });

    it('honours a narrower grace from the business row', async () => {
        tables.Business = { data: { timesheet_grace_minutes: 3 }, error: null };
        tables.Shift = { data: [SHIFT], error: null };
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-05T21:04:00Z'),   // 07:04 — 4 minutes, over a 3-minute grace
                log('CLOCK_OUT', '2026-08-06T05:00:00Z'),
            ],
            error: null,
        };

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results[0].flags).toContain('Late Clock-in');
    });
});

describe('10.1 — worked time is rounded to the business block', () => {
    it('rounds an unrostered session up to the next 10 minutes and prices the extra', async () => {
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-05T21:00:00Z'),   // 07:00
                log('CLOCK_OUT', '2026-08-06T00:07:00Z'),  // 10:07 — 3h07m
            ],
            error: null,
        };
        tables.Business = { data: { timesheet_rounding_minutes: 10 }, error: null };

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results[0].actual_hours).toBe(3.17);            // 3h10m
        expect(results[0].flags).toContain('Rounded up 3m');
        expect(results[0].gross_pay).toBe(95);                 // 3h10m x $30
        // The recorded clock-out is the real one; only the paid time moved.
        expect(results[0].actual_end).toBe('10:07:00');
    });

    it('does not round a shift that matched the roster on both ends', async () => {
        tables.Shift = {
            data: [{
                shift_id: 's1',
                employee_id: 'EMP001',
                business_id: 'biz-1',
                shift_date: '2026-08-06',
                start_time: '2026-08-06T07:00:00',
                end_time: '2026-08-06T15:15:00',    // 8h15m — not on a 10-minute block
                shift_type: 'morning',
            }],
            error: null,
        };
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-05T21:00:00Z'),
                log('CLOCK_OUT', '2026-08-06T05:15:00Z'),
            ],
            error: null,
        };

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results[0].actual_hours).toBe(8.25);
        expect(results[0].flags).not.toContain('Rounded');
        expect(results[0].flags).not.toContain('Over Rostered Hours');
        expect(results[0].overtime_hours).toBe(0);
    });

    it('rounds to nearest when the business asks for it', async () => {
        tables.Business = { data: { timesheet_rounding_minutes: 10, timesheet_rounding_mode: 'nearest' }, error: null };
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-05T21:00:00Z'),   // 07:00
                log('CLOCK_OUT', '2026-08-06T00:04:00Z'),  // 10:04 — 3h04m
            ],
            error: null,
        };

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results[0].actual_hours).toBe(3);
        expect(results[0].flags).toContain('Rounded down 4m');
        expect(results[0].gross_pay).toBe(90);
    });

    it('leaves the minutes alone with rounding off', async () => {
        tables.Business = { data: { timesheet_rounding_minutes: 0 }, error: null };
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-05T21:00:00Z'),
                log('CLOCK_OUT', '2026-08-06T00:07:00Z'),
            ],
            error: null,
        };

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results[0].actual_hours).toBe(3.12);
        expect(results[0].flags ?? '').not.toContain('Rounded');
    });
});

describe('10.2 — auto-approval when the timesheet matches the roster', () => {
    const SHIFT = {
        shift_id: 's1',
        employee_id: 'EMP001',
        business_id: 'biz-1',
        shift_date: '2026-08-06',
        start_time: '2026-08-06T07:00:00',
        end_time: '2026-08-06T15:00:00',
        shift_type: 'morning',
    };
    const EXACT = [
        log('CLOCK_IN', '2026-08-05T21:00:00Z'),
        log('CLOCK_OUT', '2026-08-06T05:00:00Z'),
    ];

    it('is off by default — an exact match still lands as pending', async () => {
        tables.Shift = { data: [SHIFT], error: null };
        tables.AttendanceLog = { data: EXACT, error: null };

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results[0].status).toBe('pending');
        expect(results[0].approved_at).toBeNull();
    });

    it('approves an exact match when switched on, flagged and with no approver', async () => {
        tables.Business = { data: { timesheet_auto_approve: true }, error: null };
        tables.Shift = { data: [SHIFT], error: null };
        tables.AttendanceLog = { data: EXACT, error: null };

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results[0].status).toBe('approved');
        expect(results[0].approved_at).toEqual(expect.any(String));
        expect(results[0].approved_by).toBeNull();
        expect(results[0].flags).toContain('Auto-approved');
    });

    it('approves a clock-in inside the grace window, since it snapped to the roster', async () => {
        tables.Business = { data: { timesheet_auto_approve: true }, error: null };
        tables.Shift = { data: [SHIFT], error: null };
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-05T21:06:00Z'),   // 07:06 — snapped by the 10-minute grace
                log('CLOCK_OUT', '2026-08-06T05:00:00Z'),
            ],
            error: null,
        };

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results[0].status).toBe('approved');
    });

    it('leaves a late clock-in pending at tolerance 0', async () => {
        tables.Business = { data: { timesheet_auto_approve: true }, error: null };
        tables.Shift = { data: [SHIFT], error: null };
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-05T21:12:00Z'),   // 07:12 — outside grace, not snapped
                log('CLOCK_OUT', '2026-08-06T05:00:00Z'),
            ],
            error: null,
        };

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results[0].status).toBe('pending');
        expect(results[0].flags).not.toContain('Auto-approved');
    });

    it('approves that same late clock-in once the tolerance allows it', async () => {
        tables.Business = {
            data: { timesheet_auto_approve: true, timesheet_auto_approve_tolerance_minutes: 15 },
            error: null,
        };
        tables.Shift = { data: [SHIFT], error: null };
        tables.AttendanceLog = {
            data: [
                log('CLOCK_IN', '2026-08-05T21:12:00Z'),
                log('CLOCK_OUT', '2026-08-06T05:00:00Z'),
            ],
            error: null,
        };

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results[0].status).toBe('approved');
        // The lateness is still on the record; approval did not erase it.
        expect(results[0].flags).toContain('Late Clock-in');
    });

    it('never approves a shift whose clock-out was invented', async () => {
        tables.Business = { data: { timesheet_auto_approve: true }, error: null };
        tables.Shift = { data: [SHIFT], error: null };
        tables.AttendanceLog = { data: [log('CLOCK_IN', '2026-08-05T21:00:00Z')], error: null };

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results[0].flags).toContain('Auto-filled Clock-out');
        expect(results[0].status).toBe('pending');
    });

    it('never approves unrostered work — there is nothing to match', async () => {
        tables.Business = { data: { timesheet_auto_approve: true }, error: null };
        tables.AttendanceLog = { data: EXACT, error: null };

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results[0].flags).toContain('Unscheduled Work');
        expect(results[0].status).toBe('pending');
    });

    it('never approves a match that could not be priced', async () => {
        tables.Business = { data: { timesheet_auto_approve: true }, error: null };
        tables.Employee = { data: [{ ...EMPLOYEE, EmployeeRateHistory: [] }], error: null };
        tables.Shift = { data: [SHIFT], error: null };
        tables.AttendanceLog = { data: EXACT, error: null };

        const results = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');

        expect(results[0].flags).toContain('No Pay Rate Set');
        expect(results[0].status).toBe('pending');
    });
});

describe('the client is injectable — the nightly cron has no cookie session', () => {
    it('reads through the client it is handed, not the request cookie client', async () => {
        // What the cron actually saw from 17 July to 25 September: the cookie
        // client, with no session behind it, gets nothing back from Employee
        // under RLS. The engine returned [] and the cron reported success.
        tables.Employee = { data: [], error: null };

        const adminTables: Record<string, Result> = {
            Employee: { data: [EMPLOYEE], error: null },
            AttendanceLog: {
                data: [
                    log('CLOCK_IN', '2026-08-05T21:00:00Z'),
                    log('CLOCK_OUT', '2026-08-06T05:00:00Z'),
                ],
                error: null,
            },
            Shift: { data: [], error: null },
            PublicHoliday: { data: [], error: null },
            LeaveRequest: { data: [], error: null },
        };
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const admin: any = {
            from: (t: string) => makeQuery(t, adminTables[t] ?? { data: [], error: null }),
        };

        const viaCookie = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06');
        expect(viaCookie).toHaveLength(0);

        const viaAdmin = await generateTimesheets('biz-1', '2026-08-06', '2026-08-06', undefined, admin);
        expect(viaAdmin).toHaveLength(1);
        expect(viaAdmin[0].employee_id).toBe('EMP001');
        expect(viaAdmin[0].date).toBe('2026-08-06');
    });
});
