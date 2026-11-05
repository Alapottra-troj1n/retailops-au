import { describe, it, expect, vi, beforeEach } from 'vitest';

/*
 * Push delivery (lib/push-notifications.ts) and recipient handling in
 * createNotification (lib/notifications.ts) — the 2026-11-05 reliability fixes.
 */

const { sent, deletes, inserts, state } = vi.hoisted(() => ({
    sent: [] as Array<{ endpoint: string; options: Record<string, unknown> }>,
    deletes: [] as Array<Array<[string, unknown]>>,
    inserts: [] as unknown[],
    state: {
        failures: {} as Record<string, number[]>, // endpoint → status codes to throw, in order
        subs: [] as Array<{ subscription: { endpoint: string }; endpoint: string }>,
        users: [] as Array<{ user_id: string; business_id: string; role: string }>,
    },
}));

// Set before the modules load: imports are hoisted above plain statements.
vi.hoisted(() => {
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = 'BPublicKeyForTests';
    process.env.VAPID_PRIVATE_KEY = 'privateKeyForTests';
});

vi.mock('web-push', () => ({
    default: {
        setVapidDetails: () => {},
        sendNotification: async (sub: { endpoint: string }, _payload: string, options: Record<string, unknown>) => {
            sent.push({ endpoint: sub.endpoint, options });
            const queue = state.failures[sub.endpoint];
            const code = queue?.shift();
            if (code) throw Object.assign(new Error(`HTTP ${code}`), { statusCode: code });
        },
    },
}));

function query(table: string) {
    const filters: Array<[string, unknown]> = [];
    let op = 'select';
    const q: Record<string, unknown> = {
        select: () => q,
        delete: () => { op = 'delete'; return q; },
        insert: (rows: unknown) => { inserts.push(rows); return Promise.resolve({ error: null }); },
        eq: (c: string, v: unknown) => { filters.push([c, v]); return q; },
        in: (c: string, v: unknown) => { filters.push([`in:${c}`, v]); return q; },
        single: () => Promise.resolve({ data: null, error: null }),
        maybeSingle: () => Promise.resolve({ data: null, error: null }),
        then: (res: (v: unknown) => unknown) => {
            if (op === 'delete') { deletes.push(filters); return Promise.resolve({ error: null }).then(res); }
            if (table === 'push_subscriptions') return Promise.resolve({ data: state.subs, error: null }).then(res);
            if (table === 'User') {
                const ids = (filters.find(([c]) => c === 'in:user_id')?.[1] as string[]) ?? [];
                return Promise.resolve({ data: state.users.filter((u) => ids.includes(u.user_id)), error: null }).then(res);
            }
            return Promise.resolve({ data: [], error: null }).then(res);
        },
    };
    return q;
}

vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ from: (t: string) => query(t) }) }));
// No signed-in user (kiosk, cron): the cookie client must never be needed.
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => { throw new Error('no session in this test'); } }));
vi.mock('@/lib/audit', () => ({ logAudit: async () => {} }));
vi.mock('@/lib/email', () => ({ sendEmail: async () => {} }));

import { sendPushNotification } from '@/lib/push-notifications';
import { createNotification } from '@/lib/notifications';

beforeEach(() => {
    sent.length = 0;
    deletes.length = 0;
    inserts.length = 0;
    state.failures = {};
    state.subs = [{ subscription: { endpoint: 'https://push/a' }, endpoint: 'https://push/a' }];
    state.users = [];
});

describe('sendPushNotification', () => {
    it('sends at high urgency with a one-day TTL', async () => {
        await sendPushNotification('u1', 'T', 'B', '/x');
        expect(sent).toHaveLength(1);
        expect(sent[0].options).toMatchObject({ urgency: 'high', TTL: 86400 });
    });

    it('retries once when the push service is busy', async () => {
        state.failures['https://push/a'] = [503];
        await sendPushNotification('u1', 'T', 'B');
        expect(sent).toHaveLength(2);
    });

    it('removes a subscription the push service says is gone', async () => {
        state.failures['https://push/a'] = [410];
        await sendPushNotification('u1', 'T', 'B');
        expect(sent).toHaveLength(1);
        expect(deletes).toHaveLength(1);
        expect(deletes[0]).toContainEqual(['endpoint', 'https://push/a']);
    });

    it('keeps the subscription on 403 (our keys, not the device) and does not retry', async () => {
        state.failures['https://push/a'] = [403];
        await sendPushNotification('u1', 'T', 'B');
        expect(sent).toHaveLength(1);
        expect(deletes).toHaveLength(0);
    });
});

describe('createNotification', () => {
    it('works with no signed-in user and drops recipients from another business', async () => {
        state.users = [
            { user_id: 'mine', business_id: 'biz-1', role: 'owner' },
            { user_id: 'stranger', business_id: 'biz-2', role: 'owner' },
        ];
        const result = await createNotification({
            business_id: 'biz-1',
            user_ids: ['mine', 'stranger'],
            type: 'CHECKLIST_REMINDER',
            title: 'Clock-out blocked',
            message: 'Finish your tasks',
        });
        expect(result).toEqual({ success: true });
        const rows = inserts[0] as Array<{ user_id: string }>;
        expect(rows.map((r) => r.user_id)).toEqual(['mine']);
        expect(sent).toHaveLength(1); // only "mine" was pushed
    });
});
