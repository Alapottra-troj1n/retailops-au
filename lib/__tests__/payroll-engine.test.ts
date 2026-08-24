import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Tests for generatePayroll (plan 8B).
 *
 * The engine aggregates approved timesheets and approved leave into a Payroll
 * header plus one PayrollLine per employee. Every defect below loses money for
 * somebody, and none of them reported anything when they fired.
 */

type Result = { data?: any; error?: any };
type Op = { table: string; op: string; payload?: any; filters: Array<[string, any]> };

let ops: Op[] = [];

function makeQuery(table: string, result: Result) {
    const filters: Array<[string, any]> = [];
    let op = 'select';
    let payload: any;

    const record = () => { ops.push({ table, op, payload, filters }); };

    const q: any = {
        select: () => q,
        insert: (p: any) => { op = 'insert'; payload = p; return q; },
        update: (p: any) => { op = 'update'; payload = p; return q; },
        delete: () => { op = 'delete'; return q; },
        upsert: (p: any) => { op = 'upsert'; payload = p; return q; },
        eq: (c: string, v: any) => { filters.push([c, v]); return q; },
        gte: (c: string, v: any) => { filters.push([`gte:${c}`, v]); return q; },
        lte: (c: string, v: any) => { filters.push([`lte:${c}`, v]); return q; },
        in: (c: string, v: any) => { filters.push([`in:${c}`, v]); return q; },
        is: (c: string, v: any) => { filters.push([`is:${c}`, v]); return q; },
        not: () => q,
        limit: () => q,
        order: () => q,
        range: (from: number, to: number) => {
            filters.push([`range`, `${from}-${to}`]);
            record();
            const all = result.data;
            if (result.error || !Array.isArray(all)) return Promise.resolve(result);
            return Promise.resolve({ data: all.slice(from, to + 1), error: null });
        },
        single: () => { record(); return Promise.resolve(result); },
        maybeSingle: () => { record(); return Promise.resolve(result); },
        then: (res: any, rej: any) => { record(); return Promise.resolve(result).then(res, rej); },
    };
    return q;
}

/** Per-table result queues, consumed in call order. */
let tables: Record<string, Result | Result[]> = {};
const counters: Record<string, number> = {};

vi.mock('@/lib/supabase/server', () => ({
    createClient: async () => ({
        from: (table: string) => {
            const entry = tables[table];
            let result: Result;
            if (Array.isArray(entry)) {
                const i = counters[table] ?? 0;
                counters[table] = i + 1;
                result = entry[Math.min(i, entry.length - 1)] ?? { data: [], error: null };
            } else {
                result = entry ?? { data: [], error: null };
            }
            return makeQuery(table, result);
        },
    }),
}));

import { generatePayroll } from '@/lib/payroll-engine';

const BIZ = 'biz-1';
const START = '2026-08-01';
const END = '2026-08-14';

const RATE_HISTORY = [{
    employee_id: 'EMP001',
    business_id: BIZ,
    weekday_rate: 30,
    saturday_multiplier: 1.25,
    sunday_multiplier: 1.5,
    public_holiday_multiplier: 2.5,
    evening_rate: null,
    evening_start_time: null,
    evening_end_time: null,
    effective_from: '2024-01-01',
    effective_to: null,
}];

const timesheet = (over: Record<string, any> = {}) => ({
    employee_id: 'EMP001',
    business_id: BIZ,
    date: '2026-08-03',
    actual_hours: 8,
    hourly_rate: 30,
    gross_pay: 240,
    status: 'approved',
    ...over,
});

const leaveRequest = (over: Record<string, any> = {}) => ({
    request_id: 'LR1',
    employee_id: 'EMP001',
    business_id: BIZ,
    leave_type_id: 'LT1',
    start_date: '2026-08-05',
    end_date: '2026-08-05',
    total_hours: 8,
    status: 'approved',
    LeaveType: { leave_type_id: 'LT1', name: 'Annual Leave', is_paid: true, accrual_rate: null },
    ...over,
});

const balance = (over: Record<string, any> = {}) => ({
    balance_id: 'BAL1',
    employee_id: 'EMP001',
    leave_type_id: 'LT1',
    business_id: BIZ,
    accrued_hours: 100,
    taken_hours: 0,
    pending_hours: 0,
    year: 2026,
    last_accrual_at: null,
    ...over,
});

/** The header row the engine inserts, echoed back as the database would. */
const PAYROLL_ROW = {
    data: { payroll_id: 'PR1', business_id: BIZ, period_start: START, period_end: END },
    error: null,
};

function setup(over: Record<string, Result | Result[]> = {}) {
    for (const k of Object.keys(counters)) delete counters[k];
    ops = [];
    tables = {
        // First call is the duplicate-period check, second is the insert.
        Payroll: [{ data: [], error: null }, PAYROLL_ROW, { data: null, error: null }],
        TimeSheet: { data: [], error: null },
        LeaveRequest: { data: [], error: null },
        Employee: { data: { employee_id: 'EMP001', EmployeeRateHistory: RATE_HISTORY }, error: null },
        EmployeeRateHistory: { data: RATE_HISTORY, error: null },
        LeaveBalance: { data: [balance()], error: null },
        LeaveType: { data: [], error: null },
        PayrollLine: { data: null, error: null },
        ...over,
    };
}

const lineInsert = () => ops.find(o => o.table === 'PayrollLine' && o.op === 'insert');
const firstLine = () => (lineInsert()?.payload ?? [])[0];

beforeEach(() => setup());

describe('8B.1 — leave is paid at the employee\'s real rate', () => {
    it('pays leave hours instead of $0', async () => {
        // The engine read `Employee.weekday_rate`. That column lives on
        // EmployeeRateHistory, so the query errored, the error was never checked,
        // and `baseRate` fell back to 0 — EVERY paid leave hour was worth nothing.
        setup({
            Employee: { data: null, error: { message: 'column Employee.weekday_rate does not exist' } },
            LeaveRequest: { data: [leaveRequest()], error: null },
        });

        await generatePayroll(BIZ, START, END);

        expect(firstLine().gross_wages).toBe(240);   // 8h x $30
    });

    it('adds leave pay on top of worked hours', async () => {
        setup({
            Employee: { data: null, error: { message: 'column Employee.weekday_rate does not exist' } },
            TimeSheet: { data: [timesheet()], error: null },
            LeaveRequest: { data: [leaveRequest()], error: null },
        });

        await generatePayroll(BIZ, START, END);

        expect(firstLine().gross_wages).toBe(480);   // 240 worked + 240 leave
    });
});

describe('8B.2 — leave overlapping the period edge is included', () => {
    it('queries by overlap, not containment', async () => {
        // Was `.gte('start_date', periodStart).lte('end_date', periodEnd)`, which
        // requires the leave to sit ENTIRELY inside the period. Leave running
        // 28 Jul - 3 Aug across a fortnight boundary was dropped and never paid.
        await generatePayroll(BIZ, START, END);

        const leaveQuery = ops.find(o => o.table === 'LeaveRequest');
        expect(leaveQuery!.filters).toContainEqual([`lte:start_date`, END]);
        expect(leaveQuery!.filters).toContainEqual([`gte:end_date`, START]);
    });
});

describe('8B.3 — taken_hours is decremented from the balance', () => {
    it('increments taken_hours by the hours paid', async () => {
        // The engine never touched taken_hours — the comment said "in Part 7 we
        // update the taken_hours" and Part 7 accrues instead. The same leave was
        // therefore payable in every subsequent period, forever.
        setup({
            LeaveRequest: { data: [leaveRequest()], error: null },
            LeaveBalance: { data: [balance({ taken_hours: 12 })], error: null },
        });

        await generatePayroll(BIZ, START, END);

        const update = ops.find(o =>
            o.table === 'LeaveBalance' && o.op === 'update' && 'taken_hours' in (o.payload ?? {})
        );
        expect(update).toBeDefined();
        expect(update!.payload.taken_hours).toBe(20);   // 12 + 8
    });

    it('does not touch the balance for unpaid leave types', async () => {
        setup({
            LeaveRequest: {
                data: [leaveRequest({ LeaveType: { name: 'Unpaid', is_paid: false, accrual_rate: null } })],
                error: null,
            },
        });

        await generatePayroll(BIZ, START, END);

        const update = ops.find(o =>
            o.table === 'LeaveBalance' && o.op === 'update' && 'taken_hours' in (o.payload ?? {})
        );
        expect(update).toBeUndefined();
    });
});

describe('8B.4 — a partial balance pays what is available', () => {
    it('pays the remaining balance rather than nothing', async () => {
        // Was `if (remaining >= total_hours)` — 30 hours requested against 25
        // accrued paid ZERO, with no flag and no message.
        setup({
            LeaveRequest: { data: [leaveRequest({ total_hours: 30 })], error: null },
            LeaveBalance: { data: [balance({ accrued_hours: 25, taken_hours: 0 })], error: null },
        });

        await generatePayroll(BIZ, START, END);

        expect(firstLine().gross_wages).toBe(750);     // 25h x $30, not 0 and not 900
    });

    it('records the shortfall in the breakdown', async () => {
        setup({
            LeaveRequest: { data: [leaveRequest({ total_hours: 30 })], error: null },
            LeaveBalance: { data: [balance({ accrued_hours: 25, taken_hours: 0 })], error: null },
        });

        await generatePayroll(BIZ, START, END);

        const leaveLine = firstLine().hours_breakdown.find((b: any) => b.type === 'leave');
        expect(leaveLine.hours).toBe(25);
        expect(leaveLine.unpaid_hours).toBe(5);
    });

    it('pays nothing and flags when the balance is exhausted', async () => {
        setup({
            LeaveRequest: { data: [leaveRequest({ total_hours: 8 })], error: null },
            LeaveBalance: { data: [balance({ accrued_hours: 10, taken_hours: 10 })], error: null },
        });

        await generatePayroll(BIZ, START, END);

        const leaveLine = firstLine().hours_breakdown.find((b: any) => b.type === 'leave');
        expect(leaveLine.hours).toBe(0);
        expect(leaveLine.unpaid_hours).toBe(8);
    });
});

describe('8B.5 — a failed line insert does not leave an orphan payroll', () => {
    it('throws and removes the header', async () => {
        // The header was inserted first with a gross total written back onto it,
        // and a failed PayrollLine insert was only console.error'd. The result was
        // a payroll showing a dollar figure with no employees in it.
        setup({
            TimeSheet: { data: [timesheet()], error: null },
            PayrollLine: { data: null, error: { message: 'constraint violation' } },
        });

        await expect(generatePayroll(BIZ, START, END)).rejects.toThrow(/constraint violation/i);

        const cleanup = ops.find(o => o.table === 'Payroll' && o.op === 'delete');
        expect(cleanup).toBeDefined();
        expect(cleanup!.filters).toContainEqual(['payroll_id', 'PR1']);
    });
});

describe('8B.6 — timesheet reads are paginated', () => {
    it('pages the approved-timesheet query', async () => {
        // Same 1000-row PostgREST cap. Truncation here drops whole employees from
        // the pay run without a word.
        await generatePayroll(BIZ, START, END);

        const paged = ops.filter(o => o.table === 'TimeSheet' && o.filters.some(([k]) => k === 'range'));
        expect(paged.length).toBeGreaterThanOrEqual(1);
    });
});

describe('8B.7 — accrual runs once per period', () => {
    it('stamps last_accrual_at so a re-run cannot accrue twice', async () => {
        setup({
            TimeSheet: { data: [timesheet()], error: null },
            LeaveType: { data: [{ leave_type_id: 'LT1', accrual_rate: 0.0769, business_id: BIZ }], error: null },
            LeaveBalance: { data: [balance({ last_accrual_at: null })], error: null },
        });

        await generatePayroll(BIZ, START, END);

        const accrual = ops.find(o =>
            o.table === 'LeaveBalance' && o.op === 'upsert'
        );
        expect(accrual).toBeDefined();
        // Batched: one upsert carrying every balance that moved, rather than a
        // query per employee per leave type in series.
        expect(accrual!.payload[0].last_accrual_at).toBe(END);
    });

    it('skips accrual when the period was already accrued', async () => {
        setup({
            TimeSheet: { data: [timesheet()], error: null },
            LeaveType: { data: [{ leave_type_id: 'LT1', accrual_rate: 0.0769, business_id: BIZ }], error: null },
            LeaveBalance: { data: [balance({ last_accrual_at: END })], error: null },
        });

        await generatePayroll(BIZ, START, END);

        const accrual = ops.find(o =>
            o.table === 'LeaveBalance' && o.op === 'upsert'
        );
        expect(accrual).toBeUndefined();
    });

    it('accrues into the year of the period, not the year the run happens in', async () => {
        // Was `new Date().getFullYear()`. Generating December's payroll in January
        // accrued into the wrong year, where the next lookup would never find it.
        setup({
            TimeSheet: { data: [timesheet({ date: '2025-12-15' })], error: null },
            LeaveType: { data: [{ leave_type_id: 'LT1', accrual_rate: 0.0769, business_id: BIZ }], error: null },
            LeaveBalance: { data: [], error: null },   // no balance yet -> insert
        });

        await generatePayroll(BIZ, '2025-12-01', '2025-12-31');

        // Upsert, not insert: a pre-existing row (concurrent run, or the
        // leave-type route) used to fail the whole batch and lose the accrual.
        const insert = ops.find(o => o.table === 'LeaveBalance' && o.op === 'upsert');
        expect(insert!.payload[0].year).toBe(2025);
    });
});

describe('8B.8 — leave payments are traceable and net pay is not faked', () => {
    it('records which leave request each payment came from', async () => {
        // Needed to make leave payment idempotent later: without the request id
        // there is no way to tell whether a given leave has already been paid.
        setup({ LeaveRequest: { data: [leaveRequest()], error: null } });

        await generatePayroll(BIZ, START, END);

        const leaveLine = firstLine().hours_breakdown.find((b: any) => b.type === 'leave');
        expect(leaveLine.leave_request_id).toBe('LR1');
    });

    it('reports net equal to gross, because tax is out of scope by design', async () => {
        // PAYG withholding and superannuation are deliberately NOT calculated by
        // this module — tax is handled by whoever runs the actual pay run. There
        // is nothing to subtract, so net equals gross. Pinned so the equality is
        // read as a decision rather than an oversight, and so anything DISPLAYING
        // the figure is known to be showing gross.
        setup({ TimeSheet: { data: [timesheet()], error: null } });

        await generatePayroll(BIZ, START, END);

        expect(firstLine().gross_wages).toBe(240);
        expect(firstLine().net_pay).toBe(240);
    });
});

describe('8B.9 — balance reads and accrual writes are batched', () => {
    it('does not scale queries with employees x leave types', async () => {
        // Was two queries per employee per leave type, in series. At 100 employees
        // and 3 leave types that is 600 sequential round trips — and the accrual
        // ones run AFTER the payroll lines are committed, so a serverless timeout
        // there leaves a finished payroll with accrual half applied.
        const employees = ['EMP001', 'EMP002', 'EMP003'];

        setup({
            TimeSheet: {
                data: employees.map(id => timesheet({ employee_id: id })),
                error: null,
            },
            LeaveType: {
                data: [
                    { leave_type_id: 'LT1', accrual_rate: 0.0769, business_id: BIZ },
                    { leave_type_id: 'LT2', accrual_rate: 0.0385, business_id: BIZ },
                ],
                error: null,
            },
            LeaveBalance: { data: [], error: null },   // none yet -> all inserts
        });

        await generatePayroll(BIZ, START, END);

        // One paginated read, regardless of how many employees or leave types.
        const reads = ops.filter(o => o.table === 'LeaveBalance' && o.op === 'select');
        expect(reads).toHaveLength(1);

        // One upsert carrying all 6 rows (3 employees x 2 leave types), not 6.
        const inserts = ops.filter(o => o.table === 'LeaveBalance' && o.op === 'upsert');
        expect(inserts).toHaveLength(1);
        expect(inserts[0].payload).toHaveLength(6);
    });
});

describe('9.1 — leave priced at $0 for want of a rate says so', () => {
    it('marks the breakdown when the employee has no rate on file', async () => {
        // Otherwise a $0 leave line reads as "no entitlement left", which is a
        // different problem with a different fix.
        setup({
            LeaveRequest: { data: [leaveRequest()], error: null },
            EmployeeRateHistory: { data: [], error: null },
        });

        await generatePayroll(BIZ, START, END);

        const leaveLine = firstLine().hours_breakdown.find((b: any) => b.type === 'leave');
        expect(leaveLine.rate).toBe(0);
        expect(leaveLine.rate_missing).toBe(true);
    });

    it('leaves the marker off when a rate exists', async () => {
        setup({ LeaveRequest: { data: [leaveRequest()], error: null } });

        await generatePayroll(BIZ, START, END);

        const leaveLine = firstLine().hours_breakdown.find((b: any) => b.type === 'leave');
        expect(leaveLine.rate).toBe(30);
        expect(leaveLine.rate_missing).toBeUndefined();
    });
});

/**
 * 8B.10 — leave payment is idempotent (migration 008).
 *
 * Deleting a payroll and regenerating it used to pay the same leave a SECOND
 * time: the deduction from the deleted run was never reversed, and nothing
 * recorded that the request had been settled. `LeaveRequest.paid_in_payroll_id`
 * closes it, and is `ON DELETE SET NULL` so a genuine payroll deletion releases
 * its leave for repayment.
 */
describe('8B.10 — leave already paid is not paid again', () => {
    it('excludes leave that carries a paid marker', async () => {
        await generatePayroll(BIZ, START, END);

        const leaveQuery = ops.find(o => o.table === 'LeaveRequest' && o.op === 'select');
        expect(leaveQuery).toBeDefined();
        // `.is('paid_in_payroll_id', null)` — the filter itself is the guard.
        expect(leaveQuery!.filters).toContainEqual(['is:paid_in_payroll_id', null]);
    });

    it('stamps every settled request against this payroll', async () => {
        setup({ LeaveRequest: { data: [leaveRequest()], error: null } });

        await generatePayroll(BIZ, START, END);

        const stamp = ops.find(o => o.table === 'LeaveRequest' && o.op === 'update');
        expect(stamp).toBeDefined();
        expect(stamp!.payload.paid_in_payroll_id).toBe('PR1');
    });

    it('stamps only after the payroll lines have committed', async () => {
        // Order matters: stamping before the lines land would mark leave paid on a
        // payroll that then failed and rolled back, stranding it permanently.
        setup({ LeaveRequest: { data: [leaveRequest()], error: null } });

        await generatePayroll(BIZ, START, END);

        const lineIdx = ops.findIndex(o => o.table === 'PayrollLine' && o.op === 'insert');
        const stampIdx = ops.findIndex(o => o.table === 'LeaveRequest' && o.op === 'update');
        expect(lineIdx).toBeGreaterThanOrEqual(0);
        expect(stampIdx).toBeGreaterThan(lineIdx);
    });

    it('does not stamp when the payroll aborts', async () => {
        setup({
            LeaveRequest: { data: [leaveRequest()], error: null },
            PayrollLine: { data: null, error: { message: 'constraint violation' } },
        });

        await expect(generatePayroll(BIZ, START, END)).rejects.toThrow(/constraint violation/i);

        const stamp = ops.find(o => o.table === 'LeaveRequest' && o.op === 'update');
        expect(stamp).toBeUndefined();
    });
});
