import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

/**
 * GET /api/daily-orders/history is a staff member's OWN order history. It runs
 * on the admin client, so the filters are the only thing between one person and
 * everyone else's orders.
 */

let authUser: any = null;
let filters: Array<[string, unknown]> = [];
let rows: any[] = [];

vi.mock('@/lib/permissions', () => ({ requirePermission: async () => authUser }));
vi.mock('@/lib/supabase/admin', () => ({
    createAdminClient: () => ({
        from: () => {
            const q: any = {
                select: () => q,
                eq: (c: string, v: unknown) => { filters.push([c, v]); return q; },
                order: () => q,
                limit: () => q,
                then: (res: any, rej: any) => Promise.resolve({
                    data: rows.filter((r) => filters.every(([c, v]) => r[c] === v)),
                    error: null,
                }).then(res, rej),
            };
            return q;
        },
    }),
}));

import { GET } from '@/app/api/daily-orders/history/route';

const get = async () => {
    const res = await GET({ url: 'http://x/api/daily-orders/history' } as unknown as NextRequest);
    return { status: res.status, body: (await res.json()) as any };
};

beforeEach(() => {
    filters = [];
    rows = [
        { report_id: 'r-mine', business_id: 'biz-1', confirmed_by: 'u-me', category_id: 'c1', order_date: '2026-10-16', shift_id: 's1', confirmed_at: '2026-10-16T01:00:00Z', payload: { manual: true, items: [{ name: 'Milk', quantity: 4, completed: true }, { name: 'Cream', quantity: 0, completed: false }] }, category: { category_name: 'Dairy' } },
        { report_id: 'r-colleague', business_id: 'biz-1', confirmed_by: 'u-other', category_id: 'c1', order_date: '2026-10-16', shift_id: 's2', confirmed_at: '2026-10-16T02:00:00Z', payload: {}, category: { category_name: 'Dairy' } },
        { report_id: 'r-foreign', business_id: 'biz-2', confirmed_by: 'u-me', category_id: 'c9', order_date: '2026-10-16', shift_id: 's9', confirmed_at: '2026-10-16T03:00:00Z', payload: {}, category: { category_name: 'X' } },
    ];
});

describe('GET /api/daily-orders/history', () => {
    it('returns only the caller’s own orders in their own business', async () => {
        authUser = { user_id: 'u-me', business_id: 'biz-1', role: 'employee' };
        const res = await get();
        expect(res.status).toBe(200);
        expect(filters).toEqual(expect.arrayContaining([['business_id', 'biz-1'], ['confirmed_by', 'u-me']]));
        expect(res.body.data.orders.map((o: any) => o.id)).toEqual(['r-mine']);
    });

    it('marks manual orders and lists only what was actually ordered', async () => {
        authUser = { user_id: 'u-me', business_id: 'biz-1', role: 'employee' };
        const [order] = (await get()).body.data.orders;
        expect(order.manual).toBe(true);
        expect(order.orderedItems).toEqual([{ name: 'Milk', quantity: 4, unit: null }]);
    });

    it('refuses someone not signed in', async () => {
        authUser = null;
        expect((await get()).status).toBe(401);
    });
});
