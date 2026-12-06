import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

/**
 * Flow test — a manual order and a task order of the SAME category on one shift.
 *
 * Replays the test-store scenario of 2026-12-06 through the real route code:
 *   1. the employee places a MANUAL "fruit and veg" order on their shift;
 *   2. an admin then adds a "fruit and veg" ordering task to that shift;
 *   3. the employee places the TASK order (different quantities);
 *   4. the attendance view / shift details read the shift's orders back.
 *
 * The database is in memory but enforces OrderReport's unique indexes exactly as
 * Postgres would, in both states that exist in production's history:
 *   - "after 067b": only order_report_unique_kind (… , is_manual);
 *   - "before 067b": the old order_report_unique_scoped is also present.
 * is_manual is computed from payload.manual, like the generated column, and an
 * upsert whose conflict target matches no unique index fails with 42P10.
 */

type Row = Record<string, any>;

const OLD_INDEX = ['business_id', 'category_id', 'order_date', 'shift_id'];
const NEW_INDEX = ['business_id', 'category_id', 'order_date', 'shift_id', 'is_manual'];

let tables: Record<string, Row[]> = {};
let orderReportIndexes: string[][] = [];
let authUser: any = null;
let nextId = 1;

const sameKey = (a: Row, b: Row, cols: string[]) => cols.every(c => (a[c] ?? null) === (b[c] ?? null));
const withGenerated = (r: Row) => ({ ...r, is_manual: r.payload?.manual === true });

function upsertOrderReport(input: Row, onConflict: string) {
    const target = onConflict.split(',');
    const index = orderReportIndexes.find(ix => ix.length === target.length && ix.every(c => target.includes(c)));
    if (!index) {
        return { code: '42P10', message: 'there is no unique or exclusion constraint matching the ON CONFLICT specification' };
    }
    const rows = tables.OrderReport;
    const candidate = withGenerated(input);
    const existing = rows.find(r => sameKey(r, candidate, index));
    const merged = existing ? withGenerated({ ...existing, ...input }) : { report_id: `rep-${nextId++}`, ...candidate };
    // Every OTHER unique index must still hold, as in Postgres.
    for (const ix of orderReportIndexes) {
        if (rows.some(r => r !== existing && sameKey(r, merged, ix))) {
            return { code: '23505', message: `duplicate key value violates unique constraint on (${ix.join(', ')})` };
        }
    }
    if (existing) Object.assign(existing, merged);
    else rows.push(merged);
    return null;
}

function makeQuery(table: string) {
    const filters: Array<(r: Row) => boolean> = [];
    let op: 'select' | 'update' | 'upsert' | 'delete' | 'insert' = 'select';
    let payload: any;
    let opts: any;
    let columns = '*';

    const project = (r: Row): Row => {
        const out: Row = { ...r };
        if (columns.includes('manual:payload->manual')) out.manual = r.payload?.manual ?? null;
        if (table === 'OrderReport' && columns.includes('category:OrderCategory')) {
            const cat = (tables.OrderCategory ?? []).find(c => c.category_id === r.category_id);
            out.category = cat ? { category_name: cat.category_name } : null;
        }
        return out;
    };
    const run = (): { data: any; error: any } => {
        const rows = tables[table] ?? (tables[table] = []);
        const hit = rows.filter(r => filters.every(f => f(r)));
        if (op === 'upsert') {
            const error = table === 'OrderReport' ? upsertOrderReport(payload, opts?.onConflict ?? '') : null;
            return { data: null, error };
        }
        if (op === 'update') { hit.forEach(r => Object.assign(r, payload)); return { data: null, error: null }; }
        if (op === 'delete') { tables[table] = rows.filter(r => !hit.includes(r)); return { data: null, error: null }; }
        if (op === 'insert') { rows.push(payload); return { data: null, error: null }; }
        return { data: hit.map(project), error: null };
    };
    const q: any = {
        select: (cols?: string) => { if (cols) columns = cols; return q; },
        insert: (p: any) => { op = 'insert'; payload = p; return q; },
        update: (p: any) => { op = 'update'; payload = p; return q; },
        upsert: (p: any, o: any) => { op = 'upsert'; payload = p; opts = o; return q; },
        delete: () => { op = 'delete'; return q; },
        eq: (c: string, v: unknown) => { filters.push(r => r[c] === v); return q; },
        is: (c: string, v: unknown) => { filters.push(r => (r[c] ?? null) === v); return q; },
        in: (c: string, v: unknown[]) => { filters.push(r => v.includes(r[c])); return q; },
        or: () => q, order: () => q, limit: () => q, range: () => q,
        maybeSingle: () => {
            const r = run();
            return Promise.resolve({ data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data, error: r.error });
        },
        single: () => q.maybeSingle(),
        then: (res: any, rej: any) => Promise.resolve(run()).then(res, rej),
    };
    return q;
}

const client = { from: (t: string) => makeQuery(t) };

vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => client }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => client }));
vi.mock('@/lib/permissions', () => ({ requirePermission: async () => authUser }));
vi.mock('@/lib/auth', () => ({ requireRole: async () => authUser, getBusinessTimezone: async () => 'Australia/Sydney' }));
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/notifications', () => ({ createNotification: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/roster-guards', () => ({ callerEmployeeId: async (u: any) => u.employee_id }));
// The manual-order eligibility rules have their own tests (manual-order.test.ts);
// here the manual order is placed BEFORE the task exists, so it is allowed.
vi.mock('@/lib/orders/manual-order', async (orig) => ({
    ...(await orig<any>()),
    manualOrderProblem: async () => null,
}));

import { POST, GET } from '@/app/api/order-reports/route';
import { fetchOrderReports } from '@/lib/order-guide-engine';
import { findOrderReportForTask, type OrderReportRow } from '@/components/order-guide/order-report-detail-dialog';

const OWNER = { user_id: 'u-owner', role: 'owner', business_id: 'biz-1', first_name: 'Olive', last_name: 'Owner' };
const STAFF = { user_id: 'u-staff', role: 'employee', business_id: 'biz-1', employee_id: 'e-staff', first_name: 'Sam', last_name: 'Staff' };
const DAY = '2026-12-06';

const order = (over: Row) => ({
    date: DAY,
    categoryId: 'cat-veg',
    categoryName: 'fruit and veg',
    progress: 100,
    shiftId: 'shift-1',
    ...over,
});
const post = (b: Row) => POST({ json: async () => b } as unknown as NextRequest);
const getShiftOrders = async (): Promise<OrderReportRow[]> => {
    const res = await GET({ url: `http://x/api/order-reports?shift_id=shift-1` } as unknown as NextRequest);
    return (await res.json()).data;
};

const MANUAL_ITEMS = [
    { id: 'i-tom', name: 'Tomato', quantity: 5, completed: true },
    { id: 'i-let', name: 'Lettuce', quantity: 2, completed: true },
];
const TASK_ITEMS = [
    { id: 'i-tom', name: 'Tomato', quantity: 12, completed: true },
    { id: 'i-car', name: 'Carrot', quantity: 8, completed: true },
    { id: 'i-let', name: 'Lettuce', quantity: 0, completed: false },
];

/** Steps 1–3 of the scenario. */
async function manualThenTask() {
    authUser = STAFF;
    const manualRes = await post(order({ manual: true, totalQuantity: 7, items: MANUAL_ITEMS }));
    expect(manualRes.status).toBe(200);

    // The admin adds a "fruit and veg" ordering task to the shift.
    tables.ShiftChecklistItem.push({
        checklist_item_id: 'task-veg', shift_id: 'shift-1', business_id: 'biz-1', item_type: 'order',
        order_category_id: 'cat-veg', task_text: 'Order fruit and veg', status: 'pending',
        proof_image_required: false, proof_image_url: null,
    });

    const taskRes = await post(order({ totalQuantity: 20, items: TASK_ITEMS }));
    expect(taskRes.status).toBe(200);
}

beforeEach(() => {
    nextId = 1;
    tables = {
        OrderCategory: [{ category_id: 'cat-veg', category_name: 'fruit and veg', business_id: 'biz-1' }],
        Shift: [{ shift_id: 'shift-1', employee_id: 'e-staff', business_id: 'biz-1', shift_date: DAY }],
        ShiftChecklistItem: [],
        OrderReport: [],
        DailyOrderTask: [],
        User: [OWNER],
        Employee: [{ user_id: 'u-staff', first_name: 'Sam', last_name: 'Staff', role: 'employee' }],
        OrderGuideItem: [],
    };
});

describe('after 067b (production now): manual and task orders of one category stay separate', () => {
    beforeEach(() => { orderReportIndexes = [NEW_INDEX]; });

    it('keeps BOTH orders, each with its own items', async () => {
        await manualThenTask();
        expect(tables.OrderReport).toHaveLength(2);
        const manual = tables.OrderReport.find(r => r.is_manual)!;
        const task = tables.OrderReport.find(r => !r.is_manual)!;
        expect(manual.payload.items).toEqual(MANUAL_ITEMS);
        expect(task.payload.items).toEqual(TASK_ITEMS);
    });

    it('the task order ticks the task; the manual order never did', async () => {
        await manualThenTask();
        expect(tables.ShiftChecklistItem[0].status).toBe('done');
    });

    it('the shift view reads both back and splits them: task order on the task, manual order on its own', async () => {
        await manualThenTask();
        authUser = OWNER;
        const reports = await getShiftOrders();
        expect(reports).toHaveLength(2);

        const task = tables.ShiftChecklistItem[0];
        const onTask = findOrderReportForTask(reports, task);
        const manualSection = reports.filter(r => r.manual);

        expect(onTask?.manual).toBe(false);
        expect(onTask?.items.map(i => i.name)).toEqual(['Tomato', 'Carrot', 'Lettuce']);
        expect(onTask?.items.find(i => i.name === 'Tomato')?.quantity).toBe(12);

        expect(manualSection).toHaveLength(1);
        expect(manualSection[0].items.map(i => i.name)).toEqual(['Tomato', 'Lettuce']);
        expect(manualSection[0].items.find(i => i.name === 'Tomato')?.quantity).toBe(5);
    });

    it('also works when the admin typed a plain task "Order fruit and veg" (no category link)', async () => {
        await manualThenTask();
        authUser = OWNER;
        const reports = await getShiftOrders();
        const plainTask = { item_type: 'task', task_text: 'Order fruit and veg', order_category_id: null };
        expect(findOrderReportForTask(reports, plainTask)?.manual).toBe(false);
    });

    it('the clock-out gate counts only the task order', async () => {
        await manualThenTask();
        const gate = await fetchOrderReports(client as any, 'biz-1', DAY, 'cat-veg');
        expect(gate).toHaveLength(1);

        // And a manual order ALONE never clears a task added afterwards.
        tables.OrderReport = tables.OrderReport.filter(r => r.is_manual);
        expect(await fetchOrderReports(client as any, 'biz-1', DAY, 'cat-veg')).toHaveLength(0);
    });

    it('re-placing the same kind updates that order, it does not add a third', async () => {
        await manualThenTask();
        authUser = STAFF;
        const again = await post(order({ totalQuantity: 1, items: [{ id: 'i-car', name: 'Carrot', quantity: 1, completed: true }] }));
        expect(again.status).toBe(200);
        expect(tables.OrderReport).toHaveLength(2);
        expect(tables.OrderReport.find(r => r.is_manual)!.payload.items).toEqual(MANUAL_ITEMS);
    });
});

describe('before 067b (old index still present): the old behaviour, for comparison', () => {
    beforeEach(() => { orderReportIndexes = [OLD_INDEX, NEW_INDEX]; });

    it('the task order replaces the manual one — what the user saw before running 067b', async () => {
        await manualThenTask();
        expect(tables.OrderReport).toHaveLength(1);
        expect(tables.OrderReport[0].is_manual).toBe(false);
        expect(tables.OrderReport[0].payload.items).toEqual(TASK_ITEMS);
    });
});
