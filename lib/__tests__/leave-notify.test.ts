import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { NextRequest } from 'next/server';

/**
 * Leave notifications and the roster-aware approval (LEAVE_REPORT.md D1–D3,
 * implemented 2026-09-10).
 *
 * Before this: no leave notification existed at all, and approval never
 * looked at the roster, so approved leave and a published shift could sit on
 * the same day with nothing flagging it. Now:
 *   - a new request tells the owners (and managers, per the business toggle);
 *     a manager's own request tells owners only, because only an owner may
 *     decide it;
 *   - being rostered no longer refuses the request — the shifts ride along;
 *   - approving over rostered shifts needs an explicit acknowledgement, and
 *     releases those shifts back to the roster BEFORE marking the leave
 *     approved;
 *   - the employee hears the outcome, with the reason if refused;
 *   - a failed roster read is a 503, never "no conflict".
 */

process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co';

type Result = { data?: unknown; error?: { message: string } | null };
type Op = { table: string; op: string; payload?: any; filters: Array<[string, string, unknown]> };

let ops: Op[] = [];
let tables: Record<string, Result> = {};           // list-shaped reads (awaited chain)
let singles: Record<string, Result> = {};          // .single() / .maybeSingle() reads
let tablesByOp: Record<string, Partial<Record<string, Result>>> = {};
let authUser: any;
let notifications: any[] = [];
let audits: any[] = [];

function makeQuery(table: string) {
    const op: Op = { table, op: 'select', filters: [] };
    ops.push(op);
    const listResult = () => tablesByOp[table]?.[op.op] ?? tables[table] ?? { data: [], error: null };
    const singleResult = () => tablesByOp[table]?.[op.op] ?? singles[table] ?? { data: null, error: null };
    const q: Record<string, unknown> = {
        select: () => q,
        insert: (p: any) => { op.op = 'insert'; op.payload = p; return q; },
        update: (p: any) => { op.op = 'update'; op.payload = p; return q; },
        eq: (c: string, v: unknown) => { op.filters.push(['eq', c, v]); return q; },
        in: (c: string, v: unknown) => { op.filters.push(['in', c, v]); return q; },
        gte: (c: string, v: unknown) => { op.filters.push(['gte', c, v]); return q; },
        lte: (c: string, v: unknown) => { op.filters.push(['lte', c, v]); return q; },
        order: () => q,
        single: () => Promise.resolve(singleResult()),
        maybeSingle: () => Promise.resolve(singleResult()),
        then: (res: (v: Result) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(listResult()).then(res, rej),
    };
    return q;
}

vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ from: (t: string) => makeQuery(t) }) }));
vi.mock('@/lib/auth', () => ({ getAuthUser: async () => authUser, requireRole: async () => authUser, getBusinessTimezone: async () => 'Australia/Sydney' }));
// Real "has it started" rule; the manager notification about released shifts is captured.
const released = vi.hoisted(() => ({ calls: [] as any[], beingWorked: new Set<string>() }));
vi.mock('@/lib/roster-release', async (orig) => ({
    ...(await orig<typeof import('@/lib/roster-release')>()),
    notifyShiftsReleased: async (_db: unknown, params: any) => { released.calls.push(params); },
    // Work evidence (clock-ins, ticked tasks) is covered by roster-rules and
    // roster-modules tests; here every upcoming shift counts as not yet worked
    // unless a test marks it.
    screenReleasableShifts: async (_db: unknown, _biz: string, shifts: any[]) => ({
        releasable: shifts.filter(s => !released.beingWorked.has(s.shift_id)),
        kept: shifts.filter(s => released.beingWorked.has(s.shift_id)).map(s => ({ ...s, reason: 'being_worked' })),
    }),
    cancelPendingSwaps: async () => 0,
}));
vi.mock('@/lib/permissions', () => ({ requirePermission: async () => authUser, hasAccess: () => false }));
vi.mock('@/lib/audit', () => ({ logAudit: async (p: any) => { audits.push(p); } }));
vi.mock('@/lib/notifications', () => ({
    createNotification: async (p: any) => { notifications.push(p); return { success: true }; },
}));

import { POST as CREATE_LEAVE } from '@/app/api/leave/route';
import { PUT as DECIDE_LEAVE } from '@/app/api/leave/[id]/route';
import { getNotificationRoute } from '@/lib/notification-routes';
import { ROSTER_CHECK_FAILED_MESSAGE } from '@/lib/leave-logic';

const EMPLOYEE = { user_id: 'u-emp', role: 'employee', business_id: 'biz-1', employee_id: 'BVL0002', first_name: 'Mia' };
const MANAGER = { user_id: 'u-mgr', role: 'manager', business_id: 'biz-1', employee_id: 'BVL0001', first_name: 'Sam' };

// shift_date in the shape PostgREST actually returns for the timestamp column.
const SHIFT_MON = { shift_id: 's-mon', employee_id: 'BVL0002', shift_date: '2026-09-07T00:00:00', start_time: '2026-09-07T09:00:00', end_time: '2026-09-07T17:00:00', shift_status: 'published' };
const SHIFT_TUE = { shift_id: 's-tue', employee_id: 'BVL0002', shift_date: '2026-09-08T00:00:00', start_time: '2026-09-08T09:00:00', end_time: '2026-09-08T17:00:00', shift_status: 'draft' };

async function call(handler: (r: NextRequest, ctx?: any) => Promise<Response>, body: unknown, id?: string) {
    const req = { json: async () => body, url: 'http://localhost/api', headers: new Headers() } as unknown as NextRequest;
    const res = await handler(req, id ? { params: Promise.resolve({ id }) } : undefined);
    return { status: res.status, body: (await res.json()) as any };
}

const opsFor = (table: string, op: string) => ops.filter(o => o.table === table && o.op === op);

beforeEach(() => {
    ops = []; tables = {}; singles = {}; tablesByOp = {}; notifications = []; audits = [];
    released.calls = [];
    released.beingWorked = new Set();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // The fixture shifts are 7–8 Sep 2026. Only shifts that have not started
    // are released on approval, so the clock is pinned before them.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-09-01T00:00:00Z'));
});

afterEach(() => {
    vi.useRealTimers();
});

// ───────────────────────── POST /api/leave ─────────────────────────

function setupCreate() {
    authUser = EMPLOYEE;
    singles.LeaveType = { data: { leave_type_id: 'lt-annual', name: 'Annual Leave', requires_doc: false }, error: null };
    singles.Employee = { data: { first_name: 'Mia', last_name: 'Nguyen', user_id: 'u-emp' }, error: null };
    singles.User = { data: { role: 'employee' }, error: null };                        // the target's role
    tables.User = { data: [{ user_id: 'u-owner' }, { user_id: 'u-mgr' }], error: null }; // the reviewers
    tables.Shift = { data: [], error: null };
    tablesByOp.LeaveRequest = { insert: { data: { request_id: 'lr-1', start_date: '2026-09-07', end_date: '2026-09-08' }, error: null } };
}

const request = (over: Record<string, unknown> = {}) => ({
    leave_type_id: 'lt-annual', start_date: '2026-09-07', end_date: '2026-09-08', total_hours: 15.2, ...over,
});

describe('POST /api/leave — the people who decide it are told', () => {
    beforeEach(setupCreate);

    it('notifies owners and managers with LEAVE_REQUESTED, naming the person, type, dates and hours', async () => {
        const res = await call(CREATE_LEAVE, request());

        expect(res.status).toBe(201);
        expect(notifications).toHaveLength(1);
        expect(notifications[0]).toMatchObject({
            type: 'LEAVE_REQUESTED',
            business_id: 'biz-1',
            actor_id: 'u-emp',
            user_ids: ['u-owner', 'u-mgr'],
            entity_id: 'lr-1',
            entity_type: 'leave_request',
        });
        expect(notifications[0].message).toMatch(/Mia Nguyen has requested Annual Leave for 7 Sep\w* – 8 Sep\w* 2026 \(15\.2h\)\./);
        expect(notifications[0].message).not.toMatch(/rostered/);
    });

    it("a manager's own request goes to owners only — nobody else may decide it", async () => {
        authUser = MANAGER;
        singles.User = { data: { role: 'manager' }, error: null };
        tables.User = { data: [{ user_id: 'u-owner' }], error: null };

        const res = await call(CREATE_LEAVE, request());

        expect(res.status).toBe(201);
        const reviewerRead = opsFor('User', 'select').find(o => o.filters.some(f => f[0] === 'in'));
        expect(reviewerRead!.filters).toContainEqual(['in', 'role', ['owner']]);
        expect(notifications[0].user_ids).toEqual(['u-owner']);
    });

    it('never notifies the person who filed it', async () => {
        authUser = MANAGER; // filing on behalf of BVL0002
        tables.User = { data: [{ user_id: 'u-owner' }, { user_id: 'u-mgr' }], error: null };

        await call(CREATE_LEAVE, request({ employee_id: 'BVL0002' }));

        expect(notifications[0].user_ids).toEqual(['u-owner']);
    });

    it('being rostered no longer refuses the request — the shifts ride along for the reviewer', async () => {
        tables.Shift = { data: [SHIFT_MON, SHIFT_TUE], error: null };

        const res = await call(CREATE_LEAVE, request());

        expect(res.status).toBe(201);                                    // was 409
        expect(opsFor('LeaveRequest', 'insert')).toHaveLength(1);
        expect(res.body.data.conflicting_shifts.map((s: any) => s.shift_id)).toEqual(['s-mon', 's-tue']);
        expect(res.body.message).toMatch(/You are rostered on 7 Sep\w*, 8 Sep\w*/);
        expect(notifications[0].message).toMatch(/They are rostered on 7 Sep\w*, 8 Sep\w*\./);
    });

    it('refuses with 503 when the roster cannot be read — not "no conflict"', async () => {
        tables.Shift = { data: null, error: { message: 'connection reset' } };

        const res = await call(CREATE_LEAVE, request());

        expect(res.status).toBe(503);
        expect(res.body.error).toBe(ROSTER_CHECK_FAILED_MESSAGE);
        expect(opsFor('LeaveRequest', 'insert')).toHaveLength(0);
        expect(notifications).toHaveLength(0);
    });

    it('a notification failure does not fail the request', async () => {
        tables.User = { data: null, error: { message: 'boom' } };

        const res = await call(CREATE_LEAVE, request());

        expect(res.status).toBe(201);
        expect(notifications).toHaveLength(0);
    });
});

// ───────────────────────── PUT /api/leave/[id] ─────────────────────────

const PENDING = {
    request_id: 'lr-1', employee_id: 'BVL0002', leave_type_id: 'lt-annual', business_id: 'biz-1',
    start_date: '2026-09-07', end_date: '2026-09-08', total_hours: 15.2, status: 'pending',
    reason: null, paid_in_payroll_id: null,
};

function setupDecide() {
    authUser = MANAGER;
    singles.LeaveRequest = { data: PENDING, error: null };
    singles.Employee = { data: { user_id: 'u-emp' }, error: null };
    singles.User = { data: { role: 'employee' }, error: null };
    singles.LeaveType = { data: { name: 'Annual Leave' }, error: null };
    singles.LeaveBalance = { data: { balance_id: 'b-1', pending_hours: 0 }, error: null };
    tables.Shift = { data: [], error: null };
    tablesByOp.LeaveRequest = { update: { data: { ...PENDING, status: 'approved' }, error: null } };
    tablesByOp.Shift = { update: { data: null, error: null } };
}

describe('PUT /api/leave/[id] — the employee hears the outcome', () => {
    beforeEach(setupDecide);

    it('approval with no rostered shifts: LEAVE_APPROVED, nothing released', async () => {
        const res = await call(DECIDE_LEAVE, { status: 'approved' }, 'lr-1');

        expect(res.status).toBe(200);
        expect(res.body.data.released_shift_ids).toEqual([]);
        expect(opsFor('Shift', 'update')).toHaveLength(0);
        expect(notifications).toHaveLength(1);
        expect(notifications[0]).toMatchObject({ type: 'LEAVE_APPROVED', user_ids: ['u-emp'], actor_id: 'u-mgr', entity_id: 'lr-1' });
        expect(notifications[0].message).toMatch(/^Your Annual Leave for 7 Sep\w* – 8 Sep\w* 2026 was approved\.$/);
    });

    it('rejection carries the reason to the employee', async () => {
        tablesByOp.LeaveRequest = { update: { data: { ...PENDING, status: 'rejected' }, error: null } };

        const res = await call(DECIDE_LEAVE, { status: 'rejected', rejection_reason: 'Short-staffed that week' }, 'lr-1');

        expect(res.status).toBe(200);
        expect(notifications[0]).toMatchObject({ type: 'LEAVE_REJECTED', user_ids: ['u-emp'], title: 'Leave not approved' });
        expect(notifications[0].message).toMatch(/was not approved\. Reason: Short-staffed that week$/);
    });

    it('someone with no login gets no notification, and the decision still stands', async () => {
        singles.Employee = { data: { user_id: null }, error: null };

        const res = await call(DECIDE_LEAVE, { status: 'approved' }, 'lr-1');

        expect(res.status).toBe(200);
        expect(notifications).toHaveLength(0);
    });
});

describe('PUT /api/leave/[id] — approving over rostered shifts is decided with the shifts in view', () => {
    beforeEach(() => {
        setupDecide();
        tables.Shift = { data: [SHIFT_MON, SHIFT_TUE], error: null };
    });

    it('refuses (409) without an acknowledgement, and hands back the shifts', async () => {
        const res = await call(DECIDE_LEAVE, { status: 'approved' }, 'lr-1');

        expect(res.status).toBe(409);
        expect(res.body.error).toMatch(/^Approving will leave 2 rostered shifts uncovered on 7 Sep\w*, 8 Sep\w*\./);
        expect(res.body.requires_acknowledgement).toBe(true);
        expect(res.body.conflicting_shifts.map((s: any) => s.shift_id)).toEqual(['s-mon', 's-tue']);
        expect(opsFor('LeaveRequest', 'update')).toHaveLength(0);
        expect(opsFor('Shift', 'update')).toHaveLength(0);
        expect(notifications).toHaveLength(0);
    });

    it('with acknowledgement: releases the shifts FIRST, then approves, audits each, and tells the employee', async () => {
        const res = await call(DECIDE_LEAVE, { status: 'approved', acknowledge_shift_conflicts: true }, 'lr-1');

        expect(res.status).toBe(200);

        const release = opsFor('Shift', 'update')[0];
        expect(release.payload).toMatchObject({ employee_id: null });
        expect(release.filters).toContainEqual(['in', 'shift_id', ['s-mon', 's-tue']]);
        expect(release.filters).toContainEqual(['eq', 'business_id', 'biz-1']);

        // Order: the shift release is written before the leave row changes.
        const releaseIdx = ops.indexOf(release);
        const approveIdx = ops.indexOf(opsFor('LeaveRequest', 'update')[0]);
        expect(releaseIdx).toBeLessThan(approveIdx);

        expect(res.body.data.released_shift_ids).toEqual(['s-mon', 's-tue']);
        expect(res.body.message).toMatch(/2 shifts released from the roster/);

        const shiftAudits = audits.filter(a => a.tableName === 'Shift');
        expect(shiftAudits.map(a => a.recordId)).toEqual(['s-mon', 's-tue']);
        expect(shiftAudits[0]).toMatchObject({ action: 'UPDATE', afterValue: { employee_id: null } });
        expect(shiftAudits[0].reason).toMatch(/leave request lr-1 approved/);

        expect(notifications[0].type).toBe('LEAVE_APPROVED');
        expect(notifications[0].message).toMatch(/2 rostered shifts on 7 Sep\w*, 8 Sep\w* were taken off your roster\./);
    });

    it('tells the roster builders which shifts are now open', async () => {
        await call(DECIDE_LEAVE, { status: 'approved', acknowledge_shift_conflicts: true }, 'lr-1');

        expect(released.calls).toHaveLength(1);
        expect(released.calls[0].shifts.map((s: any) => s.shift_id)).toEqual(['s-mon', 's-tue']);
        expect(released.calls[0].why).toMatch(/leave approved/);
    });

    it('policy B: a shift that has already started is kept, only upcoming ones are released', async () => {
        // 10:00 Sydney on Mon 7 Sep: Monday's 09:00 shift is under way.
        vi.setSystemTime(new Date('2026-09-07T00:00:00Z'));

        const res = await call(DECIDE_LEAVE, { status: 'approved', acknowledge_shift_conflicts: true }, 'lr-1');

        expect(res.status).toBe(200);
        const release = opsFor('Shift', 'update')[0];
        expect(release.filters).toContainEqual(['in', 'shift_id', ['s-tue']]);
        expect(res.body.data.released_shift_ids).toEqual(['s-tue']);
    });

    it('keeps a shift the person is already working (clocked in early / tasks ticked)', async () => {
        released.beingWorked = new Set(['s-mon']);

        const res = await call(DECIDE_LEAVE, { status: 'approved', acknowledge_shift_conflicts: true }, 'lr-1');

        expect(res.status).toBe(200);
        expect(res.body.data.released_shift_ids).toEqual(['s-tue']);
    });

    it('if the shifts cannot be released, the leave is NOT approved', async () => {
        tablesByOp.Shift = { update: { data: null, error: { message: 'permission denied' } } };

        const res = await call(DECIDE_LEAVE, { status: 'approved', acknowledge_shift_conflicts: true }, 'lr-1');

        expect(res.status).toBe(500);
        expect(opsFor('LeaveRequest', 'update')).toHaveLength(0);
        expect(notifications).toHaveLength(0);
    });

    it('a failed roster read is a 503, and nothing changes', async () => {
        tables.Shift = { data: null, error: { message: 'timeout' } };

        const res = await call(DECIDE_LEAVE, { status: 'approved', acknowledge_shift_conflicts: true }, 'lr-1');

        expect(res.status).toBe(503);
        expect(res.body.error).toBe(ROSTER_CHECK_FAILED_MESSAGE);
        expect(opsFor('LeaveRequest', 'update')).toHaveLength(0);
        expect(opsFor('Shift', 'update')).toHaveLength(0);
    });

    it('rejecting never touches the roster', async () => {
        tablesByOp.LeaveRequest = { update: { data: { ...PENDING, status: 'rejected' }, error: null } };

        const res = await call(DECIDE_LEAVE, { status: 'rejected' }, 'lr-1');

        expect(res.status).toBe(200);
        expect(opsFor('Shift', 'select')).toHaveLength(0);
        expect(opsFor('Shift', 'update')).toHaveLength(0);
    });
});

describe('where a leave notification lands', () => {
    it('a request goes to the Leave page of whoever decides it; an outcome to the employee\'s own', () => {
        expect(getNotificationRoute('LEAVE_REQUESTED', 'lr-1', 'owner')).toBe('/owner/leave');
        expect(getNotificationRoute('LEAVE_REQUESTED', 'lr-1', 'manager')).toBe('/manager/leave');
        expect(getNotificationRoute('LEAVE_REQUESTED', 'lr-1', 'employee')).toBeNull();
        expect(getNotificationRoute('LEAVE_APPROVED', 'lr-1', 'employee')).toBe('/employee/leave');
        expect(getNotificationRoute('LEAVE_REJECTED', 'lr-1', 'employee')).toBe('/employee/leave');
        // A custom role cannot open /employee/*; it is routed to the shared /manager twin.
        expect(getNotificationRoute('LEAVE_APPROVED', 'lr-1', 'custom')).toBe('/manager/leave');
    });
});
