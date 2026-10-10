import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * ROSTER_AUDIT.md — downstream modules that follow the roster:
 *   5.5–5.7  swaps: state machine, re-validation on approval, safe two-shift move
 *   5.8/5.9  reminders: overnight clock-out, per-occurrence dedupe
 *   5.10     friendly notification text, no-op updates stay silent
 *   5.2/5.13 deactivation releases future shifts; hard delete refuses history
 *   9.20     the managers switch never silences a party to the event
 *   9.21     notification links resolve to pages that exist
 *
 * One scriptable Supabase fake: `respond(table, op, filters)` decides each
 * result, and every call is recorded.
 */

type Result = { data?: unknown; error?: { message: string } | null; count?: number | null };
type Op = { table: string; op: string; payload?: any; filters: Array<[string, unknown]> };

const h = vi.hoisted(() => ({
    ops: [] as Op[],
    respond: (() => ({ data: null, error: null })) as (table: string, op: string, filters: Array<[string, unknown]>) => Result,
    authUser: null as any,
    notifications: [] as any[],
    leave: [] as any[],
}));

function makeQuery(table: string) {
    const filters: Array<[string, unknown]> = [];
    let op = 'select';
    let payload: any;
    const done = () => { h.ops.push({ table, op, payload, filters }); return Promise.resolve(h.respond(table, op, filters)); };
    const f = (name: string) => (c: string, v?: unknown, w?: unknown) => { filters.push([`${name}:${c}`, w !== undefined ? [v, w] : v]); return q; };
    const q: any = {
        select: (_c?: string, opts?: any) => { if (op === 'select' && opts?.head) op = 'count'; return q; },
        insert: (p: any) => { op = 'insert'; payload = p; return q; },
        update: (p: any) => { op = 'update'; payload = p; return q; },
        delete: () => { op = 'delete'; return q; },
        upsert: (p: any) => { op = 'upsert'; payload = p; return q; },
        eq: f('eq'), neq: f('neq'), in: f('in'), gte: f('gte'), gt: f('gt'), lte: f('lte'), lt: f('lt'),
        is: f('is'), not: f('not'), or: (c: string) => { filters.push(['or', c]); return q; },
        order: () => q, limit: () => q,
        range: () => done(),
        single: () => done(), maybeSingle: () => done(),
        then: (res: any, rej: any) => done().then(res, rej),
    };
    return q;
}
const client = { from: (t: string) => makeQuery(t), auth: { admin: { updateUserById: async () => ({ error: null }), deleteUser: async () => ({}) } } };

vi.mock('@/lib/supabase/server', () => ({ createClient: async () => client }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => client }));
vi.mock('@/lib/auth', () => ({
    getAuthUser: async () => h.authUser,
    requireRole: async () => h.authUser,
    getBusinessTimezone: async () => 'Australia/Sydney',
    syncUserMetadata: async () => true,
}));
vi.mock('@/lib/permissions', () => ({
    requirePermission: async () => h.authUser,
    getScopedAuthUser: async () => h.authUser,
    hasAccess: () => false,
}));
vi.mock('@/lib/audit', () => ({ logAudit: async () => undefined }));
vi.mock('@/lib/checklist-engine', () => ({ resyncShiftTasksSafely: async () => undefined }));
vi.mock('@/lib/leave-logic', async (orig) => ({
    ...(await orig<typeof import('@/lib/leave-logic')>()),
    checkShiftConflictWithLeave: async (_b: string, emp: string) => h.leave.filter(l => l.employee_id === emp),
}));
vi.mock('@/lib/push-notifications', () => ({ sendPushNotification: async () => undefined }));

import { PUT as SWAP_ACTION } from '@/app/api/shifts/swaps/[id]/route';
import { POST as SWAP_CREATE, GET as SWAP_LIST } from '@/app/api/shifts/swaps/route';
import { DELETE as EMPLOYEE_DELETE } from '@/app/api/employees/[id]/route';
import { POST as REMINDERS } from '@/app/api/cron/shift-reminders/route';
import { createNotification, formatShiftDay, formatShiftTimes, shiftTimesChanged } from '@/lib/notifications';
import { resolveNotificationLink } from '@/lib/notification-links';
import { futureShiftsOnly, releaseFutureShifts, describeShifts, cancelPendingSwaps } from '@/lib/roster-release';
import { deleteRostersQuietly } from '@/lib/roster-guards';
import { DELETE as SHIFT_DELETE, PUT as SHIFT_PUT } from '@/app/api/shift/[id]/route';
import { POST as DELETE_MANY } from '@/app/api/shift/delete-many/route';
import { isSwapStale, offerTimingError, shiftsOverlap } from '@/lib/swap-rules';
import { NextRequest } from 'next/server';

const BIZ = 'biz-1';
const MANAGER = { user_id: 'u-mgr', role: 'manager', business_id: BIZ, employee_id: 'EMP-MGR', first_name: 'Alex' };
const ANGELA = { user_id: 'u-angela', role: 'employee', business_id: BIZ, employee_id: 'EMP-ANGELA', first_name: 'Angela' };
const SARAH = { user_id: 'u-sarah', role: 'employee', business_id: BIZ, employee_id: 'EMP-SARAH', first_name: 'Sarah' };

/** 28 Sep 2026, 10:00 Sydney (AEST). */
const NOW = new Date('2026-09-28T00:00:00Z');

const SHIFT_A = { shift_id: 'sh-a', business_id: BIZ, employee_id: 'EMP-SARAH', shift_status: 'published', shift_date: '2026-09-30T00:00:00', start_time: '2026-09-30T09:00:00', end_time: '2026-09-30T17:00:00' };
const SHIFT_B = { shift_id: 'sh-b', business_id: BIZ, employee_id: 'EMP-ANGELA', shift_status: 'published', shift_date: '2026-10-01T00:00:00', start_time: '2026-10-01T09:00:00', end_time: '2026-10-01T17:00:00' };

const filterVal = (filters: Array<[string, unknown]>, key: string) => filters.find(([k]) => k === key)?.[1];

function swapWorld(opts: {
    swap: Record<string, unknown>;
    shifts?: Record<string, any>;
    employees?: Record<string, any>;
    clashes?: any[];
    shiftUpdate?: (filters: Array<[string, unknown]>) => Result;
    /** Result of a guarded ShiftSwapRequest status write; default: one row changed. */
    swapUpdate?: (filters: Array<[string, unknown]>) => Result;
}) {
    const shifts = opts.shifts ?? { 'sh-a': SHIFT_A, 'sh-b': SHIFT_B };
    const employees = opts.employees ?? {
        'EMP-SARAH': { employee_id: 'EMP-SARAH', user_id: 'u-sarah', status: 'active' },
        'EMP-ANGELA': { employee_id: 'EMP-ANGELA', user_id: 'u-angela', status: 'active' },
    };
    h.respond = (table, op, filters) => {
        if (table === 'ShiftSwapRequest' && op === 'select') return { data: opts.swap, error: null };
        if (table === 'ShiftSwapRequest' && op === 'update') {
            return opts.swapUpdate ? opts.swapUpdate(filters) : { data: [{ request_id: 'req-1' }], error: null };
        }
        if (table === 'ShiftSwapRequest') return { data: null, error: null };
        if (table === 'Shift' && op === 'select') {
            const id = filterVal(filters, 'eq:shift_id') as string | undefined;
            if (id) return { data: shifts[id] ?? null, error: shifts[id] ? null : { message: 'not found' } };
            return { data: opts.clashes ?? [], error: null }; // overlap query
        }
        if (table === 'Shift' && op === 'update') {
            return opts.shiftUpdate ? opts.shiftUpdate(filters) : { data: [{ shift_id: filterVal(filters, 'eq:shift_id') }], error: null };
        }
        if (table === 'Employee') {
            const id = filterVal(filters, 'eq:employee_id') as string | undefined;
            if (id) return { data: employees[id] ?? null, error: null };
            return { data: Object.values(employees), error: null };
        }
        if (table === 'User') return { data: [{ user_id: 'u-mgr', role: 'manager' }], error: null };
        return { data: null, error: null };
    };
}

async function act(action: string, id = 'req-1') {
    const req = new NextRequest(`http://localhost/api/shifts/swaps/${id}`, { method: 'PUT', body: JSON.stringify({ action }) });
    const res = await SWAP_ACTION(req, { params: Promise.resolve({ id }) });
    return { status: res.status, body: await res.json() };
}

const shiftUpdates = () => h.ops.filter(o => o.table === 'Shift' && o.op === 'update');
const swapUpdates = () => h.ops.filter(o => o.table === 'ShiftSwapRequest' && o.op === 'update');

beforeEach(() => {
    h.ops = [];
    h.notifications = [];
    h.leave = [];
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

describe('5.5 — each swap action is valid in one state only', () => {
    for (const status of ['approved', 'rejected', 'expired', 'cancelled', 'pending_approval']) {
        it(`accept is refused on a ${status} request (it cannot be reopened)`, async () => {
            h.authUser = ANGELA;
            swapWorld({ swap: { request_id: 'req-1', shift_id: 'sh-a', requester_id: 'EMP-SARAH', target_employee_id: 'EMP-ANGELA', status } });
            const { status: code } = await act('accept');
            expect(code).toBe(400);
            expect(swapUpdates()).toHaveLength(0);
        });
    }

    it('approve is refused unless pending_approval', async () => {
        h.authUser = MANAGER;
        swapWorld({ swap: { request_id: 'req-1', shift_id: 'sh-a', requester_id: 'EMP-SARAH', target_employee_id: 'EMP-ANGELA', status: 'pending_acceptance' } });
        expect((await act('approve')).status).toBe(400);
        expect(shiftUpdates()).toHaveLength(0);
    });

    it('cancel marks a pending request cancelled instead of deleting it', async () => {
        h.authUser = SARAH;
        swapWorld({ swap: { request_id: 'req-1', shift_id: 'sh-a', requester_id: 'EMP-SARAH', target_employee_id: 'EMP-ANGELA', status: 'pending_acceptance' } });
        expect((await act('cancel')).status).toBe(200);
        expect(swapUpdates()[0].payload).toMatchObject({ status: 'cancelled' });
        expect(h.ops.some(o => o.op === 'delete')).toBe(false);
    });

    it('cancel refuses an approved request: it stays as history', async () => {
        h.authUser = SARAH;
        swapWorld({ swap: { request_id: 'req-1', shift_id: 'sh-a', requester_id: 'EMP-SARAH', target_employee_id: 'EMP-ANGELA', status: 'approved' } });
        expect((await act('cancel')).status).toBe(400);
        expect(swapUpdates()).toHaveLength(0);
    });

    it('accepting after the shift started expires the request', async () => {
        h.authUser = ANGELA;
        swapWorld({
            swap: { request_id: 'req-1', shift_id: 'sh-a', requester_id: 'EMP-SARAH', target_employee_id: 'EMP-ANGELA', status: 'pending_acceptance' },
            shifts: { 'sh-a': { ...SHIFT_A, start_time: '2026-09-28T09:00:00', end_time: '2026-09-28T17:00:00' } },
        });
        const res = await act('accept');
        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/already started|expired/);
        expect(swapUpdates()[0].payload).toMatchObject({ status: 'expired' });
    });
});

describe('5.6 — approval re-checks the shifts as they are now', () => {
    const PENDING_SWAP = { request_id: 'req-1', shift_id: 'sh-a', target_shift_id: 'sh-b', requester_id: 'EMP-SARAH', target_employee_id: 'EMP-ANGELA', status: 'pending_approval' };

    beforeEach(() => { h.authUser = MANAGER; });

    it('approves a valid two-way swap, moving both shifts guarded on their owners', async () => {
        swapWorld({ swap: PENDING_SWAP });
        const res = await act('approve');
        expect(res.status).toBe(200);
        const [first, second] = shiftUpdates();
        expect(first.payload.employee_id).toBe('EMP-ANGELA');
        expect(first.filters).toContainEqual(['eq:employee_id', 'EMP-SARAH']);
        expect(second.payload.employee_id).toBe('EMP-SARAH');
        expect(second.filters).toContainEqual(['eq:employee_id', 'EMP-ANGELA']);
        expect(swapUpdates().at(-1)?.payload.status).toBe('approved');
    });

    it('refuses when the shift was reassigned to someone else after the request', async () => {
        swapWorld({ swap: PENDING_SWAP, shifts: { 'sh-a': { ...SHIFT_A, employee_id: 'EMP-CHRIS' }, 'sh-b': SHIFT_B } });
        expect((await act('approve')).status).toBe(409);
        expect(shiftUpdates()).toHaveLength(0);
    });

    it('refuses when the target shift no longer belongs to the target', async () => {
        swapWorld({ swap: PENDING_SWAP, shifts: { 'sh-a': SHIFT_A, 'sh-b': { ...SHIFT_B, employee_id: 'EMP-CHRIS' } } });
        expect((await act('approve')).status).toBe(409);
    });

    it('refuses when the receiving colleague is now inactive', async () => {
        swapWorld({
            swap: PENDING_SWAP,
            employees: {
                'EMP-SARAH': { employee_id: 'EMP-SARAH', user_id: 'u-sarah', status: 'active' },
                'EMP-ANGELA': { employee_id: 'EMP-ANGELA', user_id: 'u-angela', status: 'inactive' },
            },
        });
        const res = await act('approve');
        expect(res.status).toBe(409);
        expect(res.body.error).toMatch(/no longer active/);
    });

    it('refuses when the receiver now has approved leave that day', async () => {
        h.leave = [{ employee_id: 'EMP-ANGELA', LeaveType: { name: 'Annual Leave' } }];
        swapWorld({ swap: PENDING_SWAP });
        const res = await act('approve');
        expect(res.status).toBe(409);
        expect(res.body.error).toMatch(/Annual Leave/);
    });

    it('refuses when the receiver now has an overlapping shift', async () => {
        swapWorld({ swap: PENDING_SWAP, clashes: [{ shift_id: 'sh-other' }] });
        expect((await act('approve')).status).toBe(409);
    });

    it('refuses a draft (unpublished) shift', async () => {
        swapWorld({ swap: PENDING_SWAP, shifts: { 'sh-a': { ...SHIFT_A, shift_status: 'draft' }, 'sh-b': SHIFT_B } });
        expect((await act('approve')).status).toBe(409);
    });

    it('if the second move fails, the first is reverted and nothing is approved', async () => {
        let n = 0;
        swapWorld({
            swap: PENDING_SWAP,
            shiftUpdate: () => (++n === 2 ? { data: null, error: { message: 'boom' } } : { data: [{ shift_id: 'x' }], error: null }),
        });
        const res = await act('approve');
        expect(res.status).toBe(400);
        const updates = shiftUpdates();
        expect(updates).toHaveLength(3);
        expect(updates[2].payload.employee_id).toBe('EMP-SARAH');         // put back
        expect(updates[2].filters).toContainEqual(['eq:shift_id', 'sh-a']);
        // The approval claim (pending_approval → approved) is released again.
        expect(swapUpdates().at(-1)?.payload.status).toBe('pending_approval');
        expect(swapUpdates().at(-1)?.filters).toContainEqual(['eq:status', 'approved']);
    });

    it('the outcome uses its own notification type, not SHIFT_SWAP_REQUESTED', async () => {
        swapWorld({ swap: PENDING_SWAP });
        await act('approve');
        const outcome = h.ops.filter(o => o.table === 'notifications' && o.op === 'insert').map(o => o.payload[0]);
        expect(outcome.map(n => n.type)).toContain('SHIFT_SWAP_APPROVED');
        expect(outcome.map(n => n.type)).not.toContain('SHIFT_SWAP_REQUESTED');
    });
});

describe('5.7 — creating a request', () => {
    const post = async (body: unknown) => {
        const req = new NextRequest('http://localhost/api/shifts/swaps', { method: 'POST', body: JSON.stringify(body) });
        const res = await SWAP_CREATE(req);
        return { status: res.status, body: await res.json() };
    };

    beforeEach(() => { h.authUser = SARAH; });

    it('refuses an inactive target', async () => {
        swapWorld({
            swap: null as never,
            employees: { 'EMP-ANGELA': { employee_id: 'EMP-ANGELA', user_id: 'u-angela', status: 'inactive' } },
        });
        const res = await post({ shift_id: 'sh-a', target_employee_id: 'EMP-ANGELA' });
        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/no longer active/);
    });

    it('refuses when the target is on approved leave that day', async () => {
        h.leave = [{ employee_id: 'EMP-ANGELA', LeaveType: { name: 'Sick Leave' } }];
        swapWorld({ swap: null as never });
        const res = await post({ shift_id: 'sh-a', target_employee_id: 'EMP-ANGELA' });
        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/Sick Leave/);
    });

    it('checks for a duplicate on the target shift as well', async () => {
        swapWorld({ swap: { request_id: 'other' } });
        const res = await post({ shift_id: 'sh-a', target_employee_id: 'EMP-ANGELA', target_shift_id: 'sh-b' });
        expect(res.status).toBe(409);
        const dup = h.ops.find(o => o.table === 'ShiftSwapRequest' && o.op === 'select');
        expect(filterVal(dup!.filters, 'or')).toBe('shift_id.in.(sh-a,sh-b),target_shift_id.in.(sh-a,sh-b)');
    });

    it('refuses a target shift that has already started', async () => {
        swapWorld({ swap: null as never, shifts: { 'sh-a': SHIFT_A, 'sh-b': { ...SHIFT_B, start_time: '2026-09-28T08:00:00', end_time: '2026-09-28T16:00:00' } } });
        const res = await post({ shift_id: 'sh-a', target_employee_id: 'EMP-ANGELA', target_shift_id: 'sh-b' });
        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/already started/);
    });

    it('§6 — "started" is judged by the business clock, not the server clock', async () => {
        // 10:00 Sydney = 00:00 UTC. A 09:00 shift today has started in Sydney
        // though it is still "in the future" to a UTC server reading 09:00 as UTC.
        swapWorld({ swap: null as never, shifts: { 'sh-a': { ...SHIFT_A, start_time: '2026-09-28T09:00:00', end_time: '2026-09-28T17:00:00' } } });
        const res = await post({ shift_id: 'sh-a', target_employee_id: 'EMP-ANGELA' });
        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/already started/);
    });
});

describe('5.7 — stale requests expire when read', () => {
    it('shows and stores a pending request for a started shift as expired', async () => {
        h.authUser = MANAGER;
        const started = { ...SHIFT_A, start_time: '2026-09-28T09:00:00', end_time: '2026-09-28T17:00:00' };
        h.respond = (table, op) => {
            if (table === 'ShiftSwapRequest' && op === 'select') {
                return { data: [{ request_id: 'req-1', shift_id: 'sh-a', requester_id: 'EMP-SARAH', target_employee_id: 'EMP-ANGELA', status: 'pending_approval' }], error: null };
            }
            if (table === 'Shift') return { data: [started], error: null };
            return { data: [], error: null };
        };
        const res = await SWAP_LIST(new NextRequest('http://localhost/api/shifts/swaps'));
        const body = await res.json();
        expect(swapUpdates()[0].payload).toMatchObject({ status: 'expired' });
        expect(swapUpdates()[0].filters).toContainEqual(['in:request_id', ['req-1']]);
        // No longer awaiting approval, so the manager's queue drops it.
        expect(body.data).toHaveLength(0);
    });
});

describe('swap rules (pure)', () => {
    const now = '2026-09-28T10:00:00';
    it('overlap is strict: back-to-back is fine', () => {
        expect(shiftsOverlap({ start_time: '2026-09-28T09:00:00', end_time: '2026-09-28T14:00:00' }, { start_time: '2026-09-28T14:00:00', end_time: '2026-09-28T18:00:00' })).toBe(false);
        expect(shiftsOverlap({ start_time: '2026-09-28T09:00:00', end_time: '2026-09-28T14:01:00' }, { start_time: '2026-09-28T14:00:00', end_time: '2026-09-28T18:00:00' })).toBe(true);
    });
    it('keeps the 2-hour lead', () => {
        expect(offerTimingError({ start_time: '2026-09-28T11:59:00' }, now)).toMatch(/at least 2 hours/);
        expect(offerTimingError({ start_time: '2026-09-28T12:00:00' }, now)).toBeNull();
    });
    it('only pending requests go stale', () => {
        expect(isSwapStale({ status: 'approved' }, [{ start_time: '2026-09-28T09:00:00' }], now)).toBe(false);
        expect(isSwapStale({ status: 'pending_acceptance' }, [{ start_time: '2026-09-28T09:00:00' }], now)).toBe(true);
    });
});

describe('5.2 / 5.13 — deactivation and hard delete', () => {
    const del = async (hard = false) => {
        const req = new NextRequest(`http://localhost/api/employees/EMP-SARAH${hard ? '?hard=true' : ''}`, { method: 'DELETE' });
        const res = await EMPLOYEE_DELETE(req, { params: Promise.resolve({ id: 'EMP-SARAH' }) });
        return { status: res.status, body: await res.json() };
    };

    beforeEach(() => { h.authUser = { ...MANAGER, role: 'owner' }; });

    it('deactivation unassigns only shifts that have not started, and cancels pending swaps', async () => {
        h.respond = (table, op, filters) => {
            if (table === 'Employee' && op === 'select') return { data: { employee_id: 'EMP-SARAH', first_name: 'Sarah', user_id: null }, error: null };
            if (table === 'Employee' && op === 'update') return { data: { employee_id: 'EMP-SARAH', status: 'inactive' }, error: null };
            if (table === 'Shift' && op === 'select') {
                // The query asks for start_time > business now.
                expect(filterVal(filters, 'gt:start_time')).toBe('2026-09-28T10:00:00');
                return { data: [SHIFT_A], error: null };
            }
            if (table === 'ShiftSwapRequest' && op === 'update') return { data: [{ request_id: 'r1' }], error: null };
            if (table === 'User') return { data: [{ user_id: 'u-owner' }, { user_id: 'u-mgr' }], error: null };
            return { data: null, error: null };
        };
        const res = await del();
        expect(res.status).toBe(200);
        expect(res.body.data.released_shift_ids).toEqual(['sh-a']);

        const empUpdate = h.ops.find(o => o.table === 'Employee' && o.op === 'update');
        expect(empUpdate?.payload.end_date).toBe('2026-09-28'); // the business's date

        const release = shiftUpdates()[0];
        expect(release.payload).toMatchObject({ employee_id: null });
        expect(release.filters).toContainEqual(['eq:employee_id', 'EMP-SARAH']);

        const cancel = swapUpdates()[0];
        expect(cancel.payload).toMatchObject({ status: 'cancelled' });
        expect(filterVal(cancel.filters, 'or')).toMatch(/requester_id\.eq\.EMP-SARAH/);

        const note = h.ops.find(o => o.table === 'notifications' && o.op === 'insert');
        expect(note?.payload[0]).toMatchObject({ type: 'SHIFT_RELEASED' });
        expect(note?.payload[0].message).toMatch(/Wed 30 Sep 09:00–17:00/);
    });

    it('hard delete is refused for someone with work history', async () => {
        h.respond = (table, op) => {
            if (table === 'Employee' && op === 'select') return { data: { employee_id: 'EMP-SARAH', user_id: null }, error: null };
            if (op === 'count') return { data: null, error: null, count: table === 'TimeSheet' ? 12 : 0 };
            return { data: null, error: null };
        };
        const res = await del(true);
        expect(res.status).toBe(409);
        expect(res.body.error).toMatch(/12 timesheets/);
        expect(h.ops.some(o => o.op === 'delete')).toBe(false);
    });
});

describe('5.8 / 5.9 — shift reminders', () => {
    beforeEach(() => { process.env.CRON_SECRET = 'secret'; });
    const run = () => REMINDERS(new NextRequest('http://localhost/api/cron/shift-reminders', { method: 'POST', headers: { Authorization: 'Bearer secret' } }));

    it('sends a clock-out reminder for an overnight shift, using its real next-day end', async () => {
        // 05:55 Sydney on 29 Sep: an overnight 22:00–06:00 shift from the 28th ends in 5 min.
        vi.setSystemTime(new Date('2026-09-28T19:55:00Z'));
        const overnight = { shift_id: 'sh-n', business_id: BIZ, employee_id: 'EMP-SARAH', shift_date: '2026-09-28T00:00:00', start_time: '2026-09-28T22:00:00', end_time: '2026-09-29T06:00:00', Employee: { user_id: 'u-sarah' } };
        const logWindows: unknown[] = [];
        h.respond = (table, op, filters) => {
            if (table === 'Business') return { data: [{ business_id: BIZ, timezone: 'Australia/Sydney' }], error: null };
            if (table === 'Shift') return { data: filterVal(filters, 'gte:end_time') ? [overnight] : [], error: null };
            if (table === 'AttendanceLog') { logWindows.push(filterVal(filters, 'lte:timestamp')); return { data: [{ event_type: 'CLOCK_IN' }], error: null }; }
            if (table === 'notifications' && op === 'select') return { data: null, error: null };
            return { data: null, error: null };
        };
        const res = await run();
        const body = await res.json();
        expect(body.data.notifiedClockOut).toBe(1);
        // Clock-in window ends at the REAL end: 06:00 on the 29th Sydney = 20:00Z on the 28th.
        expect(logWindows[0]).toBe('2026-09-28T20:00:00.000Z');
    });

    it('dedupes per person and occurrence, so a reassigned shift is reminded again', async () => {
        vi.setSystemTime(new Date('2026-09-27T22:55:00Z')); // 08:55 Sydney
        const shift = { shift_id: 'sh-x', business_id: BIZ, employee_id: 'EMP-ANGELA', shift_date: '2026-09-28T00:00:00', start_time: '2026-09-28T09:00:00', end_time: '2026-09-28T17:00:00', Employee: { user_id: 'u-angela' } };
        let dedupeFilters: Array<[string, unknown]> = [];
        h.respond = (table, op, filters) => {
            if (table === 'Business') return { data: [{ business_id: BIZ, timezone: 'Australia/Sydney' }], error: null };
            if (table === 'Shift') return { data: filterVal(filters, 'gte:start_time') ? [shift] : [], error: null };
            if (table === 'notifications' && op === 'select') { dedupeFilters = filters; return { data: null, error: null }; }
            if (table === 'AttendanceLog') return { data: [], error: null };
            return { data: null, error: null };
        };
        const body = await (await run()).json();
        expect(body.data.notifiedClockIn).toBe(1);
        expect(dedupeFilters).toContainEqual(['eq:user_id', 'u-angela']);
        expect(filterVal(dedupeFilters, 'gte:created_at')).toBe('2026-09-27T22:00:00.000Z');
    });
});

describe('5.10 — notification text and no-op updates', () => {
    it('prints friendly days and times, never raw timestamps', () => {
        expect(formatShiftDay('2026-09-07T00:00:00')).toBe('Mon 7 Sep');
        expect(formatShiftDay('2026-09-07')).toBe('Mon 7 Sep');
        expect(formatShiftTimes('2026-09-07T09:00:00', '2026-09-07 17:30:00')).toBe('09:00–17:30');
        expect(describeShifts([
            { shift_id: '1', shift_date: '2026-09-08', start_time: '2026-09-08T22:00:00', end_time: '2026-09-09T06:00:00' },
        ])).toBe('Tue 8 Sep 22:00–06:00');
    });

    it('treats a save that changed nothing as no change', () => {
        expect(shiftTimesChanged(
            { start_time: '2026-09-07T09:00:00', end_time: '2026-09-07T17:00:00' },
            { start_time: '2026-09-07 09:00:00', end_time: '2026-09-07T17:00' }
        )).toBe(false);
        expect(shiftTimesChanged(
            { start_time: '2026-09-07T09:00:00', end_time: '2026-09-07T17:00:00' },
            { start_time: '2026-09-07T10:00:00', end_time: '2026-09-07T17:00:00' }
        )).toBe(true);
        expect(shiftTimesChanged(
            { start_time: '2026-09-07T09:00:00', end_time: '2026-09-07T17:00:00', shift_type: 'morning' },
            { start_time: '2026-09-07T09:00:00', end_time: '2026-09-07T17:00:00', shift_type: 'day' }
        )).toBe(true);
    });
});

describe('9.20 — the managers switch never silences a party to the event', () => {
    it('drops a manager who is only an onlooker, keeps one who is the requester', async () => {
        h.respond = (table, op) => {
            if (table === 'Business') return { data: { notify_managers_shifts: false }, error: null };
            if (table === 'User' && op === 'select') return { data: [{ user_id: 'u-mgr' }, { user_id: 'u-mgr2' }], error: null };
            if (table === 'UserNotificationPreference') return { data: [], error: null };
            return { data: null, error: null };
        };
        await createNotification({
            business_id: BIZ, user_ids: ['u-mgr', 'u-mgr2', 'u-owner'], type: 'SHIFT_SWAP_APPROVED',
            title: 't', message: 'm', party_user_ids: ['u-mgr'],
        });
        const insert = h.ops.find(o => o.table === 'notifications' && o.op === 'insert');
        expect(insert?.payload.map((r: any) => r.user_id)).toEqual(['u-mgr', 'u-owner']);
    });
});

describe('9.21 — notification links resolve to real pages', () => {
    it.each([
        ['/manager/shifts?shiftId=1', 'owner', '/owner/roster?shiftId=1'],
        ['/manager/checklists', 'owner', '/owner/checklists'],
        ['/employee/shifts', 'owner', '/owner/roster'],
        ['/manager/shifts', 'supervisor', '/supervisor/roster'],
        ['/employee/shifts?tab=swaps', 'supervisor', '/supervisor/roster?tab=swaps'],
        ['/manager/team', 'owner', '/owner/employees'],
        ['/owner/roster', 'manager', '/manager/roster'],
        ['/manager/approvals?tab=swaps', 'employee', '/employee/shifts?tab=swaps'],
        ['/owner/payroll', 'custom', '/owner/payroll'],
        ['/manager/roster', 'custom', '/manager/roster'],
        ['/dashboard', 'supervisor', '/supervisor/dashboard'],
        ['/owner/audit', 'employee', '/employee/dashboard'],
        [null, 'manager', '/manager/dashboard'],
    ])('%s for %s → %s', (link, role, expected) => {
        expect(resolveNotificationLink(link as string | null, role)).toBe(expected);
    });
});

describe('roster-release helpers', () => {
    it('futureShiftsOnly keeps shifts that start more than 4h from now (the early-start window)', () => {
        const now = '2026-09-28T10:00:00';
        expect(futureShiftsOnly([
            { start_time: '2026-09-28T09:00:00' },
            { start_time: '2026-09-28T10:00:00' },
            { start_time: '2026-09-28T10:01:00' },
            { start_time: '2026-09-28T14:00:00' },
            { start_time: '2026-09-28T14:01:00' },
        ], now)).toEqual([{ start_time: '2026-09-28T14:01:00' }]);
    });

    it('releaseFutureShifts reports a read failure and changes nothing', async () => {
        h.respond = () => ({ data: null, error: { message: 'down' } });
        const out = await releaseFutureShifts(client, BIZ, 'EMP-SARAH', '2026-09-28T10:00:00');
        expect(out.error).toBe('down');
        expect(shiftUpdates()).toHaveLength(0);
    });
});

describe('6 — release keeps shifts someone is already working', () => {
    const SOON = { shift_id: 'sh-soon', employee_id: 'EMP-SARAH', shift_status: 'published', shift_date: '2026-09-28T00:00:00', start_time: '2026-09-28T13:00:00', end_time: '2026-09-28T21:00:00' };
    const TICKED = { ...SHIFT_A, shift_id: 'sh-ticked' };
    const CLOCKED = { ...SHIFT_A, shift_id: 'sh-clocked', start_time: '2026-09-29T09:00:00', end_time: '2026-09-29T17:00:00', shift_date: '2026-09-29T00:00:00' };

    it('releases only the free shift; reports the soon, ticked and clocked-in ones as kept', async () => {
        h.respond = (table, op) => {
            if (table === 'Shift' && op === 'select') return { data: [SHIFT_A, SOON, TICKED, CLOCKED], error: null };
            if (table === 'ShiftChecklistItem') return { data: [{ shift_id: 'sh-ticked', status: 'done' }], error: null };
            // 29 Sep 08:30 Sydney (AEST, +10) — inside sh-clocked's 4h lead.
            if (table === 'AttendanceLog') return { data: [{ employee_id: 'EMP-SARAH', timestamp: '2026-09-28T22:30:00Z' }], error: null };
            return { data: null, error: null };
        };
        const out = await releaseFutureShifts(client, BIZ, 'EMP-SARAH', '2026-09-28T10:00:00', { timezone: 'Australia/Sydney' });
        expect(out.error).toBeUndefined();
        expect(out.released.map(s => s.shift_id)).toEqual(['sh-a']);
        expect(Object.fromEntries(out.kept.map(k => [k.shift_id, k.reason]))).toEqual({
            'sh-soon': 'starting_soon', 'sh-ticked': 'being_worked', 'sh-clocked': 'being_worked',
        });
        expect(filterVal(shiftUpdates()[0].filters, 'in:shift_id')).toEqual(['sh-a']);
    });

    it('a failed task read releases nothing', async () => {
        h.respond = (table, op) => {
            if (table === 'Shift' && op === 'select') return { data: [SHIFT_A], error: null };
            if (table === 'ShiftChecklistItem') return { data: null, error: { message: 'down' } };
            return { data: null, error: null };
        };
        const out = await releaseFutureShifts(client, BIZ, 'EMP-SARAH', '2026-09-28T10:00:00', { timezone: 'Australia/Sydney' });
        expect(out.error).toMatch(/down/);
        expect(shiftUpdates()).toHaveLength(0);
    });

    it('cancelPendingSwaps can target only the released shifts (leave approval)', async () => {
        h.respond = () => ({ data: [{ request_id: 'r1' }], error: null });
        expect(await cancelPendingSwaps(client, BIZ, null, ['sh-a'])).toBe(1);
        const or = filterVal(swapUpdates()[0].filters, 'or') as string;
        expect(or).not.toMatch(/requester_id/);
        expect(or).toMatch(/shift_id\.in\.\(sh-a\)/);
        h.ops = [];
        expect(await cancelPendingSwaps(client, BIZ, null, [])).toBe(0);
        expect(swapUpdates()).toHaveLength(0);
    });
});

describe('7 — deleting a started shift that is being worked is refused', () => {
    const STARTED_DRAFT = { shift_id: 'sh-draft', business_id: BIZ, employee_id: 'EMP-SARAH', roster_id: 'ro-1', shift_status: 'draft', shift_date: '2026-09-28T00:00:00', start_time: '2026-09-28T08:00:00', end_time: '2026-09-28T16:00:00', Roster: { status: 'draft' }, Employee: null };
    const FUTURE_DRAFT = { ...STARTED_DRAFT, shift_id: 'sh-future', start_time: '2026-10-02T08:00:00', end_time: '2026-10-02T16:00:00', shift_date: '2026-10-02T00:00:00' };

    beforeEach(() => { h.authUser = { ...MANAGER }; });

    const world = () => {
        h.respond = (table, op, filters) => {
            if (table === 'Shift' && op === 'select') {
                const id = filterVal(filters, 'eq:shift_id');
                if (id) return { data: [STARTED_DRAFT, FUTURE_DRAFT].find(s => s.shift_id === id) ?? null, error: null };
                return { data: [STARTED_DRAFT, FUTURE_DRAFT], error: null };
            }
            if (table === 'ShiftChecklistItem') return { data: [{ shift_id: 'sh-draft', status: 'done' }], error: null };
            if (table === 'AttendanceLog') return { data: [], error: null };
            if (table === 'Roster') return { data: { roster_id: 'ro-1', status: 'draft' }, error: null };
            return { data: null, error: null, count: 0 };
        };
    };

    it('DELETE /api/shift/[id] refuses a started draft with ticked tasks', async () => {
        world();
        const req = new NextRequest('http://localhost/api/shift/sh-draft', { method: 'DELETE' });
        const res = await SHIFT_DELETE(req, { params: Promise.resolve({ id: 'sh-draft' }) });
        expect(res.status).toBe(400);
        expect((await res.json()).error).toMatch(/being worked/);
        expect(h.ops.some(o => o.op === 'delete')).toBe(false);
    });

    it('delete-many skips it with the reason and deletes the rest', async () => {
        world();
        const req = new NextRequest('http://localhost/api/shift/delete-many', { method: 'POST', body: JSON.stringify({ ids: ['sh-draft', 'sh-future'] }) });
        const res = await DELETE_MANY(req);
        const body = await res.json();
        expect(res.status).toBe(200);
        expect(body.data.deletedCount).toBe(1);
        expect(body.data.skipped).toEqual([{ shift_id: 'sh-draft', reason: expect.stringMatching(/being worked/) }]);
        const del = h.ops.find(o => o.table === 'Shift' && o.op === 'delete');
        expect(filterVal(del!.filters, 'in:shift_id')).toEqual(['sh-future']);
    });

    it('PUT refuses moving a started published shift back to draft', async () => {
        h.respond = (table, op) => {
            if (table === 'Shift' && op === 'select') return { data: { ...STARTED_DRAFT, shift_status: 'published' }, error: null };
            return { data: null, error: null };
        };
        const req = new NextRequest('http://localhost/api/shift/sh-draft', { method: 'PUT', body: JSON.stringify({ shift_status: 'draft' }) });
        const res = await SHIFT_PUT(req, { params: Promise.resolve({ id: 'sh-draft' }) });
        expect(res.status).toBe(400);
        expect((await res.json()).error).toMatch(/back to draft/);
        expect(shiftUpdates()).toHaveLength(0);
    });
});

describe('12 — rolling back a created roster never deletes one that is now in use', () => {
    it('keeps a roster that holds a shift, deletes an empty one', async () => {
        h.respond = (table, op, filters) => {
            if (table === 'Shift' && op === 'count') return { data: null, error: null, count: filterVal(filters, 'eq:roster_id') === 'ro-used' ? 1 : 0 };
            return { data: null, error: null };
        };
        await deleteRostersQuietly(client as never, BIZ, ['ro-used', 'ro-empty']);
        const deletes = h.ops.filter(o => o.table === 'Roster' && o.op === 'delete');
        expect(deletes).toHaveLength(1);
        expect(filterVal(deletes[0].filters, 'eq:roster_id')).toBe('ro-empty');
    });

    it('keeps a roster it could not count', async () => {
        h.respond = (table, op) => (table === 'Shift' && op === 'count' ? { data: null, error: { message: 'down' } } : { data: null, error: null });
        await deleteRostersQuietly(client as never, BIZ, ['ro-x']);
        expect(h.ops.some(o => o.table === 'Roster' && o.op === 'delete')).toBe(false);
    });
});
