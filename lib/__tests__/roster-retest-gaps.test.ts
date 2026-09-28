import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

/**
 * Re-test of two fixed behaviours that had no direct test
 * (ROSTER_FIXES_BEFORE_AFTER.md):
 *   - a shift offered in a swap can be deleted: open requests that target it
 *     are cancelled, and every request is unhooked from it first (audit 4.3);
 *   - a ticked task says who ticked it — "Done by <name>" — with staff names
 *     read from Employee and owners falling back to User (audit 8.2 / M).
 */

type Row = Record<string, any>;
type Op = { table: string; op: string; payload?: any; filters: Array<[string, string, unknown]>; client: string };

let rows: Record<string, Row[]> = {};
let ops: Op[] = [];
let authUser: any = null;

function makeQuery(table: string, client: string) {
    const filters: Array<[string, string, unknown]> = [];
    let op = 'select';
    let payload: any;
    const matches = (r: Row) => filters.every(([kind, col, v]) => {
        if (kind === 'eq') return r[col] === v;
        if (kind === 'in') return (v as unknown[]).includes(r[col]);
        return true;
    });
    const run = () => {
        ops.push({ table, op, payload, filters, client });
        if (op !== 'select') return { data: null, error: null };
        return { data: (rows[table] ?? []).filter(matches), error: null };
    };
    const q: any = {
        select: () => q,
        update: (p: any) => { op = 'update'; payload = p; return q; },
        eq: (c: string, v: unknown) => { filters.push(['eq', c, v]); return q; },
        in: (c: string, v: unknown[]) => { filters.push(['in', c, v]); return q; },
        order: () => q,
        maybeSingle: () => {
            const r = run();
            return Promise.resolve({ data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data, error: null });
        },
        then: (res: any, rej: any) => Promise.resolve(run()).then(res, rej),
    };
    return q;
}

vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ from: (t: string) => makeQuery(t, 'admin') }) }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ from: (t: string) => makeQuery(t, 'session') }) }));
vi.mock('@/lib/permissions', () => ({
    requireAnyPermission: async () => authUser,
    requirePermission: async () => authUser,
    hasAccess: () => true,
    hasApiAccess: () => true,
}));
vi.mock('@/lib/auth', () => ({ getBusinessTimezone: async () => 'Australia/Sydney', requireRole: async () => authUser }));

import { releaseSwapTargets } from '@/lib/roster-guards';
import { GET as GET_CHECKLIST } from '@/app/api/shift/[id]/checklist/route';

beforeEach(() => {
    rows = {};
    ops = [];
    authUser = { user_id: 'u-owner', business_id: 'biz-1', role: 'owner', permissions: {} };
});

describe('deleting a shift that was offered in a swap (4.3)', () => {
    it('cancels open requests targeting it, then unhooks every request from it — in this business only', async () => {
        const client = { from: (t: string) => makeQuery(t, 'session') } as any;
        const res = await releaseSwapTargets(client, 'biz-1', ['s-1']);

        expect(res.error).toBeNull();
        const [cancel, unhook] = ops.filter(o => o.table === 'ShiftSwapRequest' && o.op === 'update');
        expect(cancel.payload.status).toBe('cancelled');
        expect(cancel.filters).toContainEqual(['eq', 'business_id', 'biz-1']);
        expect(cancel.filters).toContainEqual(['in', 'target_shift_id', ['s-1']]);
        expect(cancel.filters).toContainEqual(['in', 'status', ['pending_acceptance', 'pending_approval']]);
        // Decided requests keep their record; only the link to the shift goes.
        expect(unhook.payload.target_shift_id).toBeNull();
        expect(unhook.payload.status).toBeUndefined();
        expect(unhook.filters).toContainEqual(['eq', 'business_id', 'biz-1']);
    });

    it('does nothing when there are no shifts', async () => {
        const client = { from: (t: string) => makeQuery(t, 'session') } as any;
        expect((await releaseSwapTargets(client, 'biz-1', [])).error).toBeNull();
        expect(ops).toHaveLength(0);
    });
});

describe('"Done by <name>" on ticked tasks (8.2)', () => {
    const call = async () => {
        const res = await GET_CHECKLIST({} as NextRequest, { params: Promise.resolve({ id: 's-1' }) });
        return { status: res.status, body: await res.json() };
    };

    it('names staff from Employee and owners from User, only within this business', async () => {
        rows.Shift = [{ shift_id: 's-1', business_id: 'biz-1', employee_id: 'e-sam', shift_status: 'published' }];
        rows.ShiftChecklistItem = [
            { checklist_item_id: 'a', shift_id: 's-1', status: 'done', completed_by: 'u-alex' },  // staff
            { checklist_item_id: 'b', shift_id: 's-1', status: 'not_applicable', completed_by: 'u-owner' }, // owner, no Employee row
            { checklist_item_id: 'c', shift_id: 's-1', status: 'pending', completed_by: null },
        ];
        rows.Employee = [{ user_id: 'u-alex', business_id: 'biz-1', first_name: 'Alex', last_name: 'Ng' }];
        rows.User = [{ user_id: 'u-owner', business_id: 'biz-1', first_name: 'Olive', last_name: 'Owner' }];

        const { status, body } = await call();

        expect(status).toBe(200);
        const byId = Object.fromEntries(body.data.map((i: any) => [i.checklist_item_id, i.completed_by_name]));
        expect(byId).toEqual({ a: 'Alex Ng', b: 'Olive Owner', c: null });
        const nameReads = ops.filter(o => ['Employee', 'User'].includes(o.table));
        expect(nameReads.every(o => o.filters.some(([k, c, v]) => k === 'eq' && c === 'business_id' && v === 'biz-1'))).toBe(true);
    });

    it('never names someone from another business', async () => {
        rows.Shift = [{ shift_id: 's-1', business_id: 'biz-1', employee_id: 'e-sam', shift_status: 'published' }];
        rows.ShiftChecklistItem = [{ checklist_item_id: 'a', shift_id: 's-1', status: 'done', completed_by: 'u-x' }];
        rows.Employee = [{ user_id: 'u-x', business_id: 'biz-OTHER', first_name: 'Eve', last_name: 'Else' }];

        const { body } = await call();
        expect(body.data[0].completed_by_name).toBeNull();
    });
});
