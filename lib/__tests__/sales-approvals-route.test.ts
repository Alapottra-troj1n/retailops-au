import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

/*
 * 2026-11-06: an owner opened a "sales submitted" notification and the review
 * dialog came up empty. The shift had two entries — an older one, sent back,
 * whose task had since been removed, and the new one waiting — and the shift
 * lookup returned the old one first, whose details read "Task not found".
 */

let tables: Record<string, any[]> = {};
let saleFilters: Array<[string, unknown]> = [];

function query(table: string) {
    const filters: Array<[string, unknown]> = [];
    const q: any = {
        select: () => q,
        eq: (c: string, v: unknown) => { filters.push([c, v]); return q; },
        not: (c: string, op: string, v: unknown) => { if (op === 'is' && v === null) filters.push([`notnull:${c}`, true]); return q; },
        is: (c: string, v: unknown) => { filters.push([`is:${c}`, v]); return q; },
        in: (c: string, v: unknown[]) => { filters.push([`in:${c}`, v]); return q; },
        order: () => q,
        limit: () => q,
        then: (res: any, rej: any) => {
            if (table === 'ShiftSale' && filters.some(([c]) => c === 'notnull:shift_id')) saleFilters = filters;
            let rows = tables[table] ?? [];
            for (const [c, v] of filters) {
                if (c.startsWith('in:')) rows = rows.filter((r) => (v as unknown[]).includes(r[c.slice(3)]));
                else if (c.startsWith('is:')) rows = rows.filter((r) => (r[c.slice(3)] ?? null) === v);
                else if (c.startsWith('notnull:')) rows = rows.filter((r) => r[c.slice(8)] !== null && r[c.slice(8)] !== undefined);
                else if (c !== 'business_id') rows = rows.filter((r) => r[c] === v);
            }
            return Promise.resolve({ data: rows, error: null }).then(res, rej);
        },
    };
    return q;
}

vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ from: query }) }));
// The caller requirePermission lets through (null = refused), and what it was asked.
let caller: Record<string, unknown> | null = { user_id: 'owner-1', business_id: 'biz-1', role: 'owner' };
let asked: unknown[] = [];
vi.mock('@/lib/permissions', () => ({
    requirePermission: async (...args: unknown[]) => { asked = args; return caller; },
}));

import { GET } from '@/app/api/sales/approvals/route';

const call = async (qs: string) => {
    const url = new URL(`http://x/api/sales/approvals?${qs}`);
    const res = await GET({ nextUrl: url } as unknown as NextRequest);
    return { status: res.status, body: await res.json() };
};

const sale = (over: Record<string, unknown>) => ({
    shift_id: 'shift-1', trading_date: '2026-11-06', operator_label: 'Clerk 2', cash_sales: 76.3, eftpos_sales: 233.1,
    entered_by_employee_id: 'FRE0002', edit_count: 0, ...over,
});

beforeEach(() => {
    saleFilters = [];
    caller = { user_id: 'owner-1', business_id: 'biz-1', role: 'owner' };
    asked = [];
    tables = {
        ShiftSale: [
            // Returned in the order the database would give for newest-first.
            sale({ shift_sale_id: 'new', checklist_item_id: 'item-live', approval_status: 'pending', submitted_at: '2026-11-06T11:38:00Z' }),
            sale({ shift_sale_id: 'old', checklist_item_id: 'item-gone', approval_status: 'rejected', submitted_at: '2026-11-06T11:14:00Z' }),
        ],
        ShiftChecklistItem: [{ checklist_item_id: 'item-live', shift_id: 'shift-1' }],
        Shift: [{ shift_id: 'shift-1', employee_id: 'FRE0002' }],
        Employee: [{ employee_id: 'FRE0002', first_name: 'Fred', last_name: 'Smith' }],
    };
});

describe('GET /api/sales/approvals — who may read it (2026-11-19)', () => {
    it('asks for Sales read access, with the owner always allowed', async () => {
        await call('status=pending');
        expect(asked).toEqual(['sales', 'read', 'owner']);
    });

    it('a Sales viewer (not the owner) sees the waiting entries too', async () => {
        caller = { user_id: 'staff-1', business_id: 'biz-1', role: 'custom', base_role: 'employee', permissions: { sales: 'read' } };
        const { status, body } = await call('status=pending');
        expect(status).toBe(200);
        expect(body.data.entries.map((e: any) => e.approval_status)).toEqual(['pending']);
    });

    it('someone without Sales access is refused', async () => {
        caller = null;
        const { status } = await call('status=pending');
        expect(status).toBe(401);
    });
});

describe('GET /api/sales/approvals', () => {
    it('from a notification, opens the live entry, leaving out an older clerk row whose task was removed', async () => {
        const { body } = await call('shift_id=shift-1');
        expect(body.data.entries).toHaveLength(1);
        const entry = body.data.entries[0];
        expect(entry.checklist_item_id).toBe('item-live');
        expect(entry.clerks.map((c: any) => c.shift_sale_id)).toEqual(['new']);
        expect(entry.approval_status).toBe('pending');
    });

    it('leaves a clerk row whose task is gone out of the lists too', async () => {
        const { body } = await call('status=rejected');
        expect(body.data.entries).toEqual([]);
    });

    it('count=1 returns only how many entries have a clerk waiting, for the menu badge', async () => {
        const { body } = await call('count=1');
        expect(body.data).toEqual({ count: 1, setup_required: false });
        expect(saleFilters).toContainEqual(['approval_status', 'pending']);
    });

    describe('each clerk is approved on its own (two registers)', () => {
        beforeEach(() => {
            tables.ShiftSale = [
                // Clerk 1, submitted and approved at 3pm.
                sale({ shift_sale_id: 'c1', checklist_item_id: 'item-live', operator_label: 'Clerk 1', cash_sales: 100, eftpos_sales: 200, approval_status: 'approved', submitted_at: '2026-11-06T15:00:00Z', created_at: '2026-11-06T15:00:00Z' }),
                // Clerk 2, the second register, submitted at 6pm and waiting.
                sale({ shift_sale_id: 'c2', checklist_item_id: null, operator_label: 'Clerk 2', cash_sales: 50, eftpos_sales: 70, approval_status: 'pending', submitted_at: '2026-11-06T18:00:00Z', created_at: '2026-11-06T18:00:00Z' }),
            ];
        });

        it('lists the shift under Waiting with only the clerk waiting, and its own total', async () => {
            const { body } = await call('status=pending');
            expect(body.data.entries).toHaveLength(1);
            const e = body.data.entries[0];
            expect(e.checklist_item_id).toBe('item-live');
            expect(e.clerks.map((c: any) => c.operator_label)).toEqual(['Clerk 2']);
            expect(e.total).toBe(120);
        });

        it('keeps the approved clerk under Approved', async () => {
            const { body } = await call('status=approved');
            expect(body.data.entries[0].clerks.map((c: any) => c.operator_label)).toEqual(['Clerk 1']);
        });

        it('a shift lookup shows both clerks, clerk 1 first, with their own decisions', async () => {
            const { body } = await call('shift_id=shift-1');
            const e = body.data.entries[0];
            expect(e.clerks.map((c: any) => [c.operator_label, c.approval_status])).toEqual([['Clerk 1', 'approved'], ['Clerk 2', 'pending']]);
            expect(e.approval_status).toBe('pending');
        });
    });
});
