import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Past shift corrections (lib/past-shift-correction.ts, migration 048).
 *
 *   - the pure rules: who, reason, window, what counts as "the past"
 *   - PUT /api/shift/[id] and POST /api/shift with `correction`, end to end
 *     against one scriptable Supabase fake
 */

type Result = { data?: unknown; error?: { message: string } | null };
type Op = { table: string; op: string; payload?: any; filters: Array<[string, unknown]> };

const h = vi.hoisted(() => ({
    ops: [] as Op[],
    authUser: null as any,
    managerMayCorrect: false,
    payroll: [] as any[],
    timesheets: [] as any[],
    audits: [] as any[],
    published: [] as string[],
    corrected: [] as any[],
    refreshed: [] as any[],
    tasksCopied: [] as string[],
    shift: null as any,
}));

const BIZ = 'biz-1';
const OWNER = { user_id: 'u-owner', role: 'owner', business_id: BIZ, first_name: 'Olive', last_name: 'Owner' };
const MANAGER = { user_id: 'u-mgr', role: 'manager', business_id: BIZ, first_name: 'Max', last_name: 'Manager' };

/** 28 Sep 2026, 10:00 Sydney (AEST). */
const NOW = new Date('2026-09-28T00:00:00Z');

/** Worked two days ago, published, Sarah's. */
const PAST = {
    shift_id: 'sh-past', business_id: BIZ, employee_id: 'EMP-SARAH', roster_id: 'ro-1', shift_status: 'published',
    shift_type: 'day', shift_date: '2026-09-26T00:00:00', start_time: '2026-09-26T09:00:00', end_time: '2026-09-26T17:00:00',
};

const filterVal = (filters: Array<[string, unknown]>, key: string) => filters.find(([k]) => k === key)?.[1];

function respond(table: string, op: string, filters: Array<[string, unknown]>): Result {
    const last = h.ops[h.ops.length - 1];
    if (table === 'Shift' && op === 'select') {
        if (filterVal(filters, 'eq:shift_id')) return { data: h.shift ?? PAST, error: null };
        return { data: [], error: null }; // overlap query
    }
    if (table === 'Shift' && op === 'update') return { data: { ...(h.shift ?? PAST), ...last.payload }, error: null };
    if (table === 'Shift' && op === 'insert') return { data: { shift_id: 'sh-new', ...last.payload }, error: null };
    if (table === 'Employee') {
        const id = filterVal(filters, 'eq:employee_id') as string | undefined;
        if (id) return { data: { employee_id: id, business_id: BIZ, status: 'active', user_id: `u-${id}` }, error: null };
        return { data: [], error: null };
    }
    if (table === 'User') return { data: { can_edit_past_shifts: h.managerMayCorrect }, error: null };
    if (table === 'Payroll') return { data: h.payroll, error: null };
    if (table === 'TimeSheet') return { data: h.timesheets, error: null };
    if (table === 'Roster') {
        return { data: { roster_id: 'ro-1', business_id: BIZ, status: 'draft', start_date: '2026-09-21', end_date: '2026-09-27' }, error: null };
    }
    return { data: null, error: null };
}

function makeQuery(table: string) {
    const filters: Array<[string, unknown]> = [];
    let op = 'select';
    let payload: any;
    const done = () => { h.ops.push({ table, op, payload, filters }); return Promise.resolve(respond(table, op, filters)); };
    const f = (name: string) => (c: string, v?: unknown) => { filters.push([`${name}:${c}`, v]); return q; };
    const q: any = {
        select: () => q,
        insert: (p: any) => { op = 'insert'; payload = p; return q; },
        update: (p: any) => { op = 'update'; payload = p; return q; },
        delete: () => { op = 'delete'; return q; },
        eq: f('eq'), neq: f('neq'), in: f('in'), gte: f('gte'), gt: f('gt'), lte: f('lte'), lt: f('lt'),
        is: f('is'), not: f('not'), or: () => q,
        order: () => q, limit: () => q, range: () => done(),
        single: () => done(), maybeSingle: () => done(),
        then: (res: any, rej: any) => done().then(res, rej),
    };
    return q;
}
const client = { from: (t: string) => makeQuery(t) };

vi.mock('@/lib/supabase/server', () => ({ createClient: async () => client }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => client }));
vi.mock('@/lib/auth', () => ({
    getAuthUser: async () => h.authUser,
    requireRole: async () => h.authUser,
    getBusinessTimezone: async () => 'Australia/Sydney',
}));
vi.mock('@/lib/permissions', () => ({ requirePermission: async () => h.authUser }));
vi.mock('@/lib/audit', () => ({ logAudit: async (a: unknown) => { h.audits.push(a); } }));
vi.mock('@/lib/checklist-engine', () => ({
    resyncShiftTasksSafely: async () => null,
    copyTemplateTasksToShift: async (id: string) => { h.tasksCopied.push(id); },
}));
vi.mock('@/lib/leave-logic', async (orig) => ({
    ...(await orig<typeof import('@/lib/leave-logic')>()),
    checkShiftConflictWithLeave: async () => [],
}));
vi.mock('@/lib/notifications', async (orig) => ({
    ...(await orig<typeof import('@/lib/notifications')>()),
    notifyShiftPublished: async (id: string) => { h.published.push(id); },
    notifyShiftUpdated: async () => undefined,
    notifyShiftDeleted: async () => undefined,
    notifyPastShiftCorrected: async (opts: unknown) => { h.corrected.push(opts); },
}));
vi.mock('@/lib/timesheet-refresh', () => ({
    refreshTimesheets: async (_c: unknown, opts: unknown) => { h.refreshed.push(opts); return { written: [], skippedLocked: 0, removedStale: 0 }; },
}));
vi.mock('@/lib/roster-guards', async (orig) => ({
    ...(await orig<typeof import('@/lib/roster-guards')>()),
    syncRosterStatus: async () => undefined,
}));

import { NextRequest } from 'next/server';
import { PUT as SHIFT_PUT } from '@/app/api/shift/[id]/route';
import { POST as SHIFT_POST } from '@/app/api/shift/route';
import {
    correctionDateLabel,
    correctionWindowStart,
    isPastShiftChange,
    mayCorrectPastShifts,
    parseCorrectionReason,
} from '@/lib/past-shift-correction';

async function put(body: Record<string, unknown>) {
    const req = new NextRequest('http://localhost/api/shift/sh-past', { method: 'PUT', body: JSON.stringify(body) });
    const res = await SHIFT_PUT(req, { params: Promise.resolve({ id: 'sh-past' }) });
    return { status: res.status, body: await res.json() };
}

async function post(body: Record<string, unknown>) {
    const req = new NextRequest('http://localhost/api/shift', { method: 'POST', body: JSON.stringify(body) });
    const res = await SHIFT_POST(req);
    return { status: res.status, body: await res.json() };
}

const SWAP_TO_ANGELA = { employee_id: 'EMP-ANGELA', correction: { reason: 'Sarah and Angela swapped on the day' } };
const shiftWrites = () => h.ops.filter((o) => o.table === 'Shift' && (o.op === 'update' || o.op === 'insert'));

beforeEach(() => {
    h.ops = [];
    h.audits = [];
    h.published = [];
    h.corrected = [];
    h.refreshed = [];
    h.tasksCopied = [];
    h.payroll = [];
    h.timesheets = [];
    h.managerMayCorrect = false;
    h.shift = null;
    h.authUser = { ...OWNER };
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

describe('the rules (pure)', () => {
    it('owner always; manager only with the switch; nobody else', () => {
        expect(mayCorrectPastShifts({ role: 'owner' })).toBe(true);
        expect(mayCorrectPastShifts({ role: 'manager' })).toBe(false);
        expect(mayCorrectPastShifts({ role: 'manager', can_edit_past_shifts: true })).toBe(true);
        expect(mayCorrectPastShifts({ role: 'supervisor', can_edit_past_shifts: true })).toBe(false);
        expect(mayCorrectPastShifts({ role: 'custom', can_edit_past_shifts: true })).toBe(false);
        expect(mayCorrectPastShifts(null)).toBe(false);
    });

    it('needs a real reason', () => {
        expect(parseCorrectionReason('  ')).toHaveProperty('error');
        expect(parseCorrectionReason('ok')).toHaveProperty('error');
        expect(parseCorrectionReason('x'.repeat(501))).toHaveProperty('error');
        expect(parseCorrectionReason('  Swapped on the day  ')).toEqual({ reason: 'Swapped on the day' });
    });

    it('window: the later of the payroll cut-off and the lookback', () => {
        expect(correctionWindowStart('2026-09-28', null)).toBe('2026-08-28');
        expect(correctionWindowStart('2026-09-28', '2026-09-20')).toBe('2026-09-21');
        expect(correctionWindowStart('2026-09-28', '2026-07-01')).toBe('2026-08-28');
    });

    it('what counts as the past', () => {
        const nowLocal = '2026-09-28T10:00:00';
        expect(isPastShiftChange({ newStart: '2026-09-28T09:00:00', startMoved: true, nowLocal })).toBe(true);
        expect(isPastShiftChange({ newStart: '2026-09-28T11:00:00', startMoved: true, nowLocal })).toBe(false);
        expect(isPastShiftChange({ existing: PAST, newStart: PAST.start_time, startMoved: false, nowLocal })).toBe(true);
        // A draft is never frozen by time; only new times in the past make it one.
        expect(isPastShiftChange({ existing: { ...PAST, shift_status: 'draft' }, newStart: PAST.start_time, startMoved: false, nowLocal })).toBe(false);
    });

    it('labels dates without the runtime locale', () => {
        expect(correctionDateLabel('2026-09-26')).toBe('Sat 26 Sep');
    });
});

describe('PUT /api/shift/[id] — correcting a shift that already happened', () => {
    it('without a correction, an ended shift stays frozen exactly as before', async () => {
        const res = await put({ employee_id: 'EMP-ANGELA' });
        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/already ended/);
        expect(shiftWrites()).toHaveLength(0);
    });

    it('the owner can record a swap: saved, audited with the reason, pay refreshed, nobody "rostered"', async () => {
        const res = await put(SWAP_TO_ANGELA);
        expect(res.status).toBe(200);
        expect(shiftWrites()[0].payload).toMatchObject({ employee_id: 'EMP-ANGELA' });

        const audit = h.audits.find((a) => a.tableName === 'Shift');
        expect(audit).toMatchObject({ action: 'UPDATE', changedBy: 'u-owner', reason: 'Past shift correction: Sarah and Angela swapped on the day' });
        expect(audit.beforeValue.employee_id).toBe('EMP-SARAH');
        expect(audit.afterValue.employee_id).toBe('EMP-ANGELA');

        expect(h.published).toHaveLength(0);
        expect(h.refreshed).toEqual([expect.objectContaining({
            startDate: '2026-09-26', endDate: '2026-09-26', employeeIds: ['EMP-SARAH', 'EMP-ANGELA'],
        })]);
        expect(res.body.data.correction.timesheets).toBe('refreshed');
    });

    it('a manager without the switch is refused and nothing is written', async () => {
        h.authUser = { ...MANAGER };
        const res = await put(SWAP_TO_ANGELA);
        expect(res.status).toBe(403);
        expect(shiftWrites()).toHaveLength(0);
    });

    it('a manager the owner allowed can correct', async () => {
        h.authUser = { ...MANAGER };
        h.managerMayCorrect = true;
        const res = await put(SWAP_TO_ANGELA);
        expect(res.status).toBe(200);
        expect(shiftWrites()).toHaveLength(1);
    });

    it('a reason is required', async () => {
        const res = await put({ employee_id: 'EMP-ANGELA', correction: { reason: '' } });
        expect(res.status).toBe(400);
        expect(shiftWrites()).toHaveLength(0);
    });

    it('a day inside an approved or paid payroll period is refused', async () => {
        h.payroll = [{ period_end: '2026-09-27' }];
        const res = await put(SWAP_TO_ANGELA);
        expect(res.status).toBe(409);
        expect(res.body.error).toMatch(/already been approved or paid/);
        expect(shiftWrites()).toHaveLength(0);
    });

    it('a day where either person has an approved timesheet is refused', async () => {
        h.timesheets = [{ employee_id: 'EMP-SARAH', date: '2026-09-26', status: 'approved', paid_in_payroll_id: null }];
        const res = await put(SWAP_TO_ANGELA);
        expect(res.status).toBe(409);
        expect(res.body.error).toMatch(/already approved/);
        expect(shiftWrites()).toHaveLength(0);
    });

    it('a pending timesheet does not block it', async () => {
        h.timesheets = [{ employee_id: 'EMP-SARAH', date: '2026-09-26', status: 'pending', paid_in_payroll_id: null }];
        const res = await put(SWAP_TO_ANGELA);
        expect(res.status).toBe(200);
    });

    it('a past shift cannot be sent back to draft', async () => {
        const res = await put({ shift_status: 'draft', correction: { reason: 'Did not happen after all' } });
        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/back to draft/);
        expect(shiftWrites()).toHaveLength(0);
    });
});

describe('POST /api/shift — adding a shift someone worked unrostered', () => {
    const PAST_NEW = {
        employee_id: 'EMP-ANGELA', roster_id: 'ro-1', shift_date: '2026-09-26', shift_type: 'day',
        start_time: '2026-09-26T09:00:00', end_time: '2026-09-26T13:00:00',
    };

    it('without a correction it is refused exactly as before', async () => {
        const res = await post(PAST_NEW);
        expect(res.status).toBe(400);
        expect(shiftWrites()).toHaveLength(0);
    });

    it('with a reason it is saved published, audited, with no tasks and no rostered notice', async () => {
        const res = await post({ ...PAST_NEW, notify: true, correction: { reason: 'Angela covered the lunch rush' } });
        expect(res.status).toBe(201);
        expect(shiftWrites()[0].payload).toMatchObject({ employee_id: 'EMP-ANGELA', shift_status: 'published' });
        expect(h.audits.find((a) => a.tableName === 'Shift')).toMatchObject({ action: 'INSERT', reason: 'Past shift correction: Angela covered the lunch rush' });
        expect(h.tasksCopied).toHaveLength(0);
        expect(h.published).toHaveLength(0);
        expect(h.refreshed).toHaveLength(1);
    });

    it('must say who worked it', async () => {
        const res = await post({ ...PAST_NEW, employee_id: null, correction: { reason: 'Someone covered it' } });
        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/who worked/);
        expect(shiftWrites()).toHaveLength(0);
    });
});

describe('PUT /api/shift/[id] — a shift that is under way (started, not finished)', () => {
    /** Today 09:00–14:00; it is 10:00 now. */
    const IN_PROGRESS = {
        ...PAST, shift_id: 'sh-now', shift_date: '2026-09-28T00:00:00',
        start_time: '2026-09-28T09:00:00', end_time: '2026-09-28T14:00:00',
    };
    // What the roster dialog sends: every field, times rebuilt from the form.
    const SAME_TIMES = { shift_date: '2026-09-28', start_time: '2026-09-28T09:00:00', end_time: '2026-09-28T14:00:00', shift_type: 'day' };

    beforeEach(() => { h.shift = IN_PROGRESS; });

    it('swapping the person, times unchanged, is ordinary rostering — not "start in the past"', async () => {
        const res = await put({ ...SAME_TIMES, employee_id: 'EMP-ANGELA', shift_status: 'published' });
        expect(res.status).toBe(200);
        expect(shiftWrites()[0].payload).toMatchObject({ employee_id: 'EMP-ANGELA' });
        expect(h.audits.some((a) => a.tableName === 'Shift')).toBe(false);
    });

    it('changing only the end time is allowed', async () => {
        const res = await put({ ...SAME_TIMES, end_time: '2026-09-28T15:00:00', shift_status: 'published' });
        expect(res.status).toBe(200);
        expect(shiftWrites()[0].payload).toMatchObject({ end_time: '2026-09-28T15:00:00' });
    });

    it('moving the start earlier, into the past, still needs a correction', async () => {
        const res = await put({ ...SAME_TIMES, start_time: '2026-09-28T08:00:00' });
        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/start in the past/);
        expect(shiftWrites()).toHaveLength(0);
    });

    it('…and with one it is saved and audited', async () => {
        const res = await put({ ...SAME_TIMES, start_time: '2026-09-28T08:00:00', correction: { reason: 'Came in an hour early' } });
        expect(res.status).toBe(200);
        expect(h.audits.find((a) => a.tableName === 'Shift')).toMatchObject({ reason: 'Past shift correction: Came in an hour early' });
    });
});
