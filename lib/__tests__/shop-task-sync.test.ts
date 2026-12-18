/* eslint-disable @typescript-eslint/no-explicit-any -- an in-memory stand-in for the Supabase client */
import { describe, it, expect, vi } from 'vitest';

/**
 * Timed checks and monthly deadline tasks on shifts (migration 069,
 * Task_Scheduling_Plan.md phase 1): done once per shop through a shared
 * ShopTask, with each shift carrying a linked copy.
 */

vi.mock('../notifications', () => ({ createNotification: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/auth', () => ({ getBusinessTimezone: vi.fn().mockResolvedValue('UTC') }));
let db: ReturnType<typeof memoryDb>;
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => db.client }));

import { resyncShiftTasks } from '@/lib/checklist-engine';

// ── An in-memory table store that keeps what is written ─────────────────────
function memoryDb(tables: Record<string, any[]>) {
    let seq = 0;
    const touched = new Set<string>();
    const client = {
        from(table: string) {
            touched.add(table);
            const rows = (tables[table] ||= []);
            let op: 'select' | 'insert' | 'upsert' | 'update' | 'delete' = 'select';
            let payload: any = null;
            let conflict: string[] = [];
            const filters: ((r: any) => boolean)[] = [];
            const q: any = {
                select: () => q,
                insert: (p: any) => { op = 'insert'; payload = p; return q; },
                upsert: (p: any, o?: { onConflict?: string }) => { op = 'upsert'; payload = p; conflict = (o?.onConflict || '').split(','); return q; },
                update: (p: any) => { op = 'update'; payload = p; return q; },
                delete: () => { op = 'delete'; return q; },
                eq: (c: string, v: any) => { filters.push(r => r[c] === v); return q; },
                in: (c: string, vs: any[]) => { filters.push(r => vs.includes(c === 'shift_date' ? String(r[c]).slice(0, 10) : r[c])); return q; },
                is: (c: string, v: any) => { filters.push(r => (r[c] ?? null) === v); return q; },
                order: () => q, limit: () => q, gt: () => q, ilike: () => q, range: () => q,
                maybeSingle: () => q.then((res: any) => ({ data: res.data?.[0] ?? null, error: null })),
                single: () => q.then((res: any) => ({ data: res.data?.[0] ?? null, error: null })),
                then(res: any, rej: any) {
                    const match = (r: any) => filters.every(f => f(r));
                    let out: any = { data: null, error: null };
                    if (op === 'select') out = { data: rows.filter(match).map(r => ({ ...r })), error: null };
                    if (op === 'insert' || op === 'upsert') {
                        for (const p of Array.isArray(payload) ? payload : [payload]) {
                            if (op === 'upsert' && rows.some(r => conflict.every(c => r[c] === p[c]))) continue;
                            const id = `${table}-${++seq}`;
                            rows.push({ ...(table === 'ShopTask' ? { shop_task_id: id, status: 'pending', reason: null, completed_by: null, completed_at: null } : { checklist_item_id: id }), ...p });
                        }
                    }
                    if (op === 'update') for (const r of rows.filter(match)) Object.assign(r, payload);
                    if (op === 'delete') tables[table] = rows.filter(r => !match(r));
                    return Promise.resolve(out).then(res, rej);
                },
            };
            return q;
        },
    } as any;
    return { client, tables, touched };
}

const BIZ = 'biz-1';
const FUTURE = '2027-03-10';
const shift = (id: string, start: string, end: string, date = FUTURE, type = 'day') =>
    ({ shift_id: id, business_id: BIZ, shift_type: type, shift_date: `${date}T00:00:00`, start_time: `${date}T${start}:00`, end_time: `${date}T${end}:00`, employee_id: null });

function setup(extra: { shifts: any[]; items?: any[]; templates?: any[]; shopTasks?: any[]; copies?: any[] }) {
    db = memoryDb({
        ShiftTypeTemplateDefault: [{ business_id: BIZ, shift_type: 'day', template_id: 'tpl-fridge' }, { business_id: BIZ, shift_type: 'day', template_id: 'tpl-month' }],
        ChecklistTemplate: extra.templates ?? [{ template_id: 'tpl-fridge', business_id: BIZ, category: 'daily', is_active: true }],
        ChecklistTemplateItem: extra.items ?? [
            { item_id: 'fridge', template_id: 'tpl-fridge', task_text: 'Fridge check', instructions: null, is_required: true, sort_order: 0, is_active: true,
              due_times: [{ type: 'shift_start' }, { type: 'clock', time: '12:00' }], remind_every_minutes: 15 },
        ],
        Shift: extra.shifts,
        ShiftChecklistItem: extra.copies ?? [],
        ShiftTaskOverride: [],
        ShopTask: extra.shopTasks ?? [],
        Employee: [], User: [],
    });
    return db;
}
const copiesOf = (id: string) => db.tables.ShiftChecklistItem.filter(r => r.shift_id === id);

describe('timed checks, once per shop', () => {
    it('opening shift gets the start-of-day check, the shift working at 12:00 gets the noon one', async () => {
        setup({ shifts: [shift('sam', '07:00', '11:30'), shift('alex', '11:00', '19:00')] });
        await resyncShiftTasks(['sam', 'alex'], BIZ, db.client);

        expect(copiesOf('sam').map(c => c.occurrence_key)).toEqual([`${FUTURE} start`]);
        expect(copiesOf('alex').map(c => c.occurrence_key)).toEqual([`${FUTURE} 12:00`]);
        expect(db.tables.ShopTask).toHaveLength(2);
        const noon = db.tables.ShopTask.find(t => t.occurrence_key === '12:00')!;
        expect(noon).toMatchObject({ kind: 'timed', period_key: FUTURE, due_local: `${FUTURE}T12:00:00`, opens_local: `${FUTURE}T11:30:00`, overdue_local: `${FUTURE}T12:15:00`, is_required: true, task_text: 'Fridge check' });
        expect(copiesOf('alex')[0].shop_task_id).toBe(noon.shop_task_id);
    });

    it('two people working at noon share ONE shared task', async () => {
        setup({ shifts: [shift('alex', '11:00', '19:00'), shift('kim', '09:00', '17:00')] });
        await resyncShiftTasks(['alex', 'kim'], BIZ, db.client);
        const noonTasks = db.tables.ShopTask.filter(t => t.occurrence_key === '12:00');
        expect(noonTasks).toHaveLength(1);
        const noonCopies = db.tables.ShiftChecklistItem.filter(c => c.occurrence_key === `${FUTURE} 12:00`);
        expect(noonCopies.map(c => c.shift_id).sort()).toEqual(['alex', 'kim']);
        expect(new Set(noonCopies.map(c => c.shop_task_id)).size).toBe(1);
        // Kim opens at 9 (earliest), so only Kim carries the start-of-day check.
        expect(copiesOf('kim').map(c => c.occurrence_key).sort()).toEqual([`${FUTURE} 12:00`, `${FUTURE} start`]);
    });

    it('a shift added after the check was done shows it done (mirrors the shared task)', async () => {
        setup({
            shifts: [shift('late', '11:45', '20:00')],
            shopTasks: [{ shop_task_id: 'st-noon', business_id: BIZ, source_item_id: 'fridge', source_template_id: 'tpl-fridge', task_text: 'Fridge check', kind: 'timed',
                period_key: FUTURE, occurrence_key: '12:00', opens_local: `${FUTURE}T11:30:00`, due_local: `${FUTURE}T12:00:00`, overdue_local: `${FUTURE}T12:15:00`,
                is_required: true, remind_every_minutes: 15, status: 'done', completed_by: 'alex-user', completed_at: '2027-03-10T01:04:00Z', reason: null }],
        });
        await resyncShiftTasks(['late'], BIZ, db.client);
        expect(copiesOf('late').find(c => c.occurrence_key === `${FUTURE} 12:00`)).toMatchObject({ shop_task_id: 'st-noon', status: 'done', completed_by: 'alex-user' });
        expect(db.tables.ShopTask).toHaveLength(2); // the noon one reused; a start-of-day one added
    });

    it('moving a shift away from 12:00 removes its pending noon copy', async () => {
        setup({ shifts: [shift('alex', '11:00', '19:00')] });
        await resyncShiftTasks(['alex'], BIZ, db.client);
        expect(copiesOf('alex').map(c => c.occurrence_key)).toEqual([`${FUTURE} start`, `${FUTURE} 12:00`]);

        Object.assign(db.tables.Shift[0], { start_time: `${FUTURE}T14:00:00`, end_time: `${FUTURE}T22:00:00` });
        await resyncShiftTasks(['alex'], BIZ, db.client);
        expect(copiesOf('alex').map(c => c.occurrence_key)).toEqual([`${FUTURE} start`]);
        // The start-of-day task followed the new opening time.
        expect(db.tables.ShopTask.find(t => t.occurrence_key === 'start')!.due_local).toBe(`${FUTURE}T14:00:00`);
    });

    it('re-running changes nothing (no duplicate copies or shared tasks)', async () => {
        setup({ shifts: [shift('alex', '11:00', '19:00')] });
        await resyncShiftTasks(['alex'], BIZ, db.client);
        const before = { copies: db.tables.ShiftChecklistItem.length, shop: db.tables.ShopTask.length };
        await resyncShiftTasks(['alex'], BIZ, db.client);
        expect({ copies: db.tables.ShiftChecklistItem.length, shop: db.tables.ShopTask.length }).toEqual(before);
    });
});

describe('monthly deadline tasks', () => {
    const MONTHLY = {
        templates: [{ template_id: 'tpl-month', business_id: BIZ, category: 'monthly', is_active: true, window_start_day: 1, window_due_day: 15, window_due_time: '17:00:00' }],
        items: [{ item_id: 'coffee', template_id: 'tpl-month', task_text: 'Deep-clean the coffee machine', instructions: null, is_required: false, sort_order: 0, is_active: true, due_times: null }],
    };

    it('every shift in the window shares one task for the month; outside the window, none', async () => {
        setup({ ...MONTHLY, shifts: [shift('a', '09:00', '17:00', '2027-03-02'), shift('b', '09:00', '17:00', '2027-03-15'), shift('c', '09:00', '17:00', '2027-03-20')] });
        await resyncShiftTasks(['a', 'b', 'c'], BIZ, db.client);
        expect(copiesOf('a').map(c => c.occurrence_key)).toEqual(['2027-03 month']);
        expect(copiesOf('b').map(c => c.occurrence_key)).toEqual(['2027-03 month']);
        expect(copiesOf('c')).toEqual([]);
        expect(db.tables.ShopTask).toHaveLength(1);
        expect(db.tables.ShopTask[0]).toMatchObject({ kind: 'monthly', period_key: '2027-03', due_local: '2027-03-15T17:00:00' });
    });

    it('an unfinished task carries over, overdue, onto later shifts — even next month', async () => {
        const overdue = { shop_task_id: 'st-feb', business_id: BIZ, source_item_id: 'coffee', source_template_id: 'tpl-month', task_text: 'Deep-clean the coffee machine', kind: 'monthly',
            period_key: '2027-02', occurrence_key: 'month', opens_local: '2027-02-01T00:00:00', due_local: '2027-02-15T17:00:00', overdue_local: '2027-02-15T17:00:00', status: 'pending', is_required: false, remind_every_minutes: 15 };
        setup({ ...MONTHLY, shopTasks: [overdue], shifts: [shift('c', '09:00', '17:00', '2027-03-20'), shift('a', '09:00', '17:00', '2027-03-02')] });
        await resyncShiftTasks(['c', 'a'], BIZ, db.client);
        expect(copiesOf('c').map(c => c.occurrence_key)).toEqual(['2027-02 month']);
        expect(copiesOf('a').map(c => c.occurrence_key).sort()).toEqual(['2027-02 month', '2027-03 month']);
        expect(copiesOf('c')[0].shop_task_id).toBe('st-feb');
    });

    it('once done, it stops carrying over', async () => {
        setup({ ...MONTHLY, shopTasks: [{ shop_task_id: 'st-feb', business_id: BIZ, source_item_id: 'coffee', source_template_id: 'tpl-month', kind: 'monthly', period_key: '2027-02', occurrence_key: 'month',
            opens_local: '2027-02-01T00:00:00', due_local: '2027-02-15T17:00:00', overdue_local: '2027-02-15T17:00:00', status: 'done' }], shifts: [shift('c', '09:00', '17:00', '2027-03-20')] });
        await resyncShiftTasks(['c'], BIZ, db.client);
        expect(copiesOf('c')).toEqual([]);
    });
});

describe('tasks without times are untouched', () => {
    it('a plain template never reads or writes shared tasks', async () => {
        setup({ shifts: [shift('a', '09:00', '17:00')], items: [{ item_id: 'mop', template_id: 'tpl-fridge', task_text: 'Mop floor', instructions: null, is_required: false, sort_order: 0, is_active: true, due_times: null }] });
        await resyncShiftTasks(['a'], BIZ, db.client);
        expect(copiesOf('a')).toHaveLength(1);
        expect(copiesOf('a')[0].occurrence_key).toBeUndefined();
        expect(copiesOf('a')[0].shop_task_id).toBeUndefined();
        expect(db.touched.has('ShopTask')).toBe(false);
    });
});
