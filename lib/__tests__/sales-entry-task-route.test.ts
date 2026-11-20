import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

type Result = { data?: unknown; error?: { message: string; code?: string } | null };
type Op = { table: string; op: string; payload?: any; filters: Array<[string, unknown]> };

let ops: Op[] = [];
let tables: Record<string, Result> = {};
let tablesByOp: Record<string, Partial<Record<string, Result | (() => Result)>>> = {};

const { auditEntries } = vi.hoisted(() => ({ auditEntries: [] as any[] }));
const { syncCalls } = vi.hoisted(() => ({ syncCalls: [] as string[] }));
const { notifyCalls } = vi.hoisted(() => ({ notifyCalls: [] as any[] }));
// Per-test changes to the task context (rows on the shift, after clock-out, …).
const { ctxOverride } = vi.hoisted(() => ({ ctxOverride: {} as Record<string, unknown> }));

function makeQuery(table: string, result: Result) {
    const filters: Array<[string, unknown]> = [];
    let op = 'select';
    let payload: any;
    const record = () => { ops.push({ table, op, payload, filters }); };
    const resultFor = () => {
        const r = tablesByOp[table]?.[op] as Result | (() => Result) | undefined;
        return typeof r === 'function' ? r() : r ?? result;
    };

    const q: Record<string, unknown> = {
        select: () => q,
        insert: (p: any) => { op = 'insert'; payload = p; return q; },
        update: (p: any) => { op = 'update'; payload = p; return q; },
        delete: () => { op = 'delete'; return q; },
        eq: (c: string, v: unknown) => { filters.push([c, v]); return q; },
        is: (c: string, v: unknown) => { filters.push([`is:${c}`, v]); return q; },
        neq: (c: string, v: unknown) => { filters.push([`neq:${c}`, v]); return q; },
        in: (c: string, v: unknown[]) => { filters.push([`in:${c}`, v]); return q; },
        order: () => q,
        single: () => { record(); return Promise.resolve(resultFor()); },
        maybeSingle: () => { record(); return Promise.resolve(resultFor()); },
        then: (res: (v: Result) => unknown, rej: (e: unknown) => unknown) => {
            record();
            return Promise.resolve(resultFor()).then(res, rej);
        },
    };
    return q;
}

vi.mock('@/lib/supabase/admin', () => ({
    createAdminClient: () => ({
        from: (t: string) => makeQuery(t, tables[t] ?? { data: [], error: null }),
    }),
}));

vi.mock('@/lib/permissions', () => ({
    requireAnyPermission: async () => ({
        user_id: 'user-emp-1',
        business_id: 'biz-1',
        role: 'employee',
        first_name: 'John',
        last_name: 'Doe',
    }),
}));

vi.mock('@/lib/sales-entry-server', () => ({
    loadSalesTaskContext: async (_auth: any, shiftId: string, itemId: string) => ({
        item: { checklist_item_id: itemId, item_type: 'sales_entry', status: 'pending' },
        shift: { shift_id: shiftId, shift_date: '2026-11-03', employee_id: 'emp-1' },
        sale: null,
        // Every clerk row on the shift (none yet) and the per-clerk state (2026-11-07).
        rows: [],
        approval: null,
        onlyRejected: false,
        isAssignee: true,
        canWrite: true,
        canSeeFigures: true,
        readOnlyReason: null,
        ...ctxOverride,
    }),
    getSalesVarianceThreshold: async () => 2.0,
    isOwnerUser: (u: any) => u?.role === 'owner',
    canDecideSales: (u: any) => u?.role === 'owner' || u?.permissions?.sales === 'write',
    notifyOwnersOfSalesSubmission: async (args: any) => { notifyCalls.push(args); },
    syncSalesTaskStatus: async () => ({ entered: 1, needed: 1, missing: 0, approved: 0, waiting: 1, rejected: 0, canClockOut: true, done: false }),
}));

vi.mock('@/lib/sales-rollup', () => ({
    syncDailySalesForDates: async (_admin: any, _biz: string, dates: (string | null)[]) => {
        dates.filter(Boolean).forEach((d) => syncCalls.push(d!));
        return [];
    },
}));

vi.mock('@/lib/audit', () => ({
    logAudit: async (entry: any) => { auditEntries.push(entry); },
}));

import { PUT, GET } from '@/app/api/shift/[id]/checklist/[itemId]/sales/route';

const req = (body: unknown) => ({ json: async () => body }) as unknown as NextRequest;

describe('Shift Sales Entry Task API (/api/shift/[id]/checklist/[itemId]/sales)', () => {
    beforeEach(() => {
        ops = [];
        tables = {};
        tablesByOp = {};
        for (const k of Object.keys(ctxOverride)) delete ctxOverride[k];
        auditEntries.length = 0;
        syncCalls.length = 0;
        notifyCalls.length = 0;
    });

    describe('PUT: Manual entry without photo (photo is optional)', () => {
        it('allows submitting manual sales with no photo uploaded', async () => {
            tablesByOp.ShiftSale = {
                insert: {
                    data: {
                        shift_sale_id: 'sale-1',
                        operator_label: 'Clerk 1',
                        cash_sales: 50,
                        eftpos_sales: 100,
                        source: 'manual',
                        image_path: null,
                    },
                    error: null,
                },
            };
            tablesByOp.ShiftChecklistItem = {
                update: { data: { checklist_item_id: 'item-1', status: 'done' }, error: null },
            };

            const res = await PUT(
                req({
                    operator_label: 'Clerk 1',
                    cash_sales: '50.00',
                    eftpos_sales: '100.00',
                    notes: 'Lunch shift',
                }),
                { params: Promise.resolve({ id: 'shift-1', itemId: 'item-1' }) },
            );

            expect(res.status).toBe(201);
            const json = await res.json();
            expect(json.success).toBe(true);

            // Verified that ShiftSale insert received manual source and no image
            const insertOp = ops.find((o) => o.table === 'ShiftSale' && o.op === 'insert');
            expect(insertOp).toBeDefined();
            expect(insertOp?.payload.source).toBe('manual');
            expect(insertOp?.payload.image_path).toBeNull();
            expect(insertOp?.payload.operator_label).toBe('Clerk 1');
            expect(insertOp?.payload.cash_sales).toBe(50);
            expect(insertOp?.payload.eftpos_sales).toBe(100);

            // Submitting no longer ticks the task: syncSalesTaskStatus sets it,
            // and 'done' waits for every clerk to be approved (2026-11-08).
            expect(ops.some((o) => o.table === 'ShiftChecklistItem' && o.op === 'update' && o.payload?.status === 'done')).toBe(false);

            // Verified daily sales rollup was called
            expect(syncCalls).toContain('2026-11-03');
        });

        it('defaults operator_label to Clerk 1 when empty', async () => {
            tablesByOp.ShiftSale = {
                insert: {
                    data: {
                        shift_sale_id: 'sale-1',
                        operator_label: 'Clerk 1',
                        cash_sales: 20,
                        eftpos_sales: 30,
                    },
                    error: null,
                },
            };
            tablesByOp.ShiftChecklistItem = {
                update: { data: { checklist_item_id: 'item-1', status: 'done' }, error: null },
            };

            const res = await PUT(
                req({
                    operator_label: '',
                    cash_sales: '20.00',
                    eftpos_sales: '30.00',
                }),
                { params: Promise.resolve({ id: 'shift-1', itemId: 'item-1' }) },
            );

            expect(res.status).toBe(201);
            const insertOp = ops.find((o) => o.table === 'ShiftSale' && o.op === 'insert');
            expect(insertOp?.payload.operator_label).toBe('Clerk 1');
        });

        it('supports multiple clerks in the submission payload', async () => {
            tablesByOp.ShiftSale = {
                insert: {
                    data: {
                        shift_sale_id: 'sale-1',
                        operator_label: 'Clerk 1',
                        cash_sales: 50,
                        eftpos_sales: 100,
                    },
                    error: null,
                },
            };
            tablesByOp.ShiftChecklistItem = {
                update: { data: { checklist_item_id: 'item-1', status: 'done' }, error: null },
            };

            const res = await PUT(
                req({
                    clerks: [
                        { operator_label: 'Clerk 1', cash_sales: '50.00', eftpos_sales: '100.00', notes: 'First drawer' },
                        { operator_label: 'Clerk 2', cash_sales: '30.00', eftpos_sales: '70.00', notes: 'Second drawer' },
                    ],
                }),
                { params: Promise.resolve({ id: 'shift-1', itemId: 'item-1' }) },
            );

            expect(res.status).toBe(201);
            const inserts = ops.filter((o) => o.table === 'ShiftSale' && o.op === 'insert');
            expect(inserts).toHaveLength(2);

            // Clerk 1 carries the checklist_item_id link
            expect(inserts[0].payload.operator_label).toBe('Clerk 1');
            expect(inserts[0].payload.checklist_item_id).toBe('item-1');

            // Clerk 2 is linked to the shift with null checklist_item_id
            expect(inserts[1].payload.operator_label).toBe('Clerk 2');
            expect(inserts[1].payload.shift_id).toBe('shift-1');
            expect(inserts[1].payload.checklist_item_id).toBeNull();
        });

        it('rejects submission if all clerk tender fields are empty', async () => {
            const res = await PUT(
                req({
                    operator_label: 'Clerk 1',
                    cash_sales: '',
                    eftpos_sales: '',
                }),
                { params: Promise.resolve({ id: 'shift-1', itemId: 'item-1' }) },
            );

            expect(res.status).toBe(400);
            const json = await res.json();
            expect(json.error).toMatch(/Enter cash sales, card sales, or both/i);
        });
    });

    describe('GET: Retrieves saved sales and clerks list', () => {
        it('returns clerks list with formatted sales and attribution', async () => {
            tablesByOp.ShiftSale = {
                select: {
                    data: [
                        {
                            shift_sale_id: 'sale-sibling-2',
                            operator_label: 'Clerk 2',
                            cash_sales: 30,
                            eftpos_sales: 70,
                            notes: '',
                            submitted_at: '2026-11-03T04:00:00Z',
                        },
                    ],
                    error: null,
                },
            };

            const res = await GET(
                req({}),
                { params: Promise.resolve({ id: 'shift-1', itemId: 'item-1' }) },
            );

            expect(res.status).toBe(200);
            const json = await res.json();
            expect(json.success).toBe(true);
            expect(json.data.clerks).toBeDefined();
        });
    });

    describe('PUT: safe drop per clerk (the cash picked up counts as cash sales)', () => {
        it('counts the safe drop as cash sales and warns the owner about Clerk 2 only', async () => {
            tablesByOp.ShiftSale = {
                insert: { data: { shift_sale_id: 'sale-1', operator_label: 'Clerk 1' }, error: null },
            };
            tablesByOp.ShiftChecklistItem = {
                update: { data: { checklist_item_id: 'item-1', status: 'done' }, error: null },
            };

            const res = await PUT(
                req({
                    clerks: [
                        // $1.00 short: under the $2 limit, no warning.
                        { operator_label: 'Clerk 1', pos_cash_sales: '33.65', safe_drop_total: '32.65', eftpos_sales: '372.30' },
                        // $3.00 short: warned.
                        { operator_label: 'Clerk 2', pos_cash_sales: '120.00', safe_drop_total: '117.00', eftpos_sales: '80.00' },
                    ],
                }),
                { params: Promise.resolve({ id: 'shift-1', itemId: 'item-1' }) },
            );

            expect(res.status).toBe(201);
            const inserts = ops.filter((o) => o.table === 'ShiftSale' && o.op === 'insert');
            expect(inserts[0].payload.cash_sales).toBe(32.65);
            expect(inserts[0].payload.safe_drop_total).toBe(32.65);
            expect(inserts[0].payload.drawer_variance).toBe(1);
            expect(inserts[0].payload.variance_flagged).toBe(false);
            expect(inserts[1].payload.cash_sales).toBe(117);
            expect(inserts[1].payload.drawer_variance).toBe(3);
            expect(inserts[1].payload.variance_flagged).toBe(true);
            // Both clerk rows wait for the owner (054).
            expect(inserts[0].payload.approval_status).toBe('pending');
            expect(inserts[1].payload.approval_status).toBe('pending');

            expect(notifyCalls).toHaveLength(1);
            const flagged = notifyCalls[0].clerks.filter((c: any) => c.flagged);
            expect(flagged).toHaveLength(1);
            expect(flagged[0].operator_label).toBe('Clerk 2');
            expect(flagged[0].warning).toMatch(/^Mismatch warning for Clerk 2: safe drop was short by \$3\.00/);

            const json = await res.json();
            expect(json.message).toContain('Mismatch warning for Clerk 2');
        });

        it('flags exactly $2.00 and keeps the POS cash when no safe drop is entered', async () => {
            tablesByOp.ShiftSale = { insert: { data: { shift_sale_id: 'sale-1' }, error: null } };
            tablesByOp.ShiftChecklistItem = { update: { data: {}, error: null } };

            await PUT(
                req({
                    clerks: [
                        { operator_label: 'Clerk 1', pos_cash_sales: '50.00', safe_drop_total: '52.00', eftpos_sales: '' },
                        { operator_label: 'Clerk 2', pos_cash_sales: '40.00', safe_drop_total: '', eftpos_sales: '10' },
                    ],
                }),
                { params: Promise.resolve({ id: 'shift-1', itemId: 'item-1' }) },
            );

            const inserts = ops.filter((o) => o.table === 'ShiftSale' && o.op === 'insert');
            expect(inserts[0].payload.variance_flagged).toBe(true);
            expect(inserts[0].payload.drawer_variance).toBe(-2);
            expect(inserts[1].payload.cash_sales).toBe(40);
            expect(inserts[1].payload.drawer_variance).toBeNull();
            expect(inserts[1].payload.variance_flagged).toBe(false);
            expect(notifyCalls[0].clerks[0].warning).toMatch(/over by \$2\.00/);
        });
    });

    describe('PUT: a plain employee (no "User" row)', () => {
        it('saves the real person, and before migration 056 retries without them (ShiftSale_reviewed_by_fkey)', async () => {
            let attempts = 0;
            tablesByOp.ShiftSale = {
                insert: () => (++attempts === 1
                    ? { data: null, error: { message: 'insert or update on table "ShiftSale" violates foreign key constraint "ShiftSale_reviewed_by_fkey"', code: '23503' } }
                    : { data: { shift_sale_id: 'sale-1' }, error: null }),
            };
            tablesByOp.ShiftChecklistItem = { update: { data: {}, error: null } };

            const res = await PUT(
                req({ clerks: [{ operator_label: 'Clerk 2', safe_drop_total: '70.45', pos_cash_sales: '70.60', eftpos_sales: '430.30' }] }),
                { params: Promise.resolve({ id: 'shift-1', itemId: 'item-1' }) },
            );
            expect(res.status).toBe(201);
            const inserts = ops.filter((o) => o.table === 'ShiftSale' && o.op === 'insert');
            expect(inserts[0].payload.reviewed_by).toBe('user-emp-1');   // tried with the person first
            expect(inserts[1].payload.reviewed_by).toBeNull();           // then without, and saved
            expect(inserts[1].payload.entered_by).toBeNull();
            expect(inserts[1].payload.entered_by_employee_id).toBe('emp-1');
        });

        it('keeps the person when the database accepts them (after 056, or a manager)', async () => {
            tablesByOp.ShiftSale = { insert: { data: { shift_sale_id: 'sale-1' }, error: null } };
            tablesByOp.ShiftChecklistItem = { update: { data: {}, error: null } };
            await PUT(req({ clerks: [{ operator_label: 'Clerk 1', safe_drop_total: '10', pos_cash_sales: '10', eftpos_sales: '' }] }), { params: Promise.resolve({ id: 'shift-1', itemId: 'item-1' }) });
            const inserts = ops.filter((o) => o.table === 'ShiftSale' && o.op === 'insert');
            expect(inserts).toHaveLength(1);
            expect(inserts[0].payload.entered_by).toBe('user-emp-1');
        });
    });

    describe('PUT: each clerk on its own (2026-11-07)', () => {
        const approvedClerk1 = {
            shift_sale_id: 'c1', checklist_item_id: 'item-1', shift_id: 'shift-1', operator_label: 'Clerk 1',
            cash_sales: 100, eftpos_sales: 200, approval_status: 'approved', approval_decided_at: '2026-11-03T05:00:00Z',
            image_paths: ['biz-1/sales-task/docket-1.jpg'], trading_date: '2026-11-03',
        };

        it('submits a second clerk after the first was approved, leaving the unchanged approved clerk as it is', async () => {
            Object.assign(ctxOverride, { sale: approvedClerk1, rows: [approvedClerk1], approval: 'approved' });
            tablesByOp.ShiftSale = { insert: { data: { shift_sale_id: 'c2', operator_label: 'Clerk 2' }, error: null } };

            const res = await PUT(
                req({
                    clerks: [
                        // Sent back by the form exactly as approved: left alone, still approved.
                        { shift_sale_id: 'c1', operator_label: 'Clerk 1', pos_cash_sales: '100', eftpos_sales: '200' },
                        { operator_label: 'Clerk 2', safe_drop_total: '50', eftpos_sales: '70' },
                    ],
                    image_paths: ['biz-1/sales-task/docket-1.jpg', 'biz-1/sales-task/docket-2.jpg'],
                }),
                { params: Promise.resolve({ id: 'shift-1', itemId: 'item-1' }) },
            );

            expect(res.status).toBe(201);
            const saleOps = ops.filter((o) => o.table === 'ShiftSale');
            // Nothing written to the approved clerk.
            expect(saleOps.some((o) => o.op === 'update' && o.filters.some(([, v]) => v === 'c1'))).toBe(false);
            const insert = saleOps.find((o) => o.op === 'insert')!;
            expect(insert.payload.operator_label).toBe('Clerk 2');
            expect(insert.payload.checklist_item_id).toBeNull();
            expect(insert.payload.approval_status).toBe('pending');
            // Only the new photo goes with the new clerk; the approved clerk keeps its own.
            expect(insert.payload.image_paths).toEqual(['biz-1/sales-task/docket-2.jpg']);
            // The owner hears about Clerk 2 only.
            expect(notifyCalls.at(-1).clerks.map((c: any) => c.operator_label)).toEqual(['Clerk 2']);
        });

        it('an approved clerk stays editable until clock-out; a change sends it back to the owner', async () => {
            Object.assign(ctxOverride, { sale: approvedClerk1, rows: [approvedClerk1], approval: 'approved' });
            tablesByOp.ShiftSale = { update: { data: { shift_sale_id: 'c1', operator_label: 'Clerk 1' }, error: null } };
            const res = await PUT(
                req({
                    clerks: [{ shift_sale_id: 'c1', operator_label: 'Clerk 1', pos_cash_sales: '110', eftpos_sales: '200' }],
                    image_paths: ['biz-1/sales-task/docket-1.jpg'],
                }),
                { params: Promise.resolve({ id: 'shift-1', itemId: 'item-1' }) },
            );
            expect(res.status).toBe(200);
            const update = ops.find((o) => o.table === 'ShiftSale' && o.op === 'update')!;
            expect(update.filters).toContainEqual(['shift_sale_id', 'c1']);
            expect(update.payload.cash_sales).toBe(110);
            expect(update.payload.approval_status).toBe('pending');
        });

        it('refuses a submit when nothing has changed', async () => {
            Object.assign(ctxOverride, { sale: approvedClerk1, rows: [approvedClerk1], approval: 'approved' });
            const res = await PUT(
                req({
                    clerks: [{ shift_sale_id: 'c1', operator_label: 'Clerk 1', pos_cash_sales: '100', eftpos_sales: '200' }],
                    image_paths: ['biz-1/sales-task/docket-1.jpg'],
                }),
                { params: Promise.resolve({ id: 'shift-1', itemId: 'item-1' }) },
            );
            expect(res.status).toBe(400);
            expect(ops.some((o) => o.table === 'ShiftSale' && (o.op === 'update' || o.op === 'insert'))).toBe(false);
        });

        it('after clock-out, lets only the sent-back clerk change, and adds no new one', async () => {
            const rejected2 = { shift_sale_id: 'c2', checklist_item_id: null, shift_id: 'shift-1', operator_label: 'Clerk 2', cash_sales: 50, eftpos_sales: 70, approval_status: 'rejected', trading_date: '2026-11-03' };
            Object.assign(ctxOverride, { sale: approvedClerk1, rows: [approvedClerk1, rejected2], approval: 'rejected', onlyRejected: true });

            const added = await PUT(
                req({ clerks: [{ operator_label: 'Clerk 3', safe_drop_total: '10', eftpos_sales: '0' }] }),
                { params: Promise.resolve({ id: 'shift-1', itemId: 'item-1' }) },
            );
            expect(added.status).toBe(403);

            ops = [];
            tablesByOp.ShiftSale = { update: { data: { shift_sale_id: 'c2', operator_label: 'Clerk 2' }, error: null } };
            const fixed = await PUT(
                req({ clerks: [{ shift_sale_id: 'c2', operator_label: 'Clerk 2', safe_drop_total: '55', eftpos_sales: '70' }] }),
                { params: Promise.resolve({ id: 'shift-1', itemId: 'item-1' }) },
            );
            expect(fixed.status).toBe(200);
            const update = ops.find((o) => o.table === 'ShiftSale' && o.op === 'update')!;
            expect(update.filters).toContainEqual(['shift_sale_id', 'c2']);
            expect(update.payload.approval_status).toBe('pending');
        });

        it('removing a waiting clerk deletes only that row, never clerk 1', async () => {
            const pending2 = { shift_sale_id: 'c2', checklist_item_id: null, shift_id: 'shift-1', operator_label: 'Clerk 2', approval_status: 'pending', trading_date: '2026-11-03' };
            const pending3 = { shift_sale_id: 'c3', checklist_item_id: null, shift_id: 'shift-1', operator_label: 'Clerk 3', approval_status: 'pending', trading_date: '2026-11-03' };
            Object.assign(ctxOverride, { sale: approvedClerk1, rows: [approvedClerk1, pending2, pending3], approval: 'pending' });
            tablesByOp.ShiftSale = { update: { data: { shift_sale_id: 'c2', operator_label: 'Clerk 2' }, error: null } };

            const res = await PUT(
                req({
                    clerks: [
                        { shift_sale_id: 'c1', operator_label: 'Clerk 1', pos_cash_sales: '100', eftpos_sales: '200' },
                        { shift_sale_id: 'c2', operator_label: 'Clerk 2', safe_drop_total: '50', eftpos_sales: '70' },
                    ],
                    image_paths: ['biz-1/sales-task/docket-1.jpg'],
                }),
                { params: Promise.resolve({ id: 'shift-1', itemId: 'item-1' }) },
            );
            expect(res.status).toBe(200);
            const del = ops.find((o) => o.table === 'ShiftSale' && o.op === 'delete')!;
            expect(del.filters).toContainEqual(['in:shift_sale_id', ['c3']]);
            expect(del.filters).toContainEqual(['is:checklist_item_id', null]);
        });

        it('before clock-out an approved extra clerk can be removed too', async () => {
            const approved2 = { shift_sale_id: 'c2', checklist_item_id: null, shift_id: 'shift-1', operator_label: 'Clerk 2', cash_sales: 50, eftpos_sales: 70, approval_status: 'approved', trading_date: '2026-11-03' };
            Object.assign(ctxOverride, { sale: approvedClerk1, rows: [approvedClerk1, approved2], approval: 'approved' });
            const res = await PUT(
                req({
                    clerks: [{ shift_sale_id: 'c1', operator_label: 'Clerk 1', pos_cash_sales: '100', eftpos_sales: '200' }],
                    image_paths: ['biz-1/sales-task/docket-1.jpg'],
                }),
                { params: Promise.resolve({ id: 'shift-1', itemId: 'item-1' }) },
            );
            expect(res.status).toBe(200);
            const del = ops.find((o) => o.table === 'ShiftSale' && o.op === 'delete')!;
            expect(del.filters).toContainEqual(['in:shift_sale_id', ['c2']]);
            // Clerk 1 was resent unchanged: not written.
            expect(ops.some((o) => o.table === 'ShiftSale' && o.op === 'update')).toBe(false);
        });
    });
});

