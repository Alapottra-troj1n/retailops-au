import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

/**
 * Migration 067: a manual order and a task order of the same category on one
 * shift are separate records.
 *
 *  - The clock-out gate / task tick (fetchOrderReports) ignores manual orders,
 *    so an earlier manual order never clears a task assigned afterwards.
 *  - The confirmation upserts on the 5-column key (… , is_manual) and falls back
 *    to the old 4-column key while 067 is not (fully) run.
 */

type Row = Record<string, any>;
type Upsert = { table: string; payload: any; onConflict?: string };

let rows: Record<string, Row[]> = {};
let upserts: Upsert[] = [];
let upsertErrors: Array<{ code: string; message: string } | null> = [];
let authUser: any = null;

function makeQuery(table: string) {
    const filters: Array<[string, unknown]> = [];
    let op = 'select';
    let payload: any;
    let opts: any;
    const run = () => {
        if (op === 'upsert') {
            upserts.push({ table, payload, onConflict: opts?.onConflict });
            return { data: null, error: upsertErrors.shift() ?? null };
        }
        if (op !== 'select') return { data: null, error: null };
        return { data: (rows[table] ?? []).filter(r => filters.every(([c, v]) => r[c] === v)), error: null };
    };
    const q: any = {
        select: () => q,
        insert: () => { op = 'insert'; return q; },
        update: () => { op = 'update'; return q; },
        upsert: (p: any, o: any) => { op = 'upsert'; payload = p; opts = o; return q; },
        delete: () => { op = 'delete'; return q; },
        eq: (c: string, v: unknown) => { filters.push([c, v]); return q; },
        is: () => q, in: () => q, or: () => q, order: () => q, limit: () => q,
        maybeSingle: () => {
            const r = run();
            return Promise.resolve({ data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data, error: null });
        },
        single: () => q.maybeSingle(),
        then: (res: any, rej: any) => Promise.resolve(run()).then(res, rej),
    };
    return q;
}

vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ from: (t: string) => makeQuery(t) }) }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ from: (t: string) => makeQuery(t) }) }));
vi.mock('@/lib/permissions', () => ({ requirePermission: async () => authUser }));
vi.mock('@/lib/auth', () => ({ requireRole: async () => authUser, getBusinessTimezone: async () => 'Australia/Sydney' }));
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/notifications', () => ({ createNotification: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/roster-guards', () => ({ callerEmployeeId: async (u: any) => u.employee_id }));

import { POST } from '@/app/api/order-reports/route';
import { fetchOrderReports } from '@/lib/order-guide-engine';

const OWNER = { user_id: 'u-owner', role: 'owner', business_id: 'biz-1', first_name: 'O', last_name: 'W' };

const body = {
    date: '2026-12-06',
    categoryId: 'cat-veg',
    categoryName: 'fruit and veg',
    totalQuantity: 3,
    progress: 100,
    items: [{ id: 'i1', name: 'Tomato', quantity: 3, completed: true }],
    shiftId: 'shift-1',
};
const post = () => POST({ json: async () => body } as unknown as NextRequest);

beforeEach(() => {
    upserts = [];
    upsertErrors = [];
    authUser = OWNER;
    rows = {
        OrderCategory: [{ category_id: 'cat-veg', category_name: 'fruit and veg', business_id: 'biz-1' }],
        Shift: [{ shift_id: 'shift-1', employee_id: 'e-1', business_id: 'biz-1' }],
        ShiftChecklistItem: [],
        User: [],
    };
});

describe('fetchOrderReports — the task gate ignores manual orders', () => {
    it('drops manual rows and keeps task rows', async () => {
        rows.OrderReport = [
            { business_id: 'biz-1', category_id: 'cat-veg', order_date: '2026-12-06', shift_id: 'shift-1', manual: true },
            { business_id: 'biz-1', category_id: 'cat-milk', order_date: '2026-12-06', shift_id: 'shift-1', manual: null },
        ];
        const client = { from: (t: string) => makeQuery(t) } as any;
        const result = await fetchOrderReports(client, 'biz-1', '2026-12-06');
        expect(result).toEqual([{ category_id: 'cat-milk', order_date: '2026-12-06', shift_id: 'shift-1' }]);
    });
});

describe('POST /api/order-reports — one manual and one task order per category', () => {
    it('upserts on the key that includes is_manual', async () => {
        const res = await post();
        expect(res.status).toBe(200);
        const reports = upserts.filter(u => u.table === 'OrderReport');
        expect(reports).toHaveLength(1);
        expect(reports[0].onConflict).toBe('business_id,category_id,order_date,shift_id,is_manual');
    });

    it('falls back to the old key before migration 067 has run', async () => {
        upsertErrors = [{ code: '42P10', message: 'no unique or exclusion constraint matching the ON CONFLICT specification' }];
        const res = await post();
        expect(res.status).toBe(200);
        expect(upserts.filter(u => u.table === 'OrderReport').map(u => u.onConflict)).toEqual([
            'business_id,category_id,order_date,shift_id,is_manual',
            'business_id,category_id,order_date,shift_id',
        ]);
    });

    it('falls back while step B has not run (old index still forbids a second row)', async () => {
        upsertErrors = [{ code: '23505', message: 'duplicate key value violates unique constraint "order_report_unique_scoped"' }];
        const res = await post();
        expect(res.status).toBe(200);
        expect(upserts.filter(u => u.table === 'OrderReport')).toHaveLength(2);
    });

    it('reports a real failure when the fallback fails too', async () => {
        upsertErrors = [
            { code: '42P10', message: 'x' },
            { code: '42P10', message: 'x' },
        ];
        const res = await post();
        expect(res.status).toBe(500);
    });
});
