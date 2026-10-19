import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { NextRequest } from 'next/server';

/**
 * POST /api/order-reports runs on the admin client (no RLS), so every id in
 * the body must be proven to belong to the caller's business before it is
 * used — and staff may only confirm against their own shift.
 */

type Row = Record<string, any>;
type Op = { table: string; op: string; payload?: any; filters: Array<[string, string, unknown]> };

let rows: Record<string, Row[]> = {};
let ops: Op[] = [];
let authUser: any = null;

function makeQuery(table: string) {
    const filters: Array<[string, string, unknown]> = [];
    let op = 'select';
    let payload: any;
    const matches = (r: Row) => filters.every(([kind, col, v]) => {
        if (kind === 'eq') return r[col] === v;
        if (kind === 'is') return (r[col] ?? null) === v;
        if (kind === 'in') return (v as unknown[]).includes(r[col]);
        return true;
    });
    const run = () => {
        ops.push({ table, op, payload, filters });
        if (op !== 'select') return { data: null, error: null };
        return { data: (rows[table] ?? []).filter(matches), error: null };
    };
    const q: any = {
        select: () => q,
        insert: (p: any) => { op = 'insert'; payload = p; return q; },
        update: (p: any) => { op = 'update'; payload = p; return q; },
        upsert: (p: any) => { op = 'upsert'; payload = p; return q; },
        delete: () => { op = 'delete'; return q; },
        eq: (c: string, v: unknown) => { filters.push(['eq', c, v]); return q; },
        is: (c: string, v: unknown) => { filters.push(['is', c, v]); return q; },
        in: (c: string, v: unknown[]) => { filters.push(['in', c, v]); return q; },
        or: () => q, order: () => q, limit: () => q,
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
vi.mock('@/lib/auth', () => ({
    requireRole: async () => authUser,
    getBusinessTimezone: async () => 'Australia/Sydney',
}));
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/notifications', () => ({ createNotification: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/order-guide-engine', () => ({ requiresOrderShift: (role: string) => role !== 'owner' }));
vi.mock('@/lib/roster-guards', () => ({ callerEmployeeId: async (u: any) => u.employee_id }));

import { POST } from '@/app/api/order-reports/route';

const OWNER = { user_id: 'u-owner', role: 'owner', business_id: 'biz-1', first_name: 'O', last_name: 'W' };
const STAFF = { user_id: 'u-staff', role: 'employee', business_id: 'biz-1', employee_id: 'e-staff', first_name: 'S', last_name: 'T' };

const body = (over: Row = {}) => ({
    date: '2026-09-28',
    categoryId: 'cat-veg',
    categoryName: 'Veg',
    totalQuantity: 3,
    progress: 100,
    items: [{ id: 'i1', name: 'Tomato', quantity: 3, completed: true }],
    ...over,
});

const post = (b: Row) => POST({ json: async () => b } as unknown as NextRequest);

const writesTo = (table: string) => ops.filter(o => o.table === table && o.op !== 'select');

beforeEach(() => {
    ops = [];
    rows = {
        OrderCategory: [
            { category_id: 'cat-veg', category_name: 'Veg', business_id: 'biz-1' },
            { category_id: 'cat-other', category_name: 'Meat', business_id: 'biz-2' },
        ],
        Shift: [
            { shift_id: 'shift-own', employee_id: 'e-staff', business_id: 'biz-1' },
            { shift_id: 'shift-colleague', employee_id: 'e-colleague', business_id: 'biz-1' },
            { shift_id: 'shift-foreign', employee_id: 'e-x', business_id: 'biz-2' },
        ],
        ShiftChecklistItem: [
            { checklist_item_id: 'task-own', shift_id: 'shift-own', business_id: 'biz-1', order_category_id: 'cat-veg', task_text: 'Order Veg', status: 'pending', proof_image_required: false, proof_image_url: null },
            { checklist_item_id: 'task-foreign', shift_id: 'shift-foreign', business_id: 'biz-2', order_category_id: 'cat-other', task_text: 'Order Veg', status: 'pending', proof_image_required: false, proof_image_url: null },
        ],
        User: [],
    };
});

describe('POST /api/order-reports — ids in the body belong to the caller', () => {
    it('refuses a shift from another business, writing nothing', async () => {
        authUser = OWNER;
        const res = await post(body({ shiftId: 'shift-foreign' }));
        expect(res.status).toBe(404);
        expect(writesTo('OrderReport')).toEqual([]);
        expect(writesTo('ShiftChecklistItem')).toEqual([]);
        expect(writesTo('DailyOrderTask')).toEqual([]);
    });

    it('refuses a category from another business', async () => {
        authUser = OWNER;
        const res = await post(body({ categoryId: 'cat-other', shiftId: 'shift-own' }));
        expect(res.status).toBe(404);
        expect(writesTo('OrderReport')).toEqual([]);
    });

    it('staff may not confirm against a colleague\'s shift', async () => {
        authUser = STAFF;
        const res = await post(body({ shiftId: 'shift-colleague' }));
        expect(res.status).toBe(403);
        expect(writesTo('OrderReport')).toEqual([]);
        expect(writesTo('ShiftChecklistItem')).toEqual([]);
    });

    it('staff confirming on their own shift ticks that shift\'s task, scoped to the business', async () => {
        authUser = STAFF;
        const res = await post(body({ shiftId: 'shift-own' }));
        expect(res.status).toBe(200);
        const [report] = writesTo('OrderReport');
        expect(report.payload).toMatchObject({ business_id: 'biz-1', shift_id: 'shift-own', category_id: 'cat-veg' });
        const [update] = writesTo('ShiftChecklistItem');
        expect(update.payload.status).toBe('done');
        expect(update.filters).toEqual(expect.arrayContaining([
            ['eq', 'business_id', 'biz-1'],
            ['eq', 'shift_id', 'shift-own'],
            ['eq', 'checklist_item_id', 'task-own'],
        ]));
        // Every checklist read carried the business filter too.
        for (const read of ops.filter(o => o.table === 'ShiftChecklistItem' && o.op === 'select')) {
            expect(read.filters).toContainEqual(['eq', 'business_id', 'biz-1']);
        }
    });

    it('the owner may record an order against any shift of their own business', async () => {
        authUser = OWNER;
        const res = await post(body({ shiftId: 'shift-colleague' }));
        expect(res.status).toBe(200);
        expect(writesTo('OrderReport')[0].payload.shift_id).toBe('shift-colleague');
    });
});

// ── Manual orders (lib/orders/manual-order.ts) ───────────────────────────────
// 11:00 on 28 Sep 2026 in Sydney (AEST, UTC+10): "today" is body().date.

describe('POST /api/order-reports — manual orders', () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-09-28T01:00:00.000Z'));
        rows.OrderCategory.push(
            { category_id: 'cat-milk', category_name: 'Dairy & Milk', business_id: 'biz-1', responsible_role: 'employee' },
            { category_id: 'cat-liquor', category_name: 'Liquor Key Items', business_id: 'biz-1', responsible_role: 'employee' },
            { category_id: 'cat-mgr', category_name: 'Tobacco', business_id: 'biz-1', responsible_role: 'manager' },
        );
    });
    afterEach(() => vi.useRealTimers());

    const manualBody = (over: Row = {}) => body({ categoryId: 'cat-milk', categoryName: 'Dairy & Milk', shiftId: 'shift-own', manual: true, ...over });

    it('records a manual order on the caller’s own shift and ticks no task', async () => {
        authUser = STAFF;
        const res = await post(manualBody());
        expect(res.status).toBe(200);
        const [report] = writesTo('OrderReport');
        expect(report.payload).toMatchObject({ shift_id: 'shift-own', category_id: 'cat-milk', confirmed_by: 'u-staff' });
        expect(report.payload.payload.manual).toBe(true);
        expect(writesTo('ShiftChecklistItem')).toEqual([]);
    });

    it('refuses a manual order of a category that is already a task on the shift', async () => {
        authUser = STAFF;
        const res = await post(manualBody({ categoryId: 'cat-veg', categoryName: 'Veg' }));
        expect(res.status).toBe(403);
        expect(writesTo('OrderReport')).toEqual([]);
        expect(writesTo('ShiftChecklistItem')).toEqual([]);
    });

    it('recognises a legacy "Order <name>" task as being on the shift', async () => {
        authUser = STAFF;
        rows.ShiftChecklistItem.push({ checklist_item_id: 'task-milk', shift_id: 'shift-own', business_id: 'biz-1', order_category_id: null, task_text: 'Order Dairy & Milk', status: 'pending' });
        expect((await post(manualBody())).status).toBe(403);
        expect(writesTo('OrderReport')).toEqual([]);
    });

    it('refuses a manual order for any day but today', async () => {
        authUser = STAFF;
        expect((await post(manualBody({ date: '2026-09-27' }))).status).toBe(403);
        expect(writesTo('OrderReport')).toEqual([]);
    });

    it('keeps the liquor and responsible-role limits', async () => {
        authUser = STAFF;
        expect((await post(manualBody({ categoryId: 'cat-liquor', categoryName: 'Liquor Key Items' }))).status).toBe(403);
        expect((await post(manualBody({ categoryId: 'cat-mgr', categoryName: 'Tobacco' }))).status).toBe(403);
        expect(writesTo('OrderReport')).toEqual([]);

        authUser = { ...STAFF, can_order_liquor: true };
        expect((await post(manualBody({ categoryId: 'cat-liquor', categoryName: 'Liquor Key Items' }))).status).toBe(200);
    });

    it('refuses staff with no shift today, as for any staff order', async () => {
        authUser = { ...STAFF, employee_id: 'e-no-shift' };
        const res = await post(manualBody({ shiftId: undefined }));
        expect(res.status).toBe(400);
        expect(writesTo('OrderReport')).toEqual([]);
    });

    it('is not for owners, who order every category already', async () => {
        authUser = OWNER;
        expect((await post(manualBody({ shiftId: undefined }))).status).toBe(403);
        expect(writesTo('OrderReport')).toEqual([]);
    });

    it('leaves a normal confirmation unmarked', async () => {
        authUser = STAFF;
        await post(body({ shiftId: 'shift-own' }));
        const [report] = writesTo('OrderReport');
        expect(report.payload.payload).not.toHaveProperty('manual');
    });
});
