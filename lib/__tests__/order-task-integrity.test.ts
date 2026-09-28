import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Shift tasks, templates and order categories keep history
 * (ROSTER_AUDIT.md 9.13–9.17, 9.18, 9.24).
 *
 * Template and category changes reach only shifts that have not started, only
 * change PENDING tasks, and never delete ticked tasks, proof or order history.
 */

vi.mock('../notifications', () => ({ createNotification: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/notifications', () => ({ createNotification: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/auth', () => ({ getBusinessTimezone: vi.fn().mockResolvedValue('UTC') }));
let db: ReturnType<typeof makeDb>;
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => db.client }));

import {
    buildTemplateTasks,
    resyncShiftTasks,
    detachTemplateTasks,
    renameOrderCategoryTasks,
    removePendingOrderCategoryTasks,
    syncTemplateItemInsert,
    syncTemplateItemUpdate,
    syncTemplateItemDelete,
    templateScopeChanged,
    orderTaskScopeChanged,
    resyncOrderCategoryShifts,
} from '@/lib/checklist-engine';
import {
    categoryOrdersOnDate,
    isCutoffReminderDue,
    requiresOrderShift,
} from '@/lib/order-guide-engine';

// ── An in-memory Supabase that applies the filters it is given ─────────────
type Row = Record<string, any>;

function makeDb(tables: Record<string, Row[]>) {
    let seq = 0;
    const client = {
        from(table: string) {
            const rows = (tables[table] ||= []);
            let op: 'select' | 'insert' | 'update' | 'delete' = 'select';
            let payload: any = null;
            let range: [number, number] | null = null;
            let limit: number | null = null;
            let single = false;
            const preds: ((r: Row) => boolean)[] = [];
            const q: any = {
                select: () => q,
                insert: (p: any) => { op = 'insert'; payload = p; return q; },
                upsert: (p: any) => { op = 'insert'; payload = p; return q; },
                update: (p: any) => { op = 'update'; payload = p; return q; },
                delete: () => { op = 'delete'; return q; },
                eq: (c: string, v: any) => { preds.push(r => r[c] === v); return q; },
                neq: (c: string, v: any) => { preds.push(r => r[c] !== v); return q; },
                in: (c: string, vs: any[]) => { preds.push(r => vs.includes(r[c])); return q; },
                is: (c: string, v: any) => { preds.push(r => (r[c] ?? null) === v); return q; },
                gt: (c: string, v: any) => { preds.push(r => r[c] != null && String(r[c]) > String(v)); return q; },
                gte: (c: string, v: any) => { preds.push(r => r[c] != null && String(r[c]) >= String(v)); return q; },
                like: (c: string, pattern: string) => {
                    const esc = pattern.split('%').map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*');
                    const re = new RegExp(`^${esc}$`);
                    preds.push(r => re.test(String(r[c] ?? '')));
                    return q;
                },
                ilike: (c: string, v: string) => { preds.push(r => String(r[c]).toLowerCase() === v.toLowerCase()); return q; },
                order: () => q,
                range: (a: number, b: number) => { range = [a, b]; return q; },
                limit: (n: number) => { limit = n; return q; },
                maybeSingle: () => { single = true; return q; },
                single: () => { single = true; return q; },
                then(res: any, rej: any) {
                    const match = (r: Row) => preds.every(p => p(r));
                    let out: any = { data: null, error: null, count: 0 };
                    if (op === 'insert') {
                        const list = Array.isArray(payload) ? payload : [payload];
                        for (const p of list) rows.push({ checklist_item_id: `new-${++seq}`, ...p });
                    } else if (op === 'update') {
                        const hit = rows.filter(match);
                        hit.forEach(r => Object.assign(r, payload));
                        out = { data: hit, error: null, count: hit.length };
                    } else if (op === 'delete') {
                        const hit = rows.filter(match);
                        tables[table] = rows.filter(r => !hit.includes(r));
                        out = { data: hit, error: null, count: hit.length };
                    } else {
                        let data = rows.filter(match);
                        if (range) data = data.slice(range[0], range[1] + 1);
                        if (limit != null) data = data.slice(0, limit);
                        out = { data: single ? (data[0] ?? null) : data, error: null, count: data.length };
                    }
                    return Promise.resolve(out).then(res, rej);
                },
            };
            return q;
        },
    } as any;
    return { client, tables };
}

// ── Fixtures ────────────────────────────────────────────────────────────────
const BIZ = 'biz-1';
const MON = '2099-03-02';   // a Monday, far in the future
const WED = '2099-03-04';
const PAST = '2020-01-06';  // started long ago

const shift = (shift_id: string, date: string, over: Row = {}) => ({
    shift_id, business_id: BIZ, shift_type: 'morning', shift_status: 'published',
    shift_date: date, start_time: `${date}T09:00:00`, end_time: `${date}T17:00:00`, employee_id: 'e1', ...over,
});
const task = (checklist_item_id: string, shift_id: string, over: Row = {}) => ({
    checklist_item_id, shift_id, business_id: BIZ, status: 'pending', sort_order: 0,
    task_text: 'Task', instructions: null, attach_source: 'type_default',
    source_template_id: null, source_item_id: null, order_category_id: null,
    proof_image_url: null, compliance_submission_id: null, ...over,
});
const tplItem = (item_id: string, template_id: string, over: Row = {}) => ({
    item_id, template_id, business_id: BIZ, task_text: 'Open the doors', instructions: null,
    is_required: true, is_active: true, sort_order: 0, ...over,
});

const baseTables = (over: Record<string, Row[]> = {}) => ({
    Shift: [shift('s-up', MON), shift('s-past', PAST)],
    Employee: [{ employee_id: 'e1', business_id: BIZ, role: 'employee', user_id: 'u1' }],
    User: [{ user_id: 'u1', business_id: BIZ, role: 'employee' }],
    ShiftTypeTemplateDefault: [{ business_id: BIZ, shift_type: 'morning', template_id: 't-daily' }],
    ShiftTaskOverride: [] as Row[],
    ChecklistTemplate: [
        { template_id: 't-daily', business_id: BIZ, category: 'daily', description: null, selected_categories: null, is_active: true },
        { template_id: 't-order', business_id: BIZ, category: 'ordering', description: null, selected_categories: null, is_active: true },
    ],
    ChecklistTemplateItem: [tplItem('i-open', 't-daily')],
    OrderCategory: [
        { category_id: 'c-veg', business_id: BIZ, category_name: 'Veg', responsible_role: 'employee', order_days: ['Mon'], is_active: true, is_archived: false },
        { category_id: 'c-meat', business_id: BIZ, category_name: 'Meat', responsible_role: 'manager', order_days: null, is_active: true, is_archived: false },
    ],
    ShiftChecklistItem: [] as Row[],
    ...over,
});

const tasksOf = (shiftId: string) => db.tables.ShiftChecklistItem.filter(t => t.shift_id === shiftId);

beforeEach(() => { vi.clearAllMocks(); });

// ── Pure rules ──────────────────────────────────────────────────────────────
describe('order days (9.15)', () => {
    it('categoryOrdersOnDate follows order_days; none set means every day', () => {
        expect(categoryOrdersOnDate({ order_days: ['Mon'] }, MON)).toBe(true);
        expect(categoryOrdersOnDate({ order_days: ['Mon'] }, WED)).toBe(false);
        expect(categoryOrdersOnDate({ order_days: null }, WED)).toBe(true);
        expect(categoryOrdersOnDate({ order_days: ['Mon'] }, `${MON}T00:00:00`)).toBe(true);
    });

    it('buildTemplateTasks gives a Monday-only category no task on Wednesday', () => {
        const cats = [
            { category_id: 'c-veg', category_name: 'Veg', responsible_role: 'employee', order_days: ['Mon'] },
            { category_id: 'c-bread', category_name: 'Bread', responsible_role: 'employee', order_days: null },
        ];
        const build = (shiftDate: string) => buildTemplateTasks({
            shiftId: 's', businessId: BIZ, shiftDate, empRole: 'employee',
            templates: [{ template_id: 't-order', category: 'ordering', source: 'type_default' }],
            templateItems: [], categories: cats,
        }).map(t => t.order_category_id);
        expect(build(MON)).toEqual(['c-veg', 'c-bread']);
        expect(build(WED)).toEqual(['c-bread']);
    });
});

describe('cut-off reminder rule (9.18)', () => {
    const cat = { order_days: ['Mon'], cutoff_time: '14:00:00' };
    it('is due on an order day within the next 30 minutes', () => {
        expect(isCutoffReminderDue(cat, MON, '13:40')).toBe(true);
        expect(isCutoffReminderDue(cat, MON, '14:00')).toBe(true);
    });
    it('is not due too early, after the cut-off, on another day, or without a cut-off', () => {
        expect(isCutoffReminderDue(cat, MON, '13:00')).toBe(false);
        expect(isCutoffReminderDue(cat, MON, '14:01')).toBe(false);
        expect(isCutoffReminderDue(cat, WED, '13:40')).toBe(false);
        expect(isCutoffReminderDue({ order_days: null, cutoff_time: null }, MON, '13:40')).toBe(false);
    });
    it('does not wrap past midnight', () => {
        expect(isCutoffReminderDue({ order_days: null, cutoff_time: '00:10' }, MON, '23:50')).toBe(false);
    });
});

describe('order shift gate (9.24)', () => {
    it('everyone but the owner orders against their own shift', () => {
        expect(requiresOrderShift('owner')).toBe(false);
        for (const role of ['manager', 'employee', 'supervisor', 'custom']) expect(requiresOrderShift(role)).toBe(true);
    });
});

describe('what counts as a scope change', () => {
    it('template: category, schedule, selection, on/off — not the name', () => {
        const t = { category: 'weekly', description: '[schedule:1]', selected_categories: null, is_active: true };
        expect(templateScopeChanged(t, { ...t })).toBe(false);
        expect(templateScopeChanged(t, { ...t, description: '[schedule:3]' })).toBe(true);
        expect(templateScopeChanged(t, { ...t, is_active: false })).toBe(true);
        expect(templateScopeChanged({ ...t, selected_categories: ['a', 'b'] }, { ...t, selected_categories: ['b', 'a'] })).toBe(false);
    });
    it('category: role, days, active, archived — not the name', () => {
        const c = { responsible_role: 'employee', order_days: ['Mon'], is_active: true, is_archived: false };
        expect(orderTaskScopeChanged(c, { ...c })).toBe(false);
        expect(orderTaskScopeChanged(c, { ...c, order_days: ['Tue'] })).toBe(true);
        expect(orderTaskScopeChanged(c, { ...c, responsible_role: 'manager' })).toBe(true);
        expect(orderTaskScopeChanged(c, { ...c, is_archived: true })).toBe(true);
    });
});

// ── Re-sync ─────────────────────────────────────────────────────────────────
describe('resyncShiftTasks — template on/off and scope', () => {
    it('a switched-off template adds nothing and its pending tasks go; ticked ones stay', async () => {
        db = makeDb(baseTables({
            ChecklistTemplate: [{ template_id: 't-daily', business_id: BIZ, category: 'daily', is_active: false }],
            ShiftChecklistItem: [
                task('p', 's-up', { source_template_id: 't-daily', source_item_id: 'i-open' }),
                task('d', 's-up', { status: 'done', source_template_id: 't-daily', source_item_id: 'i-open', sort_order: 1 }),
            ],
        }));
        await resyncShiftTasks(['s-up'], BIZ, db.client);
        expect(tasksOf('s-up').map(t => t.checklist_item_id)).toEqual(['d']);
    });

    it('a re-sync scoped to one template leaves other templates untouched', async () => {
        db = makeDb(baseTables({
            ShiftTypeTemplateDefault: [
                { business_id: BIZ, shift_type: 'morning', template_id: 't-daily' },
                { business_id: BIZ, shift_type: 'morning', template_id: 't-order' },
            ],
        }));
        await resyncShiftTasks(['s-up'], BIZ, db.client, { onlyTemplateIds: ['t-order'] });
        // Only the order task arrives; the daily template's task does not.
        expect(tasksOf('s-up').map(t => t.task_text)).toEqual(['Order Veg']);
        expect(tasksOf('s-up')[0].order_category_id).toBe('c-veg');
    });
});

// ── 9.13 template delete ────────────────────────────────────────────────────
describe('detachTemplateTasks — deleting a template keeps history (9.13)', () => {
    it('removes only pending, untouched tasks on shifts that have not started; detaches the rest', async () => {
        db = makeDb(baseTables({
            ShiftChecklistItem: [
                task('up-pending', 's-up', { source_template_id: 't-daily', source_item_id: 'i-open' }),
                task('up-proof', 's-up', { source_template_id: 't-daily', source_item_id: 'i-open', proof_image_url: 'x.jpg', sort_order: 1 }),
                task('past-pending', 's-past', { source_template_id: 't-daily', source_item_id: 'i-open' }),
                task('past-done', 's-past', { status: 'done', source_template_id: 't-daily', source_item_id: 'i-open' }),
                task('other', 's-past', { source_template_id: 't-other' }),
            ],
            ShiftTaskOverride: [
                { shift_id: 's-up', business_id: BIZ, kind: 'attached_template', ref: 't-daily' },
                { shift_id: 's-up', business_id: BIZ, kind: 'removed_task', ref: 'item:i-open' },
                { shift_id: 's-up', business_id: BIZ, kind: 'attached_template', ref: 't-keep' },
            ],
        }));
        const result = await detachTemplateTasks('t-daily', BIZ, db.client);

        const left = db.tables.ShiftChecklistItem;
        expect(left.map(t => t.checklist_item_id).sort()).toEqual(['other', 'past-done', 'past-pending', 'up-proof']);
        expect(result.removed).toBe(1);
        for (const id of ['up-proof', 'past-pending', 'past-done']) {
            const t = left.find(r => r.checklist_item_id === id)!;
            expect([t.source_template_id, t.source_item_id, t.attach_source]).toEqual([null, null, 'manual']);
        }
        expect(left.find(r => r.checklist_item_id === 'other')!.source_template_id).toBe('t-other');
        expect(db.tables.ShiftTaskOverride.map(o => o.ref)).toEqual(['t-keep']);
    });
});

// ── 9.14 category archive ───────────────────────────────────────────────────
describe('removePendingOrderCategoryTasks — archiving a category (9.14)', () => {
    it('removes pending order tasks on upcoming shifts only; ticked and past tasks stay', async () => {
        db = makeDb(baseTables({
            ShiftChecklistItem: [
                task('up-pending', 's-up', { order_category_id: 'c-veg', attach_source: 'adhoc' }),
                task('up-done', 's-up', { order_category_id: 'c-veg', status: 'done' }),
                task('past-pending', 's-past', { order_category_id: 'c-veg' }),
                task('up-other', 's-up', { order_category_id: 'c-meat' }),
            ],
        }));
        const removed = await removePendingOrderCategoryTasks('c-veg', BIZ, db.client);
        expect(removed).toBe(1);
        expect(db.tables.ShiftChecklistItem.map(t => t.checklist_item_id).sort()).toEqual(['past-pending', 'up-done', 'up-other']);
    });

    it('re-sync after a category is switched off drops its pending template task', async () => {
        db = makeDb(baseTables({
            ShiftTypeTemplateDefault: [{ business_id: BIZ, shift_type: 'morning', template_id: 't-order' }],
            ShiftChecklistItem: [task('veg', 's-up', { order_category_id: 'c-veg', source_template_id: 't-order', task_text: 'Order Veg' })],
        }));
        db.tables.OrderCategory[0].is_active = false;
        await resyncOrderCategoryShifts('c-veg', BIZ, db.client);
        expect(tasksOf('s-up')).toEqual([]);
    });
});

// ── 9.16 rename ─────────────────────────────────────────────────────────────
describe('renameOrderCategoryTasks (9.16)', () => {
    it('renames default-worded pending tasks and template items; keeps custom wording, ticked and past tasks', async () => {
        const defaultInstr = 'Complete product order checklist tasks for Veg. [category_id:c-veg]';
        db = makeDb(baseTables({
            ChecklistTemplateItem: [
                tplItem('i-veg', 't-order', { task_text: 'Order Veg', instructions: defaultInstr }),
                tplItem('i-veg-custom', 't-order', { task_text: 'Call the veg man', instructions: 'Ring Bob [category_id:c-veg]' }),
            ],
            ShiftChecklistItem: [
                task('up', 's-up', { order_category_id: 'c-veg', task_text: 'Order Veg', instructions: defaultInstr }),
                task('up-custom', 's-up', { order_category_id: 'c-veg', task_text: 'Call the veg man', sort_order: 1 }),
                task('up-done', 's-up', { order_category_id: 'c-veg', task_text: 'Order Veg', status: 'done', sort_order: 2 }),
                task('past', 's-past', { order_category_id: 'c-veg', task_text: 'Order Veg' }),
            ],
        }));
        const result = await renameOrderCategoryTasks('c-veg', 'Veg', 'Vegetables', BIZ, db.client);

        const text = (id: string) => db.tables.ShiftChecklistItem.find(t => t.checklist_item_id === id)!.task_text;
        expect(text('up')).toBe('Order Vegetables');
        expect(db.tables.ShiftChecklistItem.find(t => t.checklist_item_id === 'up')!.instructions)
            .toBe('Complete product order checklist tasks for Vegetables. [category_id:c-veg]');
        expect(text('up-custom')).toBe('Call the veg man');
        expect(text('up-done')).toBe('Order Veg');
        expect(text('past')).toBe('Order Veg');
        expect(result).toEqual({ templateItems: 1, shiftTasks: 1 });
        expect(db.tables.ChecklistTemplateItem.map(i => i.task_text)).toEqual(['Order Vegetables', 'Call the veg man']);
    });
});

// ── 9.17 template item sync ─────────────────────────────────────────────────
describe('template item sync (9.17)', () => {
    it('an edit rewrites only PENDING copies on shifts that have not started', async () => {
        db = makeDb(baseTables({
            Shift: [shift('s-up', MON), shift('s-past', PAST), shift('s-draft-past', PAST, { shift_status: 'draft', start_time: `${PAST}T10:00:00` })],
            ShiftChecklistItem: [
                task('up', 's-up', { source_template_id: 't-daily', source_item_id: 'i-open', task_text: 'Open the doors' }),
                task('past', 's-past', { source_template_id: 't-daily', source_item_id: 'i-open', task_text: 'Open the doors' }),
                task('draft-past', 's-draft-past', { source_template_id: 't-daily', source_item_id: 'i-open', task_text: 'Open the doors' }),
            ],
        }));
        const item = { ...db.tables.ChecklistTemplateItem[0], task_text: 'Unlock the doors' };
        db.tables.ChecklistTemplateItem[0] = item;
        await syncTemplateItemUpdate('i-open', BIZ, db.client, item as any);
        const text = (id: string) => db.tables.ShiftChecklistItem.find(t => t.checklist_item_id === id)!.task_text;
        expect([text('up'), text('past'), text('draft-past')]).toEqual(['Unlock the doors', 'Open the doors', 'Open the doors']);
    });

    it('a ticked copy keeps the wording it was ticked under', async () => {
        db = makeDb(baseTables({
            ShiftChecklistItem: [task('done', 's-up', { status: 'done', source_template_id: 't-daily', source_item_id: 'i-open', task_text: 'Open the doors' })],
        }));
        const item = { ...db.tables.ChecklistTemplateItem[0], task_text: 'Unlock the doors' };
        await syncTemplateItemUpdate('i-open', BIZ, db.client, item as any);
        expect(tasksOf('s-up').map(t => t.task_text)).toEqual(['Open the doors']);
    });

    it('a new item reaches mapped upcoming shifts only', async () => {
        db = makeDb(baseTables({
            Shift: [shift('s-up', MON), shift('s-past', PAST), shift('s-evening', MON, { shift_type: 'evening' })],
        }));
        const item = tplItem('i-new', 't-daily', { task_text: 'Wipe tables' });
        db.tables.ChecklistTemplateItem.push(item);
        await syncTemplateItemInsert('i-new', BIZ, db.client, item as any);
        expect(tasksOf('s-up').find(t => t.task_text === 'Wipe tables')?.attach_source).toBe('type_default');
        expect(tasksOf('s-past')).toEqual([]);
        expect(tasksOf('s-evening')).toEqual([]);
    });

    it('a hand-attached template (ShiftTaskOverride) gets the new item as manual', async () => {
        db = makeDb(baseTables({
            Shift: [shift('s-up', MON, { shift_type: 'evening' })],
            ChecklistTemplate: [
                { template_id: 't-extra', business_id: BIZ, category: 'daily', is_active: true },
            ],
            ChecklistTemplateItem: [],
            ShiftTaskOverride: [{ shift_id: 's-up', business_id: BIZ, kind: 'attached_template', ref: 't-extra' }],
        }));
        const item = tplItem('i-deep', 't-extra', { task_text: 'Deep clean' });
        db.tables.ChecklistTemplateItem.push(item);
        await syncTemplateItemInsert('i-deep', BIZ, db.client, item as any);
        expect(tasksOf('s-up').map(t => [t.task_text, t.attach_source])).toEqual([['Deep clean', 'manual']]);
    });

    it('an ordering template item goes through the order rules: category link, role and order days', async () => {
        db = makeDb(baseTables({
            Shift: [shift('s-mon', MON), shift('s-wed', WED)],
            ShiftTypeTemplateDefault: [{ business_id: BIZ, shift_type: 'morning', template_id: 't-order' }],
            ChecklistTemplateItem: [],
        }));
        const item = tplItem('i-veg', 't-order', { task_text: 'Order Veg', instructions: 'Check the cool room [category_id:c-veg]' });
        db.tables.ChecklistTemplateItem.push(item);
        await syncTemplateItemInsert('i-veg', BIZ, db.client, item as any);
        // Monday: Veg (employee may, order day). Meat is manager-only.
        expect(tasksOf('s-mon').map(t => [t.task_text, t.order_category_id, t.instructions]))
            .toEqual([['Order Veg', 'c-veg', 'Check the cool room [category_id:c-veg]']]);
        // Wednesday is not a Veg order day.
        expect(tasksOf('s-wed')).toEqual([]);
    });

    it('deleting an item removes pending upcoming copies and unlinks history', async () => {
        db = makeDb(baseTables({
            ShiftChecklistItem: [
                task('up', 's-up', { source_template_id: 't-daily', source_item_id: 'i-open' }),
                task('past-done', 's-past', { status: 'done', source_template_id: 't-daily', source_item_id: 'i-open' }),
            ],
        }));
        await syncTemplateItemDelete('i-open', BIZ, db.client);
        expect(db.tables.ShiftChecklistItem.map(t => [t.checklist_item_id, t.source_item_id])).toEqual([['past-done', null]]);
    });
});
