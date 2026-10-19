import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/order-guide-engine', () => ({ requiresOrderShift: (role: string) => role !== 'owner' }));

import { canOrderCategory, canPlaceManualOrders, manualOrderProblem, orderCategoryIdsOnShift } from '@/lib/orders/manual-order';

/**
 * The manual-order rules: which categories a person may order, which are
 * already tasks on their shift (and so are NOT manual orders), and the
 * combined refusal both the ordering screen and the confirmation use.
 */

type Row = Record<string, any>;

function fakeSupabase(rows: Record<string, Row[]>) {
    return {
        from: (table: string) => {
            const filters: Array<[string, unknown]> = [];
            const inFilters: Array<[string, unknown[]]> = [];
            const q: any = {
                select: () => q,
                eq: (c: string, v: unknown) => { filters.push([c, v]); return q; },
                in: (c: string, v: unknown[]) => { inFilters.push([c, v]); return q; },
                then: (res: any, rej: any) => Promise.resolve({
                    data: (rows[table] ?? []).filter((r) =>
                        filters.every(([c, v]) => r[c] === v) && inFilters.every(([c, v]) => v.includes(r[c]))),
                    error: null,
                }).then(res, rej),
            };
            return q;
        },
    } as any;
}

const MILK = { category_id: 'cat-milk', category_name: 'Dairy & Milk', responsible_role: 'employee' };
const VEG = { category_id: 'cat-veg', category_name: 'Fruit & Veg', responsible_role: 'employee' };
const BREAD = { category_id: 'cat-bread', category_name: 'Bread', responsible_role: 'employee' };

describe('canOrderCategory', () => {
    it('keeps liquor to the owner and to staff given the liquor flag', () => {
        const liquor = { category_id: 'l', category_name: 'Liquor Key Items' };
        expect(canOrderCategory({ role: 'employee' }, liquor)).toBe(false);
        expect(canOrderCategory({ role: 'manager' }, liquor)).toBe(false);
        expect(canOrderCategory({ role: 'employee', can_order_liquor: true }, liquor)).toBe(true);
        expect(canOrderCategory({ role: 'owner' }, liquor)).toBe(true);
    });

    it('treats the responsible role as a floor', () => {
        const mgr = { category_id: 'm', category_name: 'Tobacco', responsible_role: 'manager' };
        const own = { category_id: 'o', category_name: 'Stationery', responsible_role: 'owner' };
        expect(canOrderCategory({ role: 'employee' }, mgr)).toBe(false);
        expect(canOrderCategory({ role: 'manager' }, mgr)).toBe(true);
        expect(canOrderCategory({ role: 'manager' }, own)).toBe(false);
        expect(canOrderCategory({ role: 'employee' }, MILK)).toBe(true);
        expect(canOrderCategory({ role: 'employee' }, { category_id: 'x', category_name: 'Juice' })).toBe(true);
    });
});

describe('canPlaceManualOrders', () => {
    it('is for everyone shift-bound, not the owner', () => {
        expect(canPlaceManualOrders('employee')).toBe(true);
        expect(canPlaceManualOrders('manager')).toBe(true);
        expect(canPlaceManualOrders('owner')).toBe(false);
    });
});

describe('orderCategoryIdsOnShift', () => {
    const rows = {
        ShiftChecklistItem: [
            { business_id: 'biz-1', shift_id: 'shift-1', task_text: 'Order whatever', order_category_id: 'cat-veg', source_item_id: null },
            { business_id: 'biz-1', shift_id: 'shift-1', task_text: 'Restock', order_category_id: null, source_item_id: 'tpl-item-1' },
            { business_id: 'biz-1', shift_id: 'shift-1', task_text: 'Order  bread ', order_category_id: null, source_item_id: null },
            { business_id: 'biz-1', shift_id: 'shift-1', task_text: 'Reorder the chairs', order_category_id: null, source_item_id: null },
            { business_id: 'biz-1', shift_id: 'shift-other', task_text: 'Order Dairy & Milk', order_category_id: 'cat-milk', source_item_id: null },
        ],
        ChecklistTemplateItem: [
            { item_id: 'tpl-item-1', instructions: 'Count the fridge [category_id:0b7c4a8e-1f2d-4c3b-9a5e-6d7f8a9b0c1d]' },
        ],
    };

    it('finds a category by foreign key, template tag and legacy task text', async () => {
        const found = await orderCategoryIdsOnShift(fakeSupabase(rows), 'biz-1', 'shift-1', [MILK, VEG, BREAD]);
        expect(found.has('cat-veg')).toBe(true);
        expect(found.has('0b7c4a8e-1f2d-4c3b-9a5e-6d7f8a9b0c1d')).toBe(true);
        expect(found.has('cat-bread')).toBe(true);
    });

    it('does not count another shift’s tasks, or a task that merely says "order"', async () => {
        const found = await orderCategoryIdsOnShift(fakeSupabase(rows), 'biz-1', 'shift-1', [MILK, VEG, BREAD]);
        expect(found.has('cat-milk')).toBe(false);
        expect(found.size).toBe(3);
    });
});

describe('manualOrderProblem', () => {
    const supabase = fakeSupabase({
        ShiftChecklistItem: [
            { business_id: 'biz-1', shift_id: 'shift-1', task_text: 'Order Fruit & Veg', order_category_id: 'cat-veg', source_item_id: null },
        ],
    });
    const base = { user: { role: 'employee' }, businessId: 'biz-1', shiftId: 'shift-1', date: '2026-10-16', today: '2026-10-16', category: MILK };

    it('allows a category that is not on the shift, today', async () => {
        expect(await manualOrderProblem(supabase, base)).toBeNull();
    });

    it('refuses a category that is already a task on the shift', async () => {
        expect(await manualOrderProblem(supabase, { ...base, category: VEG })).toMatch(/already a task/);
    });

    it('refuses another day, no shift, an owner, and a category the person may not order', async () => {
        expect(await manualOrderProblem(supabase, { ...base, date: '2026-10-15' })).toMatch(/today/);
        expect(await manualOrderProblem(supabase, { ...base, shiftId: null })).toMatch(/published shift/);
        expect(await manualOrderProblem(supabase, { ...base, user: { role: 'owner' } })).toMatch(/Owners/);
        expect(await manualOrderProblem(supabase, { ...base, category: { category_id: 'l', category_name: 'Liquor' } })).toMatch(/not authorised/);
    });
});
