import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Shift tasks follow the shift (ROSTER_AUDIT.md §8).
 *
 * Tasks are a snapshot taken at creation. These pin down how re-sync brings
 * that snapshot back in line when the shift's type, date or person changes,
 * or the type's templates change — and, just as important, what it must
 * never touch: ticked tasks, hand-typed tasks, tasks with proof, templates a
 * manager attached by hand, and shifts that have already started.
 */

vi.mock('../notifications', () => ({ createNotification: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/auth', () => ({ getBusinessTimezone: vi.fn().mockResolvedValue('UTC') }));
// Role lookups go through the admin client (Employee rows are hidden from
// custom-role sessions by RLS). Each test decides what that client sees.
let adminClient: any;
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => adminClient }));

import { buildTemplateTasks, resyncShiftTasks, copyShiftTasks } from '@/lib/checklist-engine';

// ── A small Supabase stand-in ────────────────────────────────────────────────
type Rows = Record<string, any[]>;
type Log = { inserts: Record<string, any[]>; deletes: string[] };

function makeClient(rows: Rows, log: Log) {
    return {
        from(table: string) {
            let op: 'select' | 'insert' | 'delete' = 'select';
            const filters: { col: string; vals: any[] }[] = [];
            const q: any = {
                select: () => q,
                insert: (payload: any) => {
                    op = 'insert';
                    (log.inserts[table] ||= []).push(...(Array.isArray(payload) ? payload : [payload]));
                    return q;
                },
                delete: () => { op = 'delete'; return q; },
                upsert: (payload: any) => {
                    op = 'insert';
                    (log.inserts[table] ||= []).push(...(Array.isArray(payload) ? payload : [payload]));
                    return q;
                },
                is: () => q,
                update: () => q,
                eq: (col: string, v: any) => { filters.push({ col, vals: [v] }); return q; },
                in: (col: string, vs: any[]) => { filters.push({ col, vals: vs }); return q; },
                ilike: () => q, gt: () => q, order: () => q, range: () => q,
                then(res: any, rej: any) {
                    if (op === 'delete') {
                        const ids = filters.find(f => f.col === 'checklist_item_id')?.vals ?? [];
                        log.deletes.push(...ids);
                        return Promise.resolve({ data: null, error: null }).then(res, rej);
                    }
                    if (op === 'insert') return Promise.resolve({ data: null, error: null }).then(res, rej);
                    // Apply `in` filters on shift_id / user_id / template_id so
                    // per-shift reads return per-shift rows.
                    let data = rows[table] ?? [];
                    for (const f of filters) {
                        if (['shift_id', 'user_id', 'template_id', 'employee_id'].includes(f.col)) {
                            data = data.filter(r => r[f.col] === undefined || f.vals.includes(r[f.col]));
                        }
                    }
                    return Promise.resolve({ data, error: null }).then(res, rej);
                },
            };
            return q;
        },
    } as any;
}

const run = async (rows: Rows, shiftIds: string[], opts?: any, adminRows?: Rows) => {
    const log: Log = { inserts: {}, deletes: [] };
    const client = makeClient(rows, log);
    adminClient = adminRows ? makeClient(adminRows, { inserts: {}, deletes: [] }) : client;
    const result = await resyncShiftTasks(shiftIds, 'biz-1', client, opts);
    return { log, result, inserted: log.inserts.ShiftChecklistItem ?? [] };
};

// ── Fixtures ────────────────────────────────────────────────────────────────
const FUTURE = '2099-03-02'; // a Monday
const shift = (over: any = {}) => ({
    shift_id: 's1',
    shift_type: 'morning',
    shift_date: FUTURE,
    start_time: `${FUTURE}T09:00:00`,
    employee_id: 'e1',
    ...over,
});

const DAILY = { template_id: 't-daily', category: 'daily', description: null, selected_categories: null };
const WEEKLY_MON = { template_id: 't-weekly', category: 'weekly', description: '[schedule:1]', selected_categories: null };
const ORDERING = { template_id: 't-order', category: 'ordering', description: null, selected_categories: null };
const EXTRA = { template_id: 't-extra', category: 'daily', description: null, selected_categories: null };

const tplItem = (template_id: string, item_id: string, task_text: string) => ({
    template_id, item_id, task_text, instructions: null, is_required: true, sort_order: 0, is_active: true,
});
const ITEMS = [
    tplItem('t-daily', 'i-open', 'Open the doors'),
    tplItem('t-weekly', 'i-storage', 'Check storage supplies'),
    tplItem('t-extra', 'i-deep', 'Deep clean'),
];
const CATEGORIES = [
    { category_id: 'c-veg', category_name: 'Veg', responsible_role: 'employee' },
    { category_id: 'c-meat', category_name: 'Meat', responsible_role: 'manager' },
];

const existing = (over: any) => ({
    shift_id: 's1', status: 'pending', sort_order: 0, attach_source: 'type_default',
    source_template_id: null, source_item_id: null, order_category_id: null,
    proof_image_url: null, compliance_submission_id: null, ...over,
});

const baseRows = (over: Rows = {}): Rows => ({
    Shift: [shift()],
    Employee: [{ employee_id: 'e1', role: 'employee', user_id: 'u1' }],
    User: [{ user_id: 'u1', role: 'employee' }],
    ShiftTaskOverride: [],
    ShiftTypeTemplateDefault: [{ shift_type: 'morning', template_id: 't-daily' }],
    ChecklistTemplate: [DAILY, WEEKLY_MON, ORDERING, EXTRA],
    ChecklistTemplateItem: ITEMS,
    OrderCategory: CATEGORIES,
    ShiftChecklistItem: [],
    ...over,
});

beforeEach(() => vi.clearAllMocks());

// ── The rules ───────────────────────────────────────────────────────────────
describe('buildTemplateTasks — one set of rules for create, re-sync and copy', () => {
    const build = (over: any) => buildTemplateTasks({
        shiftId: 's1', businessId: 'biz-1', shiftDate: FUTURE, empRole: 'employee',
        templates: [], templateItems: ITEMS, categories: CATEGORIES, ...over,
    });

    it('applies a default weekly template only on its day', () => {
        const monday = build({ templates: [{ ...WEEKLY_MON, source: 'type_default' }] });
        const wednesday = build({ shiftDate: '2099-03-04', templates: [{ ...WEEKLY_MON, source: 'type_default' }] });
        expect(monday.map(t => t.task_text)).toEqual(['Check storage supplies']);
        expect(wednesday).toEqual([]);
    });

    it('keeps a hand-attached template whatever the day — the manager chose it for this shift', () => {
        const wednesday = build({ shiftDate: '2099-03-04', templates: [{ ...WEEKLY_MON, source: 'manual' }] });
        expect(wednesday.map(t => [t.task_text, t.attach_source])).toEqual([['Check storage supplies', 'manual']]);
    });

    it('gives manager-only order categories to managers, not employees', () => {
        const tpl = [{ ...ORDERING, source: 'type_default' as const }];
        expect(build({ templates: tpl }).map(t => t.task_text)).toEqual(['Order Veg']);
        expect(build({ templates: tpl, empRole: 'manager' }).map(t => t.task_text)).toEqual(['Order Veg', 'Order Meat']);
    });

    it('always stamps the order category link and a clean category tag', () => {
        const [veg] = build({ templates: [{ ...ORDERING, source: 'manual' }] });
        expect(veg.order_category_id).toBe('c-veg');
        expect(veg.instructions).toMatch(/\[category_id:c-veg\]$/);
    });
});

// ── Re-sync ─────────────────────────────────────────────────────────────────
describe('resyncShiftTasks — the shift changed', () => {
    it('adds the type\'s tasks to a shift that is missing them (template newly assigned)', async () => {
        const { inserted, result } = await run(baseRows(), ['s1']);
        expect(inserted.map(i => i.task_text)).toEqual(['Open the doors']);
        expect(inserted[0].attach_source).toBe('type_default');
        expect(result.perShift.s1).toEqual({ added: 1, removed: 0 });
    });

    it('does not add a task the shift already has', async () => {
        const { inserted, log } = await run(baseRows({
            ShiftChecklistItem: [existing({ checklist_item_id: 'x', source_template_id: 't-daily', source_item_id: 'i-open' })],
        }), ['s1']);
        expect(inserted).toEqual([]);
        expect(log.deletes).toEqual([]);
    });

    it('removes pending tasks of a template no longer assigned to the type, keeps ticked ones', async () => {
        const { log } = await run(baseRows({
            ShiftTypeTemplateDefault: [],
            ShiftChecklistItem: [
                existing({ checklist_item_id: 'pending', source_template_id: 't-daily', source_item_id: 'i-open' }),
                existing({ checklist_item_id: 'ticked', status: 'done', source_template_id: 't-daily', source_item_id: 'i-open' }),
            ],
        }), ['s1']);
        expect(log.deletes).toEqual(['pending']);
    });

    it('moving a Monday shift to Wednesday drops the Monday-only task', async () => {
        const { log } = await run(baseRows({
            Shift: [shift({ shift_date: '2099-03-04', start_time: '2099-03-04T09:00:00' })],
            ShiftTypeTemplateDefault: [{ shift_type: 'morning', template_id: 't-weekly' }],
            ShiftChecklistItem: [existing({ checklist_item_id: 'weekly', source_template_id: 't-weekly', source_item_id: 'i-storage' })],
        }), ['s1']);
        expect(log.deletes).toEqual(['weekly']);
    });

    it('handing a shift from a manager to an employee removes the manager-only order task', async () => {
        const { log, inserted } = await run(baseRows({
            ShiftTypeTemplateDefault: [{ shift_type: 'morning', template_id: 't-order' }],
            ShiftChecklistItem: [
                existing({ checklist_item_id: 'veg', source_template_id: 't-order', order_category_id: 'c-veg', task_text: 'Order Veg' }),
                existing({ checklist_item_id: 'meat', source_template_id: 't-order', order_category_id: 'c-meat', task_text: 'Order Meat' }),
            ],
        }), ['s1']);
        expect(log.deletes).toEqual(['meat']);
        expect(inserted).toEqual([]);
    });

    it('never touches hand-typed tasks, tasks with proof, or hand-attached templates', async () => {
        const { log } = await run(baseRows({
            ShiftTypeTemplateDefault: [],
            ShiftChecklistItem: [
                existing({ checklist_item_id: 'adhoc', attach_source: 'adhoc', task_text: 'Call the plumber' }),
                existing({ checklist_item_id: 'proof', source_template_id: 't-daily', source_item_id: 'i-open', proof_image_url: 'x.jpg' }),
                existing({ checklist_item_id: 'manual', attach_source: 'manual', source_template_id: 't-extra', source_item_id: 'i-deep' }),
            ],
        }), ['s1']);
        expect(log.deletes).toEqual([]);
    });

    it('reads legacy rows (no attach_source) as hand-typed when they have no template', async () => {
        const { log } = await run(baseRows({
            ShiftTypeTemplateDefault: [],
            ShiftChecklistItem: [existing({ checklist_item_id: 'legacy', attach_source: null, task_text: 'Old ad-hoc' })],
        }), ['s1']);
        expect(log.deletes).toEqual([]);
    });

    it('reads legacy rows (no attach_source) WITH a template as hand-attached, never as a type default', async () => {
        // Code deployed before attach_source keeps writing NULL, including for
        // templates a manager applied by hand. Migration 040 backfilled such
        // rows as 'manual'; reading them as 'type_default' would let re-sync
        // delete them once the type no longer maps to that template.
        const { log } = await run(baseRows({
            ShiftTypeTemplateDefault: [],
            ShiftChecklistItem: [existing({ checklist_item_id: 'legacy-tpl', attach_source: null, source_template_id: 't-extra', source_item_id: 'i-deep', task_text: 'Deep clean' })],
        }), ['s1']);
        expect(log.deletes).toEqual([]);
    });

    it('does not duplicate a legacy template task that is also the type default', async () => {
        const { log, inserted } = await run(baseRows({
            ShiftChecklistItem: [existing({ checklist_item_id: 'legacy-daily', attach_source: null, source_template_id: 't-daily', source_item_id: 'i-open', task_text: 'Open the doors' })],
        }), ['s1']);
        expect(log.deletes).toEqual([]);
        expect(inserted).toEqual([]);
    });

    it('leaves a shift that has already started alone', async () => {
        const { log, inserted, result } = await run(baseRows({
            Shift: [shift({ shift_date: '2000-01-03', start_time: '2000-01-03T09:00:00' })],
        }), ['s1']);
        expect(inserted).toEqual([]);
        expect(log.deletes).toEqual([]);
        expect(result.skippedStarted).toEqual(['s1']);
    });

    it('numbers added tasks after the ones already on the shift', async () => {
        const { inserted } = await run(baseRows({
            ShiftChecklistItem: [existing({ checklist_item_id: 'a', attach_source: 'adhoc', sort_order: 4 })],
        }), ['s1']);
        expect(inserted[0].sort_order).toBe(5);
    });
});

describe('resyncShiftTasks — decisions a manager made by hand', () => {
    it('does not put back a default task the manager deleted from this shift', async () => {
        const { inserted } = await run(baseRows({
            ShiftTaskOverride: [{ shift_id: 's1', kind: 'removed_task', ref: 'item:i-open' }],
        }), ['s1']);
        expect(inserted).toEqual([]);
    });

    it('keeps a hand-attached template even when no task row is left to show it', async () => {
        // e.g. an ordering template whose tasks were all removed while a
        // plain employee held the shift; back with a manager, they return.
        const { inserted } = await run(baseRows({
            ShiftTypeTemplateDefault: [],
            Employee: [{ employee_id: 'e1', role: 'manager', user_id: 'u1' }],
            User: [{ user_id: 'u1', role: 'manager' }],
            ShiftTaskOverride: [{ shift_id: 's1', kind: 'attached_template', ref: 't-order' }],
        }), ['s1']);
        expect(inserted.map(i => i.task_text)).toEqual(['Order Veg', 'Order Meat']);
        expect(inserted.every(i => i.attach_source === 'manual')).toBe(true);
    });

    it('a hand-attached template is not dropped on a day its schedule skips, even if it is also a default', async () => {
        const { log } = await run(baseRows({
            Shift: [shift({ shift_date: '2099-03-04', start_time: '2099-03-04T09:00:00' })], // Wednesday
            ShiftTypeTemplateDefault: [{ shift_type: 'morning', template_id: 't-weekly' }],
            ShiftChecklistItem: [existing({ checklist_item_id: 'weekly', attach_source: 'manual', source_template_id: 't-weekly', source_item_id: 'i-storage' })],
        }), ['s1']);
        expect(log.deletes).toEqual([]);
    });
});

describe('resyncShiftTasks — who is editing does not change the answer', () => {
    it('a custom-role editor cannot see Employee rows, but the manager keeps their order task', async () => {
        const managerShift = {
            ShiftTypeTemplateDefault: [{ shift_type: 'morning', template_id: 't-order' }],
            ShiftChecklistItem: [
                existing({ checklist_item_id: 'veg', source_template_id: 't-order', order_category_id: 'c-veg', task_text: 'Order Veg' }),
                existing({ checklist_item_id: 'meat', source_template_id: 't-order', order_category_id: 'c-meat', task_text: 'Order Meat' }),
            ],
        };
        // The editor's own session sees no Employee or User rows (RLS)...
        const sessionRows = baseRows({ ...managerShift, Employee: [], User: [] });
        // ...the lookup client sees the assignee is a manager.
        const adminRows = baseRows({
            Employee: [{ employee_id: 'e1', role: 'manager', user_id: 'u1' }],
            User: [{ user_id: 'u1', role: 'manager' }],
        });
        const { log } = await run(sessionRows, ['s1'], undefined, adminRows);
        expect(log.deletes).toEqual([]);
    });
});

// ── Copy ────────────────────────────────────────────────────────────────────
describe('copyShiftTasks — copies get tasks right for their own date and person', () => {
    it('re-derives template tasks, carries hand-attached templates, and clones hand-typed tasks as pending', async () => {
        const log: Log = { inserts: {}, deletes: [] };
        const rows = baseRows({
            Shift: [shift({ shift_id: 'copy', shift_date: '2099-03-05', start_time: '2099-03-05T09:00:00' })], // Thursday
            ShiftTypeTemplateDefault: [
                { shift_type: 'morning', template_id: 't-daily' },
                { shift_type: 'morning', template_id: 't-weekly' },
            ],
            ShiftChecklistItem: [
                // On the Monday source shift:
                existing({ shift_id: 'src', checklist_item_id: 'd', status: 'done', source_template_id: 't-daily', source_item_id: 'i-open', task_text: 'Open the doors' }),
                existing({ shift_id: 'src', checklist_item_id: 'w', source_template_id: 't-weekly', source_item_id: 'i-storage', task_text: 'Check storage supplies' }),
                existing({ shift_id: 'src', checklist_item_id: 'm', attach_source: 'manual', source_template_id: 't-extra', source_item_id: 'i-deep', task_text: 'Deep clean' }),
                existing({ shift_id: 'src', checklist_item_id: 'h', attach_source: 'adhoc', status: 'done', task_text: 'Call the plumber', sort_order: 2 }),
            ],
        });
        const client = makeClient(rows, log);
        adminClient = client;
        await copyShiftTasks([{ sourceShiftId: 'src', targetShiftId: 'copy' }], 'biz-1', client);

        const onCopy = (log.inserts.ShiftChecklistItem ?? []).filter(i => i.shift_id === 'copy');
        expect(onCopy.map(i => i.task_text)).toEqual(['Open the doors', 'Deep clean', 'Call the plumber']);
        // The Monday-only task did not follow the shift to Thursday.
        expect(onCopy.map(i => i.task_text)).not.toContain('Check storage supplies');
        expect(onCopy.every(i => i.status === 'pending' && !i.completed_by)).toBe(true);
        expect(onCopy.find(i => i.task_text === 'Deep clean')!.attach_source).toBe('manual');
        expect(onCopy.find(i => i.task_text === 'Call the plumber')!.attach_source).toBe('adhoc');
    });
});
