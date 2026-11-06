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
        not: () => q,
        is: (c: string, v: unknown) => { filters.push([`is:${c}`, v]); return q; },
        in: (c: string, v: unknown[]) => { filters.push([`in:${c}`, v]); return q; },
        order: () => q,
        limit: () => q,
        then: (res: any, rej: any) => {
            if (table === 'ShiftSale' && !filters.some(([c]) => c === 'is:checklist_item_id')) saleFilters = filters;
            let rows = tables[table] ?? [];
            for (const [c, v] of filters) {
                if (c.startsWith('in:')) rows = rows.filter((r) => (v as unknown[]).includes(r[c.slice(3)]));
                else if (c.startsWith('is:')) rows = rows.filter((r) => r[c.slice(3)] === v);
                else if (c !== 'business_id') rows = rows.filter((r) => r[c] === v);
            }
            if (table === 'ShiftSale' && !filters.some(([c]) => c === 'is:checklist_item_id')) rows = rows.filter((r) => r.checklist_item_id);
            return Promise.resolve({ data: rows, error: null }).then(res, rej);
        },
    };
    return q;
}

vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ from: query }) }));
vi.mock('@/lib/auth', () => ({ requireRole: async () => ({ user_id: 'owner-1', business_id: 'biz-1', role: 'owner' }) }));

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
    tables = {
        ShiftSale: [
            // Returned in the order the database would give for newest-first.
            sale({ shift_sale_id: 'new', checklist_item_id: 'item-live', approval_status: 'pending', submitted_at: '2026-11-06T11:38:00Z' }),
            sale({ shift_sale_id: 'old', checklist_item_id: 'item-gone', approval_status: 'rejected', submitted_at: '2026-11-06T11:14:00Z' }),
        ],
        ShiftChecklistItem: [{ checklist_item_id: 'item-live' }],
        Shift: [{ shift_id: 'shift-1', employee_id: 'FRE0002' }],
        Employee: [{ employee_id: 'FRE0002', first_name: 'Fred', last_name: 'Smith' }],
    };
});

describe('GET /api/sales/approvals', () => {
    it('from a notification, opens the entry waiting, not an older one whose task was removed', async () => {
        const { body } = await call('shift_id=shift-1');
        expect(body.data.entries.map((e: any) => e.checklist_item_id)).toEqual(['item-live']);
        expect(body.data.entries[0].approval_status).toBe('pending');
    });

    it('puts a pending entry before a newer decided one for the same shift', async () => {
        tables.ShiftChecklistItem = [{ checklist_item_id: 'item-live' }, { checklist_item_id: 'item-gone' }];
        tables.ShiftSale = [
            sale({ shift_sale_id: 'b', checklist_item_id: 'item-gone', approval_status: 'rejected', submitted_at: '2026-11-06T12:00:00Z' }),
            sale({ shift_sale_id: 'a', checklist_item_id: 'item-live', approval_status: 'pending', submitted_at: '2026-11-06T11:00:00Z' }),
        ];
        const { body } = await call('shift_id=shift-1');
        expect(body.data.entries[0].checklist_item_id).toBe('item-live');
    });

    it('leaves entries whose task is gone out of the lists too', async () => {
        const { body } = await call('status=rejected');
        expect(body.data.entries).toEqual([]);
    });

    it('count=1 returns only how many are waiting, for the menu badge', async () => {
        const { body } = await call('count=1');
        expect(body.data).toEqual({ count: 1, setup_required: false });
        expect(saleFilters).toContainEqual(['approval_status', 'pending']);
    });
});
