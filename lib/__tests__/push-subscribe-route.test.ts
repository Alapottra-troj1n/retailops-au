import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

/**
 * POST /api/notifications/subscribe.
 *
 * The route used to DELETE by (user_id, endpoint) and then INSERT. That is
 * check-then-act, and the client posts to it from two places at once, so the
 * two requests interleaved and the second insert collided with the row the
 * first had just written:
 *
 *   duplicate key value violates unique constraint "push_subscriptions_user_endpoint_unique"
 *
 * It then retried without the `endpoint` column — a fallback for a column that
 * exists — which collided on the OTHER unique constraint and left NULL-endpoint
 * rows the delete could never match again:
 *
 *   duplicate key value violates unique constraint "push_subscriptions_user_id_subscription_key"
 */

type Op = { table: string; op: string; payload?: any; options?: any; filters: Array<[string, unknown]> };

let ops: Op[] = [];
let upsertError: { code?: string; message: string } | null = null;
let authUser: { user_id: string } | null;

function makeQuery(table: string) {
    const filters: Array<[string, unknown]> = [];
    let op = 'select';
    let payload: any;
    let options: any;
    const record = () => { ops.push({ table, op, payload, options, filters }); };

    const q: Record<string, unknown> = {
        select: () => q,
        insert: (p: any) => { op = 'insert'; payload = p; return q; },
        delete: () => { op = 'delete'; return q; },
        upsert: (p: any, o: any) => { op = 'upsert'; payload = p; options = o; return q; },
        eq: (c: string, v: unknown) => { filters.push([c, v]); return q; },
        then: (res: (v: any) => unknown, rej: (e: unknown) => unknown) => {
            record();
            const error = op === 'upsert' || op === 'insert' ? upsertError : null;
            return Promise.resolve({ data: null, error }).then(res, rej);
        },
    };
    return q;
}

vi.mock('@/lib/supabase/server', () => ({
    createClient: async () => ({ from: (t: string) => makeQuery(t) }),
}));

vi.mock('@/lib/auth', () => ({
    getAuthUser: async () => authUser,
    requireRole: async () => authUser,
}));

import { POST as SUBSCRIBE } from '@/app/api/notifications/subscribe/route';

const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/abc123';
const subscriptionPayload = (endpoint = ENDPOINT) => ({
    endpoint,
    expirationTime: null,
    keys: { p256dh: 'key', auth: 'auth' },
});

async function call(body: unknown) {
    const req = { json: async () => body } as unknown as NextRequest;
    const res = await SUBSCRIBE(req);
    return { status: res.status, body: (await res.json()) as any };
}

const upsertOp = () => ops.find(o => o.op === 'upsert');

beforeEach(() => {
    ops = [];
    upsertError = null;
    authUser = { user_id: 'auth-uid-1' };
});

describe('POST /api/notifications/subscribe', () => {
    it('saves the subscription in ONE atomic upsert, not delete-then-insert', async () => {
        // The delete/insert pair is what the concurrent requests raced on.
        const res = await call({ subscription: subscriptionPayload() });

        expect(res.status).toBe(200);
        expect(ops.filter(o => o.op === 'delete')).toHaveLength(0);
        expect(ops.filter(o => o.op === 'insert')).toHaveLength(0);
        expect(ops.filter(o => o.op === 'upsert')).toHaveLength(1);
    });

    it('targets the (user_id, endpoint) identity so a repeat call updates in place', async () => {
        await call({ subscription: subscriptionPayload() });

        expect(upsertOp()!.options).toEqual({ onConflict: 'user_id,endpoint' });
    });

    it('stores the endpoint from the payload, which the CHECK constraint requires', async () => {
        await call({ subscription: subscriptionPayload() });

        expect(upsertOp()!.payload).toMatchObject({
            user_id: 'auth-uid-1',
            endpoint: ENDPOINT,
        });
        expect(upsertOp()!.payload.subscription.endpoint).toBe(ENDPOINT);
    });

    it('is idempotent: the same subscription twice produces two identical upserts', async () => {
        // What the client actually does — mount sync and Enable, or a
        // re-invoked effect. Neither may fail.
        const first = await call({ subscription: subscriptionPayload() });
        const second = await call({ subscription: subscriptionPayload() });

        expect(first.status).toBe(200);
        expect(second.status).toBe(200);
        const upserts = ops.filter(o => o.op === 'upsert');
        expect(upserts).toHaveLength(2);
        expect(upserts[0].payload).toEqual(upserts[1].payload);
    });

    it('does NOT retry without the endpoint when the write fails', async () => {
        // That fallback is what wrote the NULL-endpoint rows and buried the real
        // error behind a second one on a different constraint.
        upsertError = { code: '23505', message: 'duplicate key value violates unique constraint' };

        const res = await call({ subscription: subscriptionPayload() });

        expect(res.status).toBe(400);
        expect(ops.filter(o => o.op === 'insert')).toHaveLength(0);
        expect(ops).toHaveLength(1);
    });

    it('rejects a payload with no endpoint before touching the database', async () => {
        const res = await call({ subscription: { keys: { p256dh: 'k', auth: 'a' } } });

        expect(res.status).toBe(400);
        expect(ops).toHaveLength(0);
    });

    it('rejects an unauthenticated caller', async () => {
        authUser = null;

        const res = await call({ subscription: subscriptionPayload() });

        expect(res.status).toBe(401);
        expect(ops).toHaveLength(0);
    });

    it('scopes the row to the authenticated user, not anything from the body', async () => {
        // RLS is `auth.uid() = user_id`, so a body-supplied user_id would be
        // refused by Postgres anyway — but it must never be read in the first place.
        await call({ subscription: subscriptionPayload(), user_id: 'someone-else' });

        expect(upsertOp()!.payload.user_id).toBe('auth-uid-1');
    });
});
