/* eslint-disable @typescript-eslint/no-explicit-any -- a minimal stand-in for the admin client */
import { describe, it, expect, vi, afterEach } from 'vitest';

/**
 * ChatGPT / WhatsApp ticking a shared check (Task_Scheduling_Plan.md phase 5):
 * the same rules as the app, checked before the owner is asked to confirm.
 */

let shop: any;
vi.mock('@/lib/shop-task-server', () => ({ LATE_REASON_MAX: 300, loadShopTask: vi.fn(async () => shop) }));
vi.mock('@/lib/notifications', () => ({ createNotification: vi.fn() }));

import { findAction } from '@/lib/whatsapp/actions';

const ITEM = { checklist_item_id: 'c1', shift_id: 's1', task_text: 'Fridge check', status: 'pending', item_type: 'task', is_required: true, shop_task_id: 'st',
    Shift: { employee_id: 'e1', start_time: '2027-03-10T11:00:00', end_time: '2027-03-10T19:00:00' } };
const admin = {
    from: (table: string) => {
        const q: any = { select: () => q, eq: () => q, in: () => q,
            maybeSingle: async () => ({ data: table === 'ShiftChecklistItem' ? ITEM : { first_name: 'Alex', last_name: 'Lee' } }) };
        return q;
    },
};
const ctx: any = { admin, actor: { business_id: 'b', user_id: 'u-owner', role: 'owner' }, timezone: 'UTC', today: '2027-03-10', modules: {} };
const ID = '00000000-0000-4000-8000-000000000001';
const at = (hhmm: string) => { vi.useFakeTimers(); vi.setSystemTime(new Date(`2027-03-10T${hhmm}:00Z`)); };
afterEach(() => vi.useRealTimers());

describe('set_task_status on a shared check', () => {
    const action = findAction('set_task_status')!;
    const base = { kind: 'timed', status: 'pending', opens_local: '2027-03-10T11:30:00', due_local: '2027-03-10T12:00:00', overdue_local: '2027-03-10T12:15:00' };

    it('refuses before the check opens', async () => {
        shop = { ...base }; at('11:00');
        expect(await action.propose(ctx, { checklist_item_id: ID, status: 'done' })).toMatchObject({ ok: false, error: expect.stringMatching(/opens at 11:30 am/) });
    });

    it('asks for a late reason when more than an hour late, then includes it', async () => {
        shop = { ...base }; at('15:00');
        expect(await action.propose(ctx, { checklist_item_id: ID, status: 'done' })).toMatchObject({ ok: false, error: expect.stringMatching(/late_reason/) });
        const p = await action.propose(ctx, { checklist_item_id: ID, status: 'done', late_reason: 'Lunch rush' });
        expect(p).toMatchObject({ ok: true, args: { late_reason: 'Lunch rush' } });
        expect(p.ok && p.summary).toMatch(/Late reason: "Lunch rush"\. This is a shared check/);
    });

    it('on time needs no late reason; already answered is refused', async () => {
        shop = { ...base }; at('12:05');
        expect(await action.propose(ctx, { checklist_item_id: ID, status: 'done' })).toMatchObject({ ok: true });
        shop = { ...base, status: 'done' };
        expect(await action.propose(ctx, { checklist_item_id: ID, status: 'done' })).toMatchObject({ ok: false, error: expect.stringMatching(/already done/) });
    });
});
