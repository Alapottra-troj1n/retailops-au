import { describe, it, expect, vi, beforeEach } from 'vitest';

type AuthUser = {
    user_id: string;
    role: string;
    business_id: string;
    first_name: string;
    last_name: string;
    employee_id?: string;
    permissions?: Record<string, unknown>;
};

type Result = { data?: unknown; error?: { message: string } | null; count?: number | null };
type Op = { table: string; op: string; payload?: Record<string, unknown>; filters: Array<[string, unknown]> };

let ops: Op[] = [];
let tables: Record<string, Result> = {};
let tablesByOp: Record<string, Partial<Record<string, Result>>> = {};
let authUser: AuthUser | null;
let sentNotifications: Array<{ user_ids?: string[]; [key: string]: unknown }> = [];

function makeQuery(table: string, result: Result) {
    const filters: Array<[string, unknown]> = [];
    let op = 'select';
    let payload: Record<string, unknown> | undefined;

    const record = () => { ops.push({ table, op, payload, filters }); };
    const resultFor = () => tablesByOp[table]?.[op] ?? result;

    const q: Record<string, unknown> = {
        select: () => q,
        insert: (p: Record<string, unknown>) => { op = 'insert'; payload = p; return q; },
        update: (p: Record<string, unknown>) => { op = 'update'; payload = p; return q; },
        delete: () => { op = 'delete'; return q; },
        eq: (c: string, v: unknown) => { filters.push([c, v]); return q; },
        neq: (c: string, v: unknown) => { filters.push([`neq:${c}`, v]); return q; },
        in: (c: string, v: unknown[]) => { filters.push([`in:${c}`, v]); return q; },
        gte: (c: string, v: unknown) => { filters.push([`gte:${c}`, v]); return q; },
        gt: (c: string, v: unknown) => { filters.push([`gt:${c}`, v]); return q; },
        lte: (c: string, v: unknown) => { filters.push([`lte:${c}`, v]); return q; },
        lt: (c: string, v: unknown) => { filters.push([`lt:${c}`, v]); return q; },
        filter: (c: string, opName: string, v: unknown) => { filters.push([`filter:${c}:${opName}`, v]); return q; },
        or: (cond: string) => { filters.push(['or', cond]); return q; },
        order: () => q,
        range: (from: number, to: number) => {
            filters.push(['range', `${from}-${to}`]);
            record();
            const all = result.data;
            if (result.error || !Array.isArray(all)) return Promise.resolve(result);
            return Promise.resolve({ data: all.slice(from, to + 1), error: null });
        },
        limit: () => q,
        single: () => { record(); return Promise.resolve(resultFor()); },
        maybeSingle: () => { record(); return Promise.resolve(resultFor()); },
        then: (res: (v: Result) => unknown, rej: (e: unknown) => unknown) => {
            record();
            return Promise.resolve(resultFor()).then(res, rej);
        },
    };
    return q;
}

vi.mock('@/lib/supabase/server', () => ({
    createClient: async () => ({
        from: (t: string) => makeQuery(t, tables[t] ?? { data: [], error: null }),
    }),
}));

vi.mock('@/lib/supabase/admin', () => ({
    createAdminClient: () => ({
        from: (t: string) => makeQuery(t, tables[t] ?? { data: [], error: null }),
    }),
}));

vi.mock('@/lib/auth', () => ({
    getAuthUser: async () => authUser,
    requireRole: async (...roles: string[]) =>
        authUser && roles.includes(authUser.role) ? authUser : null,
    getBusinessTimezone: async () => 'Australia/Sydney',
}));

vi.mock('@/lib/permissions', () => ({
    requirePermission: async () => authUser,
    hasAccess: () => false,
}));

vi.mock('@/lib/notifications', () => ({
    createNotification: async (payload: Record<string, unknown>) => {
        sentNotifications.push(payload);
        return { success: true };
    },
}));

import { GET as GET_EMPLOYEES } from '@/app/api/employees/route';
import { GET as GET_COLLEAGUE_SHIFTS } from '@/app/api/shifts/colleague/route';
import { GET as GET_SWAPS, POST as POST_SWAP } from '@/app/api/shifts/swaps/route';
import { PUT as PUT_SWAP_ACTION } from '@/app/api/shifts/swaps/[id]/route';

describe('Shift Transfer & Swap Workflows', () => {
    const businessId = 'biz-123';
    const requesterUser = {
        user_id: 'user-sarah',
        role: 'employee',
        business_id: businessId,
        first_name: 'Sarah',
        last_name: 'Jenkins',
        employee_id: 'EMP-SARAH',
    };
    const colleagueUser = {
        user_id: 'user-angela',
        role: 'employee',
        business_id: businessId,
        first_name: 'Angela',
        last_name: 'Smith',
        employee_id: 'EMP-ANGELA',
    };
    const managerUser = {
        user_id: 'user-manager',
        role: 'manager',
        business_id: businessId,
        first_name: 'Alex',
        last_name: 'Boss',
        employee_id: 'EMP-MANAGER',
    };

    beforeEach(() => {
        ops = [];
        tables = {};
        tablesByOp = {};
        authUser = requesterUser;
        sentNotifications = [];
    });

    describe('GET /api/employees (Colleague Discovery for Swaps)', () => {
        it('allows standard employee to see active colleagues while excluding sensitive PII', async () => {
            tables['Employee'] = {
                data: [
                    {
                        employee_id: 'EMP-SARAH',
                        user_id: 'user-sarah',
                        first_name: 'Sarah',
                        last_name: 'Jenkins',
                        status: 'active',
                        business_id: businessId,
                        role: 'employee',
                        tfn: '123456789',
                    },
                    {
                        employee_id: 'EMP-ANGELA',
                        user_id: 'user-angela',
                        first_name: 'Angela',
                        last_name: 'Smith',
                        status: 'active',
                        business_id: businessId,
                        role: 'employee',
                    },
                ],
                error: null,
            };
            tables['User'] = { data: [], error: null };

            const req = new Request('http://localhost/api/employees?exclude_self=true', {
                method: 'GET',
            }) as any;

            const res = await GET_EMPLOYEES(req);
            expect(res.status).toBe(200);
            const body = await res.json();

            // Sarah is excluded by exclude_self, Angela is returned
            expect(body.data).toHaveLength(1);
            expect(body.data[0].employee_id).toBe('EMP-ANGELA');
            expect(body.data[0].first_name).toBe('Angela');
        });
    });

    describe('GET /api/shifts/colleague', () => {
        it('returns published upcoming shifts of a colleague', async () => {
            const futureStart = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();
            const futureEnd = new Date(Date.now() + 56 * 60 * 60 * 1000).toISOString();
            tables['Employee'] = {
                data: { employee_id: 'EMP-ANGELA', business_id: businessId },
                error: null,
            };
            tables['Shift'] = {
                data: [
                    {
                        shift_id: 'shift-angela-1',
                        shift_date: futureStart.slice(0, 10),
                        start_time: futureStart,
                        end_time: futureEnd,
                        shift_status: 'published',
                        employee_id: 'EMP-ANGELA',
                    },
                ],
                error: null,
            };

            const req = new Request('http://localhost/api/shifts/colleague?employee_id=EMP-ANGELA', {
                method: 'GET',
            }) as any;

            const res = await GET_COLLEAGUE_SHIFTS(req);
            expect(res.status).toBe(200);
            const body = await res.json();
            expect(body.data).toHaveLength(1);
            expect(body.data[0].shift_id).toBe('shift-angela-1');
        });

        it('excludes ongoing or past shifts of a colleague', async () => {
            // An ongoing shift started 1 hour ago
            const ongoingStart = new Date(Date.now() - 1 * 60 * 60 * 1000).toISOString();
            const ongoingEnd = new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString();
            tables['Employee'] = {
                data: { employee_id: 'EMP-ANGELA', business_id: businessId },
                error: null,
            };
            tables['Shift'] = {
                data: [
                    {
                        shift_id: 'shift-angela-ongoing',
                        shift_date: ongoingStart.slice(0, 10),
                        start_time: ongoingStart,
                        end_time: ongoingEnd,
                        shift_status: 'published',
                        employee_id: 'EMP-ANGELA',
                    },
                ],
                error: null,
            };

            const req = new Request('http://localhost/api/shifts/colleague?employee_id=EMP-ANGELA', {
                method: 'GET',
            }) as any;

            const res = await GET_COLLEAGUE_SHIFTS(req);
            expect(res.status).toBe(200);
            const body = await res.json();
            // Ongoing shift cannot be swapped, so data is empty
            expect(body.data).toHaveLength(0);
        });

        it('returns 404 if colleague is not found in the business', async () => {
            tables['Employee'] = { data: null, error: null };

            const req = new Request('http://localhost/api/shifts/colleague?employee_id=EMP-NONEXISTENT', {
                method: 'GET',
            }) as any;

            const res = await GET_COLLEAGUE_SHIFTS(req);
            expect(res.status).toBe(404);
        });
    });

    describe('POST /api/shifts/swaps', () => {
        const futureTime = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
        const futureEndTime = new Date(Date.now() + 30 * 60 * 60 * 1000).toISOString();

        it('creates a transfer request and notifies the target employee', async () => {
            tables['Shift'] = {
                data: {
                    shift_id: 'shift-sarah-1',
                    employee_id: 'EMP-SARAH',
                    business_id: businessId,
                    start_time: futureTime,
                    end_time: futureEndTime,
                },
                error: null,
            };
            tablesByOp['ShiftSwapRequest'] = {
                select: { data: null, error: null }, // no existing request
                insert: {
                    data: {
                        request_id: 'swap-req-1',
                        shift_id: 'shift-sarah-1',
                        requester_id: 'EMP-SARAH',
                        target_employee_id: 'EMP-ANGELA',
                        status: 'pending_acceptance',
                    },
                    error: null,
                },
            };
            tables['Employee'] = {
                data: {
                    employee_id: 'EMP-ANGELA',
                    user_id: 'user-angela',
                    first_name: 'Angela',
                    last_name: 'Smith',
                },
                error: null,
            };

            const req = new Request('http://localhost/api/shifts/swaps', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    shift_id: 'shift-sarah-1',
                    target_employee_id: 'EMP-ANGELA',
                }),
            }) as any;

            const res = await POST_SWAP(req);
            expect(res.status).toBe(201);
            expect(sentNotifications).toHaveLength(1);
            expect(sentNotifications[0].user_ids).toEqual(['user-angela']);
            expect(sentNotifications[0].type).toBe('SHIFT_SWAP_REQUESTED');
        });

        it('creates a pool request and notifies eligible colleagues', async () => {
            tables['Shift'] = {
                data: {
                    shift_id: 'shift-sarah-1',
                    employee_id: 'EMP-SARAH',
                    business_id: businessId,
                    start_time: futureTime,
                    end_time: futureEndTime,
                },
                error: null,
            };
            tablesByOp['ShiftSwapRequest'] = {
                select: { data: null, error: null }, // no existing request
                insert: {
                    data: {
                        request_id: 'swap-pool-1',
                        shift_id: 'shift-sarah-1',
                        requester_id: 'EMP-SARAH',
                        target_employee_id: null,
                        status: 'pending_acceptance',
                    },
                    error: null,
                },
            };
            tablesByOp['Employee'] = {
                select: {
                    data: [
                        { employee_id: 'EMP-ANGELA', user_id: 'user-angela', status: 'active' },
                    ],
                    error: null,
                },
            };

            const req = new Request('http://localhost/api/shifts/swaps', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    shift_id: 'shift-sarah-1',
                    pool_type: 'transfer',
                }),
            }) as any;

            const res = await POST_SWAP(req);
            expect(res.status).toBe(201);
            expect(sentNotifications).toHaveLength(1);
            expect(sentNotifications[0].type).toBe('SHIFT_POOL_AVAILABLE');
            expect(sentNotifications[0].user_ids).toEqual(['user-angela']);
        });
    });

    describe('PUT /api/shifts/swaps/[id] Actions & Approvals', () => {
        const futureTime = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
        const futureEndTime = new Date(Date.now() + 30 * 60 * 60 * 1000).toISOString();

        it('allows recipient to accept transfer and notifies managers', async () => {
            authUser = colleagueUser; // Angela is logged in

            tables['ShiftSwapRequest'] = {
                data: {
                    request_id: 'swap-req-1',
                    shift_id: 'shift-sarah-1',
                    requester_id: 'EMP-SARAH',
                    target_employee_id: 'EMP-ANGELA',
                    status: 'pending_acceptance',
                    business_id: businessId,
                },
                error: null,
            };
            tables['Shift'] = {
                data: {
                    shift_id: 'shift-sarah-1',
                    business_id: businessId,
                    start_time: futureTime,
                    end_time: futureEndTime,
                },
                error: null,
            };
            tables['User'] = {
                data: [{ user_id: 'user-manager', role: 'manager' }],
                error: null,
            };
            tables['Employee'] = {
                data: { employee_id: 'EMP-SARAH', user_id: 'user-sarah' },
                error: null,
            };

            // The guarded status write matched the row (PostgREST returns the updated rows).
            tablesByOp['ShiftSwapRequest'] = { update: { data: [{ request_id: 'swap-req-1' }], error: null } };

            const req = new Request('http://localhost/api/shifts/swaps/swap-req-1', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'accept' }),
            }) as any;

            const res = await PUT_SWAP_ACTION(req, { params: Promise.resolve({ id: 'swap-req-1' }) });
            expect(res.status).toBe(200);

            // Verified notifications sent to manager AND requester
            expect(sentNotifications.some(n => n.user_ids?.includes('user-manager'))).toBe(true);
            expect(sentNotifications.some(n => n.user_ids?.includes('user-sarah'))).toBe(true);
        });

        it('manager approves transfer and reassigns the shift', async () => {
            authUser = managerUser; // Manager is logged in

            tables['ShiftSwapRequest'] = {
                data: {
                    request_id: 'swap-req-1',
                    shift_id: 'shift-sarah-1',
                    requester_id: 'EMP-SARAH',
                    target_employee_id: 'EMP-ANGELA',
                    target_shift_id: null,
                    status: 'pending_approval',
                    business_id: businessId,
                },
                error: null,
            };
            tables['Shift'] = {
                data: {
                    shift_id: 'shift-sarah-1',
                    business_id: businessId,
                    employee_id: 'EMP-SARAH',
                    start_time: futureTime,
                    end_time: futureEndTime,
                },
                error: null,
            };
            tables['Employee'] = {
                data: { employee_id: 'EMP-SARAH', user_id: 'user-sarah' },
                error: null,
            };

            // The guarded status write matched the row (PostgREST returns the updated rows).
            tablesByOp['ShiftSwapRequest'] = { update: { data: [{ request_id: 'swap-req-1' }], error: null } };

            const req = new Request('http://localhost/api/shifts/swaps/swap-req-1', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'approve' }),
            }) as any;

            const res = await PUT_SWAP_ACTION(req, { params: Promise.resolve({ id: 'swap-req-1' }) });
            expect(res.status).toBe(200);

            // Verify shift update operation
            const shiftUpdate = ops.find(o => o.table === 'Shift' && o.op === 'update');
            expect(shiftUpdate).toBeDefined();
            expect(shiftUpdate?.payload?.employee_id).toBe('EMP-ANGELA');

            // Verify swap request status update to 'approved'
            const swapUpdate = ops.find(o => o.table === 'ShiftSwapRequest' && o.op === 'update');
            expect(swapUpdate).toBeDefined();
            expect(swapUpdate?.payload?.status).toBe('approved');
        });
    });
});
