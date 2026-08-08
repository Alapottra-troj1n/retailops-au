import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Regression tests for copyTemplateTasksToShift (plan 6.1).
 *
 * This runs whenever a roster shift is created, and it is the origin of every
 * ordering checklist task — which makes it the source of the enforcement chain:
 *
 *   copyTemplateTasksToShift creates the task as is_required + pending
 *     -> validateClockOutChecklist blocks clock-out while it is pending
 *        -> verifyOrderingTaskCompleteness gates marking it done
 *
 * If the required/pending defaults ever regress, ordering enforcement silently
 * stops. These tests pin that down.
 */

type Result = { data?: any; error?: any };
type Op = { table: string; op: string; payload?: any };

function makeQuery(result: Result, record: (op: Omit<Op, 'table'>) => void) {
    let op = 'select';
    let payload: any;
    const q: any = {
        select: () => q,
        insert: (p: any) => { op = 'insert'; payload = p; record({ op, payload }); return q; },
        update: (p: any) => { op = 'update'; payload = p; record({ op, payload }); return q; },
        delete: () => { op = 'delete'; record({ op }); return q; },
        eq: () => q,
        in: () => q,
        not: () => q,
        is: () => q,
        order: () => q,
        single: () => Promise.resolve(result),
        maybeSingle: () => Promise.resolve(result),
        then: (res: any, rej: any) => Promise.resolve(result).then(res, rej),
    };
    return q;
}

function makeClient(results: Record<string, Result>, log: Op[]) {
    return {
        from: (table: string) =>
            makeQuery(results[table] ?? { data: [], error: null }, (o) => log.push({ table, ...o })),
    } as any;
}

vi.mock('../notifications', () => ({
    createNotification: vi.fn().mockResolvedValue(undefined),
}));

import { copyTemplateTasksToShift } from '@/lib/checklist-engine';

const ORDERING_TEMPLATE = {
    template_id: 'tpl-order',
    name: 'Daily Ordering',
    category: 'ordering',
    selected_categories: null,
};

const SHIFT_WITH_EMPLOYEE = {
    shift_date: '2026-08-06',
    employee_id: 'EMP001',
    Employee: {
        employee_id: 'EMP001',
        first_name: 'Sam',
        last_name: 'Taylor',
        role: 'employee',
        user_id: 'user-1',
    },
};

const category = (id: string, name: string, responsible_role = 'employee') => ({
    category_id: id,
    category_name: name,
    responsible_role,
});

function run(overrides: Record<string, Result> = {}, shiftType = 'morning') {
    const log: Op[] = [];
    const client = makeClient(
        {
            ShiftTypeTemplateDefault: { data: [{ template_id: 'tpl-order' }], error: null },
            ChecklistTemplate: { data: [ORDERING_TEMPLATE], error: null },
            Shift: { data: SHIFT_WITH_EMPLOYEE, error: null },
            User: { data: null, error: null },
            OrderCategory: {
                data: [category('cat-1', 'Fruit & Veg'), category('cat-2', 'Dairy & Milk')],
                error: null,
            },
            ChecklistTemplateItem: { data: [], error: null },
            ShiftChecklistItem: { data: [], error: null },
            ...overrides,
        },
        log
    );
    return { log, promise: copyTemplateTasksToShift('shift-1', shiftType, 'biz-1', client) };
}

const insertedItems = (log: Op[]) =>
    (log.find(o => o.table === 'ShiftChecklistItem' && o.op === 'insert')?.payload as any[]) ?? [];

beforeEach(() => vi.clearAllMocks());

describe('copyTemplateTasksToShift — ordering task generation', () => {
    it('creates one task per active order category', async () => {
        const { log, promise } = run();
        await promise;

        const items = insertedItems(log);
        expect(items.map(i => i.task_text)).toEqual(['Order Fruit & Veg', 'Order Dairy & Milk']);
    });

    it('creates ordering tasks as REQUIRED and PENDING', async () => {
        // The whole clock-out gate depends on both of these. If either regresses,
        // staff can clock out without ordering and nothing will report it.
        const { log, promise } = run();
        await promise;

        for (const item of insertedItems(log)) {
            expect(item.is_required).toBe(true);
            expect(item.status).toBe('pending');
            expect(item.completed_by).toBeNull();
            expect(item.completed_at).toBeNull();
        }
    });

    it('stamps order_category_id — the durable task -> category link', async () => {
        // Migration 002. Replaces parsing the category name out of task_text,
        // which broke on rename and on freely-named tasks.
        const { log, promise } = run();
        await promise;

        const items = insertedItems(log);
        expect(items.map(i => i.order_category_id)).toEqual(['cat-1', 'cat-2']);
    });

    it('still embeds the category id in the instructions', async () => {
        // Retained: it is what migration 002's backfill reads for existing rows.
        const { log, promise } = run();
        await promise;

        const [first] = insertedItems(log);
        expect(first.instructions).toContain('[category_id:cat-1]');
    });

    it('skips owner-restricted categories for a plain employee', async () => {
        const { log, promise } = run({
            OrderCategory: {
                data: [category('cat-1', 'Fruit & Veg'), category('cat-liquor', 'Liquor', 'owner')],
                error: null,
            },
        });
        await promise;

        const texts = insertedItems(log).map(i => i.task_text);
        expect(texts).toContain('Order Fruit & Veg');
        expect(texts).not.toContain('Order Liquor');
    });

    it('skips manager-restricted categories for a plain employee', async () => {
        const { log, promise } = run({
            OrderCategory: {
                data: [category('cat-1', 'Fruit & Veg'), category('cat-2', 'Bulk Goods', 'manager')],
                error: null,
            },
        });
        await promise;

        expect(insertedItems(log).map(i => i.task_text)).toEqual(['Order Fruit & Veg']);
    });

    it('does not duplicate a task the shift already has', async () => {
        const { log, promise } = run({
            ShiftChecklistItem: { data: [{ task_text: 'Order Fruit & Veg' }], error: null },
        });
        await promise;

        expect(insertedItems(log).map(i => i.task_text)).toEqual(['Order Dairy & Milk']);
    });

    it('inserts nothing when the shift type has no default templates', async () => {
        const { log, promise } = run({
            ShiftTypeTemplateDefault: { data: [], error: null },
        });
        await promise;

        expect(insertedItems(log)).toEqual([]);
    });

    it('stamps the shift and business on every generated item', async () => {
        const { log, promise } = run();
        await promise;

        for (const item of insertedItems(log)) {
            expect(item.shift_id).toBe('shift-1');
            expect(item.business_id).toBe('biz-1');
            expect(item.source_template_id).toBe('tpl-order');
        }
    });
});
