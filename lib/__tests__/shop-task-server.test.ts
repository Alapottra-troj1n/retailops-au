/* eslint-disable @typescript-eslint/no-explicit-any -- an in-memory stand-in for the Supabase client */
import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Answering a shared check (migration 069): the agreed rules, then the shared
 * task and every shift's copy at once; and the clock-out rule for them.
 */

vi.mock('@/lib/notifications', () => ({ createNotification: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/auth', () => ({ getBusinessTimezone: vi.fn().mockResolvedValue('UTC') }));
let tables: Record<string, any[]>;
const client = {
    from(table: string) {
        const rows = (tables[table] ||= []);
        let op: 'select' | 'update' = 'select';
        let payload: any = null;
        const filters: ((r: any) => boolean)[] = [];
        const q: any = {
            select: () => q,
            update: (p: any) => { op = 'update'; payload = p; return q; },
            eq: (c: string, v: any) => { filters.push(r => r[c] === v); return q; },
            neq: (c: string, v: any) => { filters.push(r => r[c] !== v); return q; },
            in: (c: string, vs: any[]) => { filters.push(r => vs.includes(r[c])); return q; },
            maybeSingle: () => q.then((res: any) => ({ data: res.data?.[0] ?? null, error: null })),
            then(res: any, rej: any) {
                const hit = rows.filter(r => filters.every(f => f(r)));
                if (op === 'update') hit.forEach(r => Object.assign(r, payload));
                return Promise.resolve({ data: hit.map(r => ({ ...r })), error: null }).then(res, rej);
            },
        };
        return q;
    },
    // The SQL function, as written in migration 069.
    async rpc(name: string, a: any) {
        expect(name).toBe('set_shop_task_status');
        const t = tables.ShopTask.find(r => r.shop_task_id === a.p_shop_task_id && (a.p_expected_status === null || r.status === a.p_expected_status));
        if (!t) return { data: [], error: null };
        const pending = a.p_status === 'pending';
        Object.assign(t, {
            status: a.p_status,
            reason: a.p_status === 'not_done' ? a.p_reason : null,
            late_reason: pending ? null : a.p_late_reason,
            completed_by: pending ? null : a.p_user_id,
            completed_at: pending ? null : a.p_completed_at,
        });
        for (const c of tables.ShiftChecklistItem.filter(c => c.shop_task_id === t.shop_task_id)) {
            Object.assign(c, { status: t.status, reason: t.reason, completed_by: t.completed_by, completed_at: t.completed_at });
        }
        return { data: [{ ...t }], error: null };
    },
} as any;
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => client }));

import { applySharedTaskStatus } from '@/lib/shop-task-server';
import { validateClockOutChecklist } from '@/lib/checklist-engine';

const NOON = { shop_task_id: 'st', business_id: 'b', kind: 'timed', occurrence_key: '12:00', task_text: 'Fridge check', is_required: true,
    opens_local: '2027-03-10T11:30:00', due_local: '2027-03-10T12:00:00', overdue_local: '2027-03-10T12:15:00',
    status: 'pending', reason: null, late_reason: null, completed_by: null, completed_at: null, proof_image_url: null };

beforeEach(() => {
    tables = {
        ShopTask: [{ ...NOON }],
        ShiftChecklistItem: [
            { checklist_item_id: 'c-alex', shift_id: 'alex', business_id: 'b', shop_task_id: 'st', task_text: 'Fridge check', is_required: true, status: 'pending', item_type: 'task' },
            { checklist_item_id: 'c-kim', shift_id: 'kim', business_id: 'b', shop_task_id: 'st', task_text: 'Fridge check', is_required: true, status: 'pending', item_type: 'task' },
        ],
        User: [{ user_id: 'u-alex', first_name: 'Alex', last_name: 'Lee' }],
    };
});
const tick = (over: Partial<Parameters<typeof applySharedTaskStatus>[0]>) => applySharedTaskStatus({
    businessId: 'b', userId: 'u-alex', shopTaskId: 'st', status: 'done', nowLocal: '2027-03-10T12:05:00', timeOf: () => '12:04 pm', ...over,
});

describe('answering a shared check', () => {
    it('ticking one copy ticks the shared task and every copy', async () => {
        const r = await tick({});
        expect(r.ok).toBe(true);
        expect(tables.ShopTask[0]).toMatchObject({ status: 'done', completed_by: 'u-alex' });
        expect(tables.ShiftChecklistItem.map(c => c.status)).toEqual(['done', 'done']);
    });

    it('cannot be answered before it opens (30 min early)', async () => {
        const r = await tick({ nowLocal: '2027-03-10T11:29:00' });
        expect(r).toMatchObject({ ok: false, status: 400 });
        expect(!r.ok && r.error).toMatch(/opens at 11:30 am/);
        expect(tables.ShopTask[0].status).toBe('pending');
        expect((await tick({ nowLocal: '2027-03-10T11:30:00' })).ok).toBe(true);
    });

    it('more than an hour late needs a reason, which is saved', async () => {
        const without = await tick({ nowLocal: '2027-03-10T15:00:00' });
        expect(without).toMatchObject({ ok: false, status: 400, extra: { needs_late_reason: true } });
        expect(!without.ok && without.error).toMatch(/3 h late/);
        const withReason = await tick({ nowLocal: '2027-03-10T15:00:00', lateReason: 'Lunch rush, checked at 3 pm: 3°C' });
        expect(withReason.ok).toBe(true);
        expect(tables.ShopTask[0].late_reason).toBe('Lunch rush, checked at 3 pm: 3°C');
        expect((await tick({ status: 'pending' })).ok).toBe(true); // un-tick clears it
        expect(tables.ShopTask[0].late_reason).toBeNull();
    });

    it('59 minutes late needs no reason', async () => {
        expect((await tick({ nowLocal: '2027-03-10T12:59:00' })).ok).toBe(true);
    });

    it('the second person is told who did it first', async () => {
        await tick({});
        const second = await tick({ userId: 'u-kim' });
        expect(second).toMatchObject({ ok: false, status: 409 });
        expect(!second.ok && second.error).toBe('Already done by Alex Lee at 12:04 pm.');
        expect(tables.ShopTask[0].completed_by).toBe('u-alex');
    });

    it('anyone on shift can add another photo to a done check', async () => {
        await tick({ proofImageUrl: 'https://x/1.jpg' });
        const second = await tick({ userId: 'u-kim', proofImageUrl: 'https://x/1.jpg,https://x/2.jpg' });
        expect(second.ok).toBe(true);
        expect(tables.ShiftChecklistItem.map(c => c.proof_image_url)).toEqual(['https://x/1.jpg,https://x/2.jpg', 'https://x/1.jpg,https://x/2.jpg']);
        expect(tables.ShopTask[0].completed_by).toBe('u-alex');
    });

    it('a photo goes to everyone; another answer clears it', async () => {
        await tick({ proofImageUrl: 'https://x/fridge.jpg' });
        expect(tables.ShiftChecklistItem.map(c => c.proof_image_url)).toEqual(['https://x/fridge.jpg', 'https://x/fridge.jpg']);
        await tick({ status: 'not_done', reason: 'Fridge broken', userId: 'u-alex' });
        expect(tables.ShopTask[0]).toMatchObject({ status: 'not_done', reason: 'Fridge broken', proof_image_url: null });
    });
});

describe('clock-out with a shared check', () => {
    const at = (local: string) => { vi.useFakeTimers(); vi.setSystemTime(new Date(`${local}Z`)); };

    it('not yet due never blocks; overdue blocks, naming the check; answered unblocks', async () => {
        at('2027-03-10T11:45:00');
        expect((await validateClockOutChecklist('alex', client)).blocked).toBe(false);
        at('2027-03-10T15:00:00');
        const blocked = await validateClockOutChecklist('alex', client);
        expect(blocked).toMatchObject({ blocked: true, pendingTasks: ['Fridge check (12:00 pm, overdue)'] });
        tables.ShopTask[0].status = 'done';
        expect((await validateClockOutChecklist('alex', client)).blocked).toBe(false);
        vi.useRealTimers();
    });

    it('a monthly task never blocks, even overdue', async () => {
        Object.assign(tables.ShopTask[0], { kind: 'monthly', occurrence_key: 'month', overdue_local: '2027-03-01T17:00:00' });
        at('2027-03-10T15:00:00');
        expect((await validateClockOutChecklist('alex', client)).blocked).toBe(false);
        vi.useRealTimers();
    });
});
