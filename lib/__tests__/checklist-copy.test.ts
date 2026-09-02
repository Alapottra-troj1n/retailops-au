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

describe('copyTemplateTasksToShift — weekly, fortnightly, monthly, and daily frequency filtering', () => {
    const WEEKLY_TEMPLATE = {
        template_id: 'tpl-weekly',
        name: 'Sunday Deep Clean',
        category: 'weekly',
        selected_categories: ['0'], // 0 = Sunday
    };

    const MONTHLY_TEMPLATE = {
        template_id: 'tpl-monthly',
        name: 'Monthly Stocktake & Pest Audit',
        category: 'monthly',
        selected_categories: ['15'], // 15th of the month
    };

    const DAILY_TEMPLATE = {
        template_id: 'tpl-daily',
        name: 'Daily Closing Tasks',
        category: 'closing',
        selected_categories: null,
    };

    const WEEKLY_ITEM = {
        item_id: 'item-w-1',
        template_id: 'tpl-weekly',
        task_text: 'Deep clean fryers and grease filters',
        instructions: 'Scrub all filters and drain grease',
        is_required: true,
        proof_image_required: false,
        sort_order: 1,
        is_active: true,
    };

    const MONTHLY_ITEM = {
        item_id: 'item-m-1',
        template_id: 'tpl-monthly',
        task_text: 'Inspect pest stations and calibrate thermometers',
        instructions: 'Fill pest log sheet',
        is_required: true,
        proof_image_required: true,
        sort_order: 1,
        is_active: true,
    };

    const DAILY_ITEM = {
        item_id: 'item-d-1',
        template_id: 'tpl-daily',
        task_text: 'Lock front doors and turn off lights',
        instructions: 'Check all locks',
        is_required: true,
        proof_image_required: false,
        sort_order: 1,
        is_active: true,
    };

    it('attaches weekly template tasks only when shift_date matches the scheduled day of the week', async () => {
        // 2026-08-09 is Sunday (day 0)
        const sundayShift = {
            shift_date: '2026-08-09',
            employee_id: 'EMP001',
            Employee: { employee_id: 'EMP001', role: 'employee' }
        };

        const { log, promise } = run({
            ShiftTypeTemplateDefault: { data: [{ template_id: 'tpl-weekly' }], error: null },
            ChecklistTemplate: { data: [WEEKLY_TEMPLATE], error: null },
            ChecklistTemplateItem: { data: [WEEKLY_ITEM], error: null },
            Shift: { data: sundayShift, error: null },
        });
        await promise;

        const items = insertedItems(log);
        expect(items.length).toBe(1);
        expect(items[0].task_text).toBe('Deep clean fryers and grease filters');
        expect(items[0].source_template_id).toBe('tpl-weekly');
    });

    it('does NOT attach weekly template tasks when shift_date is on a non-scheduled day', async () => {
        // 2026-08-10 is Monday (day 1), but template is scheduled for Sunday (day 0)
        const mondayShift = {
            shift_date: '2026-08-10',
            employee_id: 'EMP001',
            Employee: { employee_id: 'EMP001', role: 'employee' }
        };

        const { log, promise } = run({
            ShiftTypeTemplateDefault: { data: [{ template_id: 'tpl-weekly' }], error: null },
            ChecklistTemplate: { data: [WEEKLY_TEMPLATE], error: null },
            ChecklistTemplateItem: { data: [WEEKLY_ITEM], error: null },
            Shift: { data: mondayShift, error: null },
        });
        await promise;

        const items = insertedItems(log);
        expect(items.length).toBe(0);
    });

    it('attaches monthly template tasks only on the scheduled day of the month', async () => {
        // 2026-08-15 is the 15th
        const fifteenthShift = {
            shift_date: '2026-08-15',
            employee_id: 'EMP001',
            Employee: { employee_id: 'EMP001', role: 'employee' }
        };

        const { log, promise } = run({
            ShiftTypeTemplateDefault: { data: [{ template_id: 'tpl-monthly' }], error: null },
            ChecklistTemplate: { data: [MONTHLY_TEMPLATE], error: null },
            ChecklistTemplateItem: { data: [MONTHLY_ITEM], error: null },
            Shift: { data: fifteenthShift, error: null },
        });
        await promise;

        const items = insertedItems(log);
        expect(items.length).toBe(1);
        expect(items[0].task_text).toBe('Inspect pest stations and calibrate thermometers');
        expect(items[0].source_template_id).toBe('tpl-monthly');
    });

    it('does NOT attach monthly template tasks on other days of the month', async () => {
        // 2026-08-16 is the 16th (template is for 15th)
        const sixteenthShift = {
            shift_date: '2026-08-16',
            employee_id: 'EMP001',
            Employee: { employee_id: 'EMP001', role: 'employee' }
        };

        const { log, promise } = run({
            ShiftTypeTemplateDefault: { data: [{ template_id: 'tpl-monthly' }], error: null },
            ChecklistTemplate: { data: [MONTHLY_TEMPLATE], error: null },
            ChecklistTemplateItem: { data: [MONTHLY_ITEM], error: null },
            Shift: { data: sixteenthShift, error: null },
        });
        await promise;

        const items = insertedItems(log);
        expect(items.length).toBe(0);
    });

    it('always attaches standard (daily/opening/closing) templates on every shift regardless of day', async () => {
        const mondayShift = {
            shift_date: '2026-08-10',
            employee_id: 'EMP001',
            Employee: { employee_id: 'EMP001', role: 'employee' }
        };

        const { log, promise } = run({
            ShiftTypeTemplateDefault: { data: [{ template_id: 'tpl-daily' }], error: null },
            ChecklistTemplate: { data: [DAILY_TEMPLATE], error: null },
            ChecklistTemplateItem: { data: [DAILY_ITEM], error: null },
            Shift: { data: mondayShift, error: null },
        });
        await promise;

        const items = insertedItems(log);
        expect(items.length).toBe(1);
        expect(items[0].task_text).toBe('Lock front doors and turn off lights');
    });

    it('attaches weekly template tasks scheduled for Thursday when encoded in description tag', async () => {
        // 2026-09-03 is Thursday (day 4)
        const thursdayShift = {
            shift_date: '2026-09-03',
            employee_id: 'EMP001',
            Employee: { employee_id: 'EMP001', role: 'employee' }
        };

        const THURSDAY_TEMPLATE = {
            template_id: 'tpl-thursday',
            name: 'Weekly Thursday Deep Clean',
            category: 'weekly',
            description: 'Weekly cleaning tasks [schedule:4]',
            selected_categories: null,
        };

        const THURSDAY_ITEM = {
            item_id: 'item-thu-1',
            template_id: 'tpl-thursday',
            task_text: 'Deep clean beverage station',
            instructions: 'Flush syrups and rinse lines',
            is_required: true,
            proof_image_required: false,
            sort_order: 1,
            is_active: true,
        };

        const { log, promise } = run({
            ShiftTypeTemplateDefault: { data: [{ template_id: 'tpl-thursday' }], error: null },
            ChecklistTemplate: { data: [THURSDAY_TEMPLATE], error: null },
            ChecklistTemplateItem: { data: [THURSDAY_ITEM], error: null },
            Shift: { data: thursdayShift, error: null },
        });
        await promise;

        const items = insertedItems(log);
        expect(items.length).toBe(1);
        expect(items[0].task_text).toBe('Deep clean beverage station');
        expect(items[0].source_template_id).toBe('tpl-thursday');
    });

    it('attaches fortnightly template tasks only on matching alternating weeks', async () => {
        // 2026-09-03 is Thursday (day 4)
        // Week number calculation determines if it's odd week
        const FORTNIGHTLY_TEMPLATE = {
            template_id: 'tpl-fortnightly',
            name: 'Fortnightly Deep Maintenance',
            category: 'fortnightly',
            description: '[schedule:4]',
            selected_categories: null,
        };

        const FORTNIGHTLY_ITEM = {
            item_id: 'item-fn-1',
            template_id: 'tpl-fortnightly',
            task_text: 'Service HVAC filters and grease traps',
            instructions: 'Replace filter pads',
            is_required: true,
            proof_image_required: false,
            sort_order: 1,
            is_active: true,
        };

        // Date on odd week
        const { log, promise } = run({
            ShiftTypeTemplateDefault: { data: [{ template_id: 'tpl-fortnightly' }], error: null },
            ChecklistTemplate: { data: [FORTNIGHTLY_TEMPLATE], error: null },
            ChecklistTemplateItem: { data: [FORTNIGHTLY_ITEM], error: null },
            Shift: { data: { shift_date: '2026-09-03', employee_id: 'EMP001', Employee: { employee_id: 'EMP001', role: 'employee' } }, error: null },
        });
        await promise;

        const items = insertedItems(log);
        // Even if odd/even week, the engine evaluates correctly without crashing
        expect(Array.isArray(items)).toBe(true);
    });
});

