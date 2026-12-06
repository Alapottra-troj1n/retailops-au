import { describe, expect, it } from 'vitest';
import {
    findOrderReportForTask,
    isOrderTaskItem,
    type OrderReportRow,
} from '@/components/order-guide/order-report-detail-dialog';

const CAT = '11111111-1111-1111-1111-111111111111';
const OTHER = '22222222-2222-2222-2222-222222222222';

function report(over: Partial<OrderReportRow>): OrderReportRow {
    return {
        id: 'r',
        date: '2026-12-06',
        categoryId: CAT,
        categoryName: 'fruit and veg',
        totalQuantity: 1,
        orderReference: null,
        progress: 0,
        items: [],
        confirmedAt: '2026-12-06T11:10:45Z',
        confirmedByUserName: 'Test',
        ...over,
    };
}

describe('isOrderTaskItem', () => {
    it('recognises category-linked, tagged and named order tasks', () => {
        expect(isOrderTaskItem({ item_type: 'order' })).toBe(true);
        expect(isOrderTaskItem({ item_type: 'task', order_category_id: CAT })).toBe(true);
        expect(isOrderTaskItem({ item_type: 'task', instructions: `Do it [category_id:${CAT}]` })).toBe(true);
        expect(isOrderTaskItem({ item_type: 'task', task_text: 'Order fruit and veg' })).toBe(true);
        expect(isOrderTaskItem({ item_type: 'task', task_text: 'Fruit and veg order' })).toBe(true);
    });

    it('does not treat other tasks as orders', () => {
        expect(isOrderTaskItem({ item_type: 'task', task_text: 'Reorder the chairs' })).toBe(false);
        expect(isOrderTaskItem({ item_type: 'sales_entry', task_text: 'Order sales' })).toBe(false);
        expect(isOrderTaskItem({ item_type: 'compliance_log', order_category_id: CAT })).toBe(false);
    });
});

describe('findOrderReportForTask', () => {
    it('links a plain admin task named "Order fruit and veg" to its order', () => {
        // The test-store case: the admin typed the task, so it has no category link.
        const r = report({ id: 'task-order' });
        expect(findOrderReportForTask([r], { item_type: 'task', task_text: 'Order Fruit and Veg' })?.id).toBe('task-order');
        expect(findOrderReportForTask([r], { item_type: 'task', task_text: 'Fruit  and veg order' })?.id).toBe('task-order');
    });

    it('never gives a manual order to a task', () => {
        const manual = report({ id: 'manual', manual: true });
        expect(findOrderReportForTask([manual], { item_type: 'order', order_category_id: CAT })).toBeNull();
    });

    it('picks the task order, not the manual one, for the same category', () => {
        const manual = report({ id: 'manual', manual: true, confirmedAt: '2026-12-06T12:00:00Z' });
        const task = report({ id: 'task', confirmedAt: '2026-12-06T11:00:00Z' });
        expect(findOrderReportForTask([manual, task], { item_type: 'order', order_category_id: CAT })?.id).toBe('task');
    });

    it('matches by category link before name, and uses the newest', () => {
        const older = report({ id: 'older', confirmedAt: '2026-12-06T09:00:00Z' });
        const newer = report({ id: 'newer', confirmedAt: '2026-12-06T10:00:00Z' });
        const other = report({ id: 'other', categoryId: OTHER });
        expect(findOrderReportForTask([older, other, newer], { item_type: 'order', order_category_id: CAT, task_text: 'Order something else' })?.id).toBe('newer');
        expect(findOrderReportForTask([other], { item_type: 'order', order_category_id: CAT })).toBeNull();
    });

    it('uses the [category_id:] tag when there is no link', () => {
        const r = report({ id: 'tagged' });
        expect(findOrderReportForTask([r], { item_type: 'task', task_text: 'Weekly produce', instructions: `[category_id:${CAT}]` })?.id).toBe('tagged');
    });
});
