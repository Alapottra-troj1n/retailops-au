import { describe, it, expect, beforeEach, vi } from 'vitest';

/**
 * The rate limiter counted in one process's memory, so on a multi-instance
 * deployment an attacker's requests spread across instances and each one
 * counted only its own share — the effective limit multiplied by the instance
 * count and reset on every cold start.
 *
 * Migration 019 moves the counter into Postgres, shared by every instance. The
 * in-memory counter stays as a fallback, and the important property of that
 * fallback is that it FAILS OPEN: if Postgres is unreachable then login is
 * broken anyway, and refusing every sign-in because the limiter cannot be
 * consulted turns a database blip into a total outage.
 */

let rpcCalls: Array<{ name: string; params: Record<string, unknown> }> = [];
let rpcResult: { data: unknown; error: { message: string } | null } = {
    data: [{ allowed: true, retry_after_seconds: 0 }],
    error: null,
};

vi.mock('@/lib/supabase/admin', () => ({
    createAdminClient: () => ({
        rpc: async (name: string, params: Record<string, unknown>) => {
            rpcCalls.push({ name, params });
            return rpcResult;
        },
    }),
}));

import {
    consumeRateLimit,
    enforceRateLimitAsync,
    rateLimitBackend,
    resetRateLimits,
    LOGIN_IP_RULE,
} from '../rate-limit';

const headers = (values: Record<string, string>) => ({
    headers: { get: (name: string) => values[name.toLowerCase()] ?? null },
});

beforeEach(() => {
    rpcCalls = [];
    rpcResult = { data: [{ allowed: true, retry_after_seconds: 0 }], error: null };
    resetRateLimits();
    delete process.env.ENABLE_RATE_LIMIT;
    vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('consumeRateLimit — shared counter', () => {
    it('asks Postgres, passing the bucket and identity as one key', async () => {
        const result = await consumeRateLimit('login-ip', '203.0.113.7', 10, 300_000);

        expect(result.allowed).toBe(true);
        expect(rateLimitBackend()).toBe('database');
        expect(rpcCalls).toEqual([{
            name: 'consume_rate_limit',
            params: { p_key: 'login-ip:203.0.113.7', p_limit: 10, p_window_ms: 300_000 },
        }]);
    });

    it('refuses when the shared counter says the window is spent', async () => {
        rpcResult = { data: [{ allowed: false, retry_after_seconds: 42 }], error: null };

        const result = await consumeRateLimit('login-ip', '203.0.113.7', 10, 300_000);

        expect(result.allowed).toBe(false);
        expect(result.retryAfterSeconds).toBe(42);
    });

    it('accepts a single row as well as a one-row array', async () => {
        // supabase-js hands back a table-returning function either way depending
        // on the client version; neither shape should be read as a refusal.
        rpcResult = { data: { allowed: false, retry_after_seconds: 7 } as any, error: null };

        const result = await consumeRateLimit('login-ip', '203.0.113.7', 10, 300_000);

        expect(result.allowed).toBe(false);
        expect(result.retryAfterSeconds).toBe(7);
    });
});

describe('consumeRateLimit — falling back to memory', () => {
    it('FAILS OPEN when the function is missing, still counting in memory', async () => {
        // Migration 019 not applied.
        rpcResult = { data: null, error: { message: 'function consume_rate_limit does not exist' } };

        const first = await consumeRateLimit('login-ip', '203.0.113.7', 2, 300_000);

        expect(first.allowed).toBe(true);
        expect(rateLimitBackend()).toBe('memory');
    });

    it('still enforces the limit through the fallback counter', async () => {
        rpcResult = { data: null, error: { message: 'connection refused' } };

        expect((await consumeRateLimit('login-ip', 'ip-1', 2, 300_000)).allowed).toBe(true);
        expect((await consumeRateLimit('login-ip', 'ip-1', 2, 300_000)).allowed).toBe(true);

        // The endpoint is not left completely uncounted just because the shared
        // store is gone.
        expect((await consumeRateLimit('login-ip', 'ip-1', 2, 300_000)).allowed).toBe(false);
    });

    it('stops calling the shared store once it has failed', async () => {
        rpcResult = { data: null, error: { message: 'connection refused' } };

        await consumeRateLimit('login-ip', 'ip-1', 5, 300_000);
        await consumeRateLimit('login-ip', 'ip-1', 5, 300_000);
        await consumeRateLimit('login-ip', 'ip-1', 5, 300_000);

        // One failing round trip, not one per request.
        expect(rpcCalls).toHaveLength(1);
    });

    it('treats an unrecognised response shape as a failure rather than an allow', async () => {
        rpcResult = { data: 'surprise' as any, error: null };

        await consumeRateLimit('login-ip', 'ip-1', 5, 300_000);

        expect(rateLimitBackend()).toBe('memory');
    });
});

describe('enforceRateLimitAsync', () => {
    it('does nothing while limiting is disabled, and does not touch the database', async () => {
        process.env.ENABLE_RATE_LIMIT = 'false';

        const blocked = await enforceRateLimitAsync(headers({ 'x-real-ip': '203.0.113.7' }), 'login-ip', LOGIN_IP_RULE);

        expect(blocked).toBeNull();
        expect(rpcCalls).toHaveLength(0);
    });

    it('returns a 429 carrying Retry-After when the shared counter refuses', async () => {
        process.env.ENABLE_RATE_LIMIT = 'true';
        rpcResult = { data: [{ allowed: false, retry_after_seconds: 90 }], error: null };

        const blocked = await enforceRateLimitAsync(headers({ 'x-real-ip': '203.0.113.7' }), 'login-ip', LOGIN_IP_RULE);

        expect(blocked!.status).toBe(429);
        expect(blocked!.headers.get('Retry-After')).toBe('90');
    });

    it('counts a supplied identity, so one account is protected across many addresses', async () => {
        process.env.ENABLE_RATE_LIMIT = 'true';

        await enforceRateLimitAsync(
            headers({ 'x-real-ip': '203.0.113.7' }), 'login-email', LOGIN_IP_RULE, 'victim@example.com'
        );

        expect(rpcCalls[0].params.p_key).toBe('login-email:victim@example.com');
    });
});
