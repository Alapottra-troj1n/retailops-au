import { describe, it, expect } from 'vitest';
import {
    isOrderTask,
    orderCategoryIdFor,
    ordersBasePath,
    orderLinkForTask,
} from '@/lib/orders/shift-link';

const CAT = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

describe('isOrderTask — what earns a "Go to Orders" link', () => {
    it('accepts a row carrying the category foreign key', () => {
        expect(isOrderTask({ task_text: 'Anything at all', order_category_id: CAT })).toBe(true);
    });

    it('accepts the [category_id:…] tag the templates stamp in', () => {
        expect(isOrderTask({ task_text: 'Stock check', instructions: `Do it [category_id:${CAT}]` })).toBe(true);
    });

    it('accepts the "Order <category>" naming convention', () => {
        expect(isOrderTask({ task_text: 'Order Fruit & Veg' })).toBe(true);
        expect(isOrderTask({ task_text: '  order   dairy ' })).toBe(true);
    });

    /**
     * The regression. The old test was `task_text.includes('order')`, so every
     * one of these grew an ordering link that resolved to no category and
     * dropped the user on the orders dashboard.
     */
    it('rejects tasks that merely contain the word "order"', () => {
        expect(isOrderTask({ task_text: 'Reorder the chairs' })).toBe(false);
        expect(isOrderTask({ task_text: 'Check the order of service' })).toBe(false);
        expect(isOrderTask({ task_text: 'Put the stockroom in order' })).toBe(false);
    });

    it('rejects empty and absent rows', () => {
        expect(isOrderTask(null)).toBe(false);
        expect(isOrderTask({})).toBe(false);
    });
});

describe('orderCategoryIdFor — most trustworthy source wins', () => {
    const daily = [{ category_id: 'cat-veg', category: { category_name: 'Fruit & Veg' } }];

    it('prefers the foreign key over everything else', () => {
        expect(orderCategoryIdFor(
            { task_text: 'Order Fruit & Veg', order_category_id: CAT, instructions: '[category_id:11111111-2222-3333-4444-555555555555]' },
            daily
        )).toBe(CAT);
    });

    it('falls back to the instructions tag', () => {
        expect(orderCategoryIdFor({ task_text: 'Order Fruit & Veg', instructions: `[category_id:${CAT}]` }, daily)).toBe(CAT);
    });

    it('falls back to matching the name against the daily orders', () => {
        expect(orderCategoryIdFor({ task_text: 'Order Fruit & Veg' }, daily)).toBe('cat-veg');
        // Whitespace and case are collapsed on both sides.
        expect(orderCategoryIdFor({ task_text: 'order   fruit &  veg' }, daily)).toBe('cat-veg');
    });

    it('returns null when nothing resolves', () => {
        expect(orderCategoryIdFor({ task_text: 'Order Meat' }, daily)).toBeNull();
        expect(orderCategoryIdFor({ task_text: 'Order Meat' }, [])).toBeNull();
        expect(orderCategoryIdFor(null, daily)).toBeNull();
    });
});

describe('ordersBasePath', () => {
    it('sends each role to its own Orders page', () => {
        expect(ordersBasePath('owner')).toBe('/owner/orders');
        expect(ordersBasePath('manager')).toBe('/manager/orders');
        expect(ordersBasePath('supervisor')).toBe('/manager/orders');
        expect(ordersBasePath('employee')).toBe('/employee/orders');
        expect(ordersBasePath(undefined)).toBe('/employee/orders');
    });
});

describe('orderLinkForTask', () => {
    const daily = [{ category_id: 'cat-veg', category: { category_name: 'Fruit & Veg' } }];

    it('deep-links to the category, carrying date and shift', () => {
        expect(orderLinkForTask({
            role: 'manager',
            task: { task_text: 'Order Fruit & Veg' },
            shiftId: 'shift-1',
            shiftDate: '2026-08-28',
            dailyOrderTasks: daily,
        })).toBe('/manager/orders/cat-veg?date=2026-08-28&shift_id=shift-1');
    });

    it('trims a timestamp down to its date', () => {
        expect(orderLinkForTask({
            role: 'employee',
            task: { order_category_id: CAT },
            shiftId: 'shift-1',
            shiftDate: '2026-08-28T00:00:00+10:00',
        })).toBe(`/employee/orders/${CAT}?date=2026-08-28&shift_id=shift-1`);
    });

    it('falls back to the dashboard when the category cannot be resolved', () => {
        expect(orderLinkForTask({
            role: 'owner',
            task: { task_text: 'Order Meat' },
            shiftId: 'shift-9',
            dailyOrderTasks: daily,
        })).toBe('/owner/orders?shift_id=shift-9');
    });

    it('omits absent parameters rather than emitting empty ones', () => {
        expect(orderLinkForTask({ role: 'employee', task: { order_category_id: CAT } }))
            .toBe(`/employee/orders/${CAT}`);
    });
});
