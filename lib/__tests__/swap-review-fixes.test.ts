import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Review fixes for shift swaps:
 *   #8  every status transition is a guarded write; zero rows → 409, no notification
 *   #9  the colleague picker and receiverProblem apply the same rules
 *       (published overlaps only, approved leave excludes)
 *   #10 only the rostered person may offer a shift — any role
 *   #11 offers link to My Shifts; "please approve" has its own type → Approvals
 */

type Result = { data?: unknown; error?: { message: string } | null; count?: number | null };
type Op = { table: string; op: string; payload?: Record<string, unknown>; filters: Array<[string, unknown]> };

const h = vi.hoisted(() => ({
    ops: [] as Op[],
    respond: (() => ({ data: null, error: null })) as (table: string, op: string, filters: Array<[string, unknown]>) => Result,
    authUser: null as Record<string, unknown> | null,
    leave: [] as Array<{ employee_id: string; LeaveType?: { name: string } }>,
}));

function makeQuery(table: string) {
    const filters: Array<[string, unknown]> = [];
    let op = 'select';
    let payload: Record<string, unknown> | undefined;
    const done = () => { h.ops.push({ table, op, payload, filters }); return Promise.resolve(h.respond(table, op, filters)); };
    const f = (name: string) => (c: string, v?: unknown) => { filters.push([`${name}:${c}`, v]); return q; };
    const q: Record<string, unknown> = {
        select: () => q,
        insert: (p: Record<string, unknown>) => { op = 'insert'; payload = p; return q; },
        update: (p: Record<string, unknown>) => { op = 'update'; payload = p; return q; },
        delete: () => { op = 'delete'; return q; },
        eq: f('eq'), neq: f('neq'), in: f('in'), gte: f('gte'), gt: f('gt'), lte: f('lte'), lt: f('lt'), is: f('is'),
        filter: (c: string, o: string, v: unknown) => { filters.push([`filter:${c}:${o}`, v]); return q; },
        or: (c: string) => { filters.push(['or', c]); return q; },
        order: () => q, limit: () => q,
        range: () => done(),
        single: () => done(), maybeSingle: () => done(),
        then: (res: (v: Result) => unknown, rej: (e: unknown) => unknown) => done().then(res, rej),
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
vi.mock('@/lib/permissions', () => ({ requirePermission: async () => h.authUser, hasAccess: () => false }));
vi.mock('@/lib/audit', () => ({ logAudit: async () => undefined }));
vi.mock('@/lib/checklist-engine', () => ({ resyncShiftTasksSafely: async () => undefined }));
vi.mock('@/lib/leave-logic', async (orig) => ({
    ...(await orig<typeof import('@/lib/leave-logic')>()),
    checkShiftConflictWithLeave: async (_b: string, emp: string) => h.leave.filter(l => l.employee_id === emp),
}));
vi.mock('@/lib/push-notifications', () => ({ sendPushNotification: async () => undefined }));

import { NextRequest } from 'next/server';
import { PUT as SWAP_ACTION } from '@/app/api/shifts/swaps/[id]/route';
import { POST as SWAP_CREATE } from '@/app/api/shifts/swaps/route';
import { GET as GET_EMPLOYEES } from '@/app/api/employees/route';
import { receiverProblem, shiftLeaveDays } from '@/lib/swap-rules';
import { getNotificationRoute, type UserRole } from '@/lib/notification-routes';
import type { NotificationType } from '@/lib/notifications';
import { resolveNotificationLink } from '@/lib/notification-links';

const BIZ = 'biz-1';
const MANAGER = { user_id: 'u-mgr', role: 'manager', business_id: BIZ, employee_id: 'EMP-MGR', first_name: 'Alex' };
const ANGELA = { user_id: 'u-angela', role: 'employee', business_id: BIZ, employee_id: 'EMP-ANGELA', first_name: 'Angela' };
const SARAH = { user_id: 'u-sarah', role: 'employee', business_id: BIZ, employee_id: 'EMP-SARAH', first_name: 'Sarah' };
const CHEF = { user_id: 'u-chef', role: 'custom', business_id: BIZ, employee_id: 'EMP-CHEF', first_name: 'Chef' };

/** 28 Sep 2026, 10:00 Sydney. */
const NOW = new Date('2026-09-28T00:00:00Z');
const SHIFT_A = { shift_id: 'sh-a', business_id: BIZ, employee_id: 'EMP-SARAH', shift_status: 'published', shift_date: '2026-09-30T00:00:00', start_time: '2026-09-30T09:00:00', end_time: '2026-09-30T17:00:00' };
const SHIFT_B = { shift_id: 'sh-b', business_id: BIZ, employee_id: 'EMP-ANGELA', shift_status: 'published', shift_date: '2026-10-01T00:00:00', start_time: '2026-10-01T09:00:00', end_time: '2026-10-01T17:00:00' };

const val = (filters: Array<[string, unknown]>, key: string) => filters.find(([k]) => k === key)?.[1];

/** A world where the guarded ShiftSwapRequest write matches `swapRowsChanged` rows. */
function world(swap: Record<string, unknown> | null, swapRowsChanged = 1) {
    const shifts: Record<string, typeof SHIFT_A> = { 'sh-a': SHIFT_A, 'sh-b': SHIFT_B };
    h.respond = (table, op, filters) => {
        if (table === 'ShiftSwapRequest' && op === 'select') return { data: swap, error: null };
        if (table === 'ShiftSwapRequest' && op === 'update') {
            return { data: Array.from({ length: swapRowsChanged }, () => ({ request_id: 'req-1' })), error: null };
        }
        if (table === 'ShiftSwapRequest' && op === 'insert') return { data: { request_id: 'new-req' }, error: null };
        if (table === 'Shift' && op === 'select') {
            const id = val(filters, 'eq:shift_id') as string | undefined;
            if (id) return { data: shifts[id] ?? null, error: shifts[id] ? null : { message: 'not found' } };
            return { data: [], error: null };
        }
        if (table === 'Shift' && op === 'update') return { data: [{ shift_id: val(filters, 'eq:shift_id') }], error: null };
        if (table === 'Employee') {
            const id = val(filters, 'eq:employee_id') as string | undefined;
            if (id) return { data: { employee_id: id, user_id: `u-${id}`, status: 'active', first_name: 'X' }, error: null };
            return { data: [], error: null };
        }
        if (table === 'User') return { data: [{ user_id: 'u-mgr', role: 'manager' }], error: null };
        if (table === 'Business') return { data: {}, error: null };
        return { data: [], error: null };
    };
}

const swapWrites = () => h.ops.filter(o => o.table === 'ShiftSwapRequest' && o.op === 'update');
const shiftWrites = () => h.ops.filter(o => o.table === 'Shift' && o.op === 'update');
const notified = () => h.ops.filter(o => o.table === 'notifications' && o.op === 'insert').flatMap(o => o.payload as unknown as Array<{ type: string }>);

async function act(action: string) {
    const req = new NextRequest('http://localhost/api/shifts/swaps/req-1', { method: 'PUT', body: JSON.stringify({ action }) });
    const res = await SWAP_ACTION(req, { params: Promise.resolve({ id: 'req-1' }) });
    return { status: res.status, body: await res.json() };
}

async function offer(body: unknown) {
    const req = new NextRequest('http://localhost/api/shifts/swaps', { method: 'POST', body: JSON.stringify(body) });
    const res = await SWAP_CREATE(req);
    return { status: res.status, body: await res.json() };
}

beforeEach(() => {
    h.ops = [];
    h.leave = [];
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

describe('#8 — a transition someone else already made is a 409, not a silent success', () => {
    const DIRECT = { request_id: 'req-1', shift_id: 'sh-a', requester_id: 'EMP-SARAH', target_employee_id: 'EMP-ANGELA', status: 'pending_acceptance' };
    const POOL = { request_id: 'req-1', shift_id: 'sh-a', requester_id: 'EMP-SARAH', target_employee_id: null, status: 'pending_acceptance' };
    const AWAITING = { ...DIRECT, status: 'pending_approval' };

    it('a pool claim that loses the race gets 409 and nobody is notified', async () => {
        h.authUser = ANGELA;
        world(POOL, 0);
        const res = await act('accept');
        expect(res.status).toBe(409);
        expect(res.body.error).toMatch(/no longer open.*claimed it, or it was cancelled/);
        expect(swapWrites()[0].filters).toContainEqual(['eq:status', 'pending_acceptance']);
        expect(notified()).toHaveLength(0);
    });

    it('a direct accept after the offer was cancelled gets 409 and nobody is notified', async () => {
        h.authUser = ANGELA;
        world(DIRECT, 0);
        expect((await act('accept')).status).toBe(409);
        expect(notified()).toHaveLength(0);
    });

    it('a decline after the request moved on gets 409', async () => {
        h.authUser = ANGELA;
        world(DIRECT, 0);
        expect((await act('decline')).status).toBe(409);
        expect(notified()).toHaveLength(0);
    });

    it('the winning claim still succeeds and asks managers to approve with its own type', async () => {
        h.authUser = ANGELA;
        world(POOL, 1);
        expect((await act('accept')).status).toBe(200);
        const types = notified().map(n => n.type);
        expect(types).toContain('SHIFT_SWAP_APPROVAL_NEEDED');
        expect(types).not.toContain('SHIFT_SWAP_REQUESTED');
    });

    it('approve claims the decision before moving any shift: lost claim → 409, no shift moves', async () => {
        h.authUser = MANAGER;
        world(AWAITING, 0);
        const res = await act('approve');
        expect(res.status).toBe(409);
        expect(shiftWrites()).toHaveLength(0);
        expect(swapWrites()[0].payload?.status).toBe('approved');
        expect(swapWrites()[0].filters).toContainEqual(['eq:status', 'pending_approval']);
        expect(notified()).toHaveLength(0);
    });

    it('reject after the request was approved or cancelled gets 409 and changes nothing', async () => {
        h.authUser = MANAGER;
        world(AWAITING, 0);
        expect((await act('reject')).status).toBe(409);
        expect(swapWrites()[0].filters).toContainEqual(['eq:status', 'pending_approval']);
        expect(notified()).toHaveLength(0);
    });

    it('cancel after the request was decided gets 409', async () => {
        h.authUser = SARAH;
        world(DIRECT, 0);
        expect((await act('cancel')).status).toBe(409);
    });
});

describe('#10 — only the rostered person may offer a shift, whatever their role', () => {
    it('a custom role cannot offer a colleague\'s shift', async () => {
        h.authUser = CHEF;
        world(null);
        const res = await offer({ shift_id: 'sh-a', target_employee_id: 'EMP-ANGELA' });
        expect(res.status).toBe(403);
        expect(h.ops.some(o => o.table === 'ShiftSwapRequest' && o.op === 'insert')).toBe(false);
    });

    it('a custom role cannot pool a colleague\'s shift either', async () => {
        h.authUser = CHEF;
        world(null);
        expect((await offer({ shift_id: 'sh-a', pool_type: 'transfer' })).status).toBe(403);
    });

    it('a supervisor or manager cannot offer on someone else\'s behalf', async () => {
        for (const role of ['supervisor', 'manager', 'owner']) {
            h.ops = [];
            h.authUser = { ...MANAGER, role };
            world(null);
            expect((await offer({ shift_id: 'sh-a', target_employee_id: 'EMP-ANGELA' })).status).toBe(403);
        }
    });

    it('a caller with no employee profile is refused before anything is read', async () => {
        h.authUser = { ...CHEF, employee_id: undefined };
        world(null);
        expect((await offer({ shift_id: 'sh-a', target_employee_id: 'EMP-ANGELA' })).status).toBe(403);
        expect(h.ops.filter(o => o.table === 'Shift')).toHaveLength(0);
    });

    it('a custom role CAN offer their own shift, filed under their own id', async () => {
        h.authUser = CHEF;
        world(null);
        h.respond = ((base) => (t: string, op: string, f: Array<[string, unknown]>) => {
            if (t === 'Shift' && op === 'select' && val(f, 'eq:shift_id') === 'sh-a') {
                return { data: { ...SHIFT_A, employee_id: 'EMP-CHEF' }, error: null };
            }
            return base(t, op, f);
        })(h.respond);
        const res = await offer({ shift_id: 'sh-a', target_employee_id: 'EMP-ANGELA' });
        expect(res.status).toBe(201);
        const insert = h.ops.find(o => o.table === 'ShiftSwapRequest' && o.op === 'insert');
        expect(insert?.payload?.requester_id).toBe('EMP-CHEF');
    });
});

describe('#9 — picker and swap API apply the same rules', () => {
    /** A Shift table holding one DRAFT overlap for Angela; filters are honoured. */
    const draftOnly = (table: string, _op: string, filters: Array<[string, unknown]>): Result => {
        const rows = [{ shift_id: 'sh-draft', employee_id: 'EMP-ANGELA', shift_status: 'draft' }];
        if (table === 'Employee') return { data: { employee_id: 'EMP-ANGELA', status: 'active' }, error: null };
        if (table === 'Shift') {
            const status = val(filters, 'eq:shift_status');
            return { data: rows.filter(r => !status || r.shift_status === status), error: null };
        }
        return { data: [], error: null };
    };

    it('receiverProblem ignores a DRAFT overlap (published only, like the picker)', async () => {
        h.respond = draftOnly;
        expect(await receiverProblem(client, BIZ, 'EMP-ANGELA', SHIFT_A)).toBeNull();
        const overlapRead = h.ops.find(o => o.table === 'Shift');
        expect(overlapRead?.filters).toContainEqual(['eq:shift_status', 'published']);
    });

    it('receiverProblem still refuses a PUBLISHED overlap', async () => {
        h.respond = (table) => {
            if (table === 'Employee') return { data: { employee_id: 'EMP-ANGELA', status: 'active' }, error: null };
            if (table === 'Shift') return { data: [{ shift_id: 'sh-pub' }], error: null };
            return { data: [], error: null };
        };
        expect(await receiverProblem(client, BIZ, 'EMP-ANGELA', SHIFT_A)).toMatch(/overlaps/);
    });

    const pickerWorld = (leaveError = false) => {
        h.authUser = SARAH;
        h.respond = (table, op, filters) => {
            if (table === 'Shift' && val(filters, 'eq:shift_id')) return { data: SHIFT_A, error: null };
            if (table === 'Shift') return { data: [], error: null }; // no overlaps
            if (table === 'LeaveRequest') {
                if (leaveError) return { data: null, error: { message: 'down' } };
                return { data: [{ employee_id: 'EMP-ANGELA' }], error: null };
            }
            if (table === 'Employee') {
                return {
                    data: [
                        { employee_id: 'EMP-ANGELA', user_id: 'u-angela', first_name: 'Angela', status: 'active' },
                        { employee_id: 'EMP-BEN', user_id: 'u-ben', first_name: 'Ben', status: 'active' },
                    ],
                    error: null,
                };
            }
            return { data: [], error: null };
        };
    };

    it('the picker hides a colleague on approved leave that day', async () => {
        pickerWorld();
        const res = await GET_EMPLOYEES(new NextRequest('http://localhost/api/employees?exclude_conflicts_for_shift=sh-a'));
        const body = await res.json();
        expect(res.status).toBe(200);
        expect(body.data.map((e: { employee_id: string }) => e.employee_id)).toEqual(['EMP-BEN']);
        const leaveRead = h.ops.find(o => o.table === 'LeaveRequest');
        expect(leaveRead?.filters).toContainEqual(['eq:status', 'approved']);
        expect(leaveRead?.filters).toContainEqual(['lte:start_date', '2026-09-30']);
        expect(leaveRead?.filters).toContainEqual(['gte:end_date', '2026-09-30']);
    });

    it('the picker fails closed when leave cannot be read', async () => {
        pickerWorld(true);
        const res = await GET_EMPLOYEES(new NextRequest('http://localhost/api/employees?exclude_conflicts_for_shift=sh-a'));
        expect(res.status).toBe(503);
    });

    it('shiftLeaveDays covers both days of an overnight shift, but not a midnight end', () => {
        expect(shiftLeaveDays({ start_time: '2026-09-30T22:00:00', end_time: '2026-10-01T06:00:00' }))
            .toEqual({ firstDay: '2026-09-30', lastDay: '2026-10-01' });
        expect(shiftLeaveDays({ start_time: '2026-09-30T16:00:00', end_time: '2026-10-01T00:00:00' }))
            .toEqual({ firstDay: '2026-09-30', lastDay: '2026-09-30' });
    });
});

describe('#11 / #17 — swap notification links', () => {
    const land = (type: NotificationType, role: UserRole) => resolveNotificationLink(getNotificationRoute(type, 'req-1', role), role);

    it('an offer made TO someone lands on their own My Shifts', () => {
        expect(land('SHIFT_SWAP_REQUESTED', 'employee')).toBe('/employee/shifts?tab=swaps');
        expect(land('SHIFT_SWAP_REQUESTED', 'manager')).toBe('/manager/shifts?tab=swaps');
        expect(land('SHIFT_SWAP_REQUESTED', 'custom')).toBe('/manager/shifts?tab=swaps');
        expect(land('SHIFT_TRANSFER_OFFERED', 'manager')).toBe('/manager/shifts?tab=transfers');
        expect(land('SHIFT_TRANSFER_OFFERED', 'employee')).toBe('/employee/shifts?tab=transfers');
        expect(land('SHIFT_POOL_AVAILABLE', 'custom')).toBe('/manager/shifts?tab=pool');
    });

    it('"please approve" lands on Approvals, the only page that acts on pending_approval', () => {
        expect(land('SHIFT_SWAP_APPROVAL_NEEDED', 'manager')).toBe('/manager/approvals?tab=swaps');
        expect(land('SHIFT_SWAP_APPROVAL_NEEDED', 'owner')).toBe('/owner/approvals?tab=swaps');
    });
});
