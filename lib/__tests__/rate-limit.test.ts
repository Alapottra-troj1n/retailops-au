import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
    checkRateLimit,
    clientIdentifier,
    enforceRateLimit,
    isRateLimitEnabled,
    resetRateLimits,
    LOGIN_IP_RULE,
} from '../rate-limit';

/**
 * The public endpoints — login, register, self-join — had no throttling at all,
 * so login would answer password guesses as fast as Supabase could reject them.
 *
 * These cover the counter itself and, more importantly, the two ways a limiter
 * is usually wrong: reading a client-controlled address so the attacker can
 * reset their own bucket, and counting unrelated callers together.
 */

const headers = (values: Record<string, string>) => ({
    headers: { get: (name: string) => values[name.toLowerCase()] ?? null },
});

/**
 * `process.env.NODE_ENV` is typed read-only, so assigning it directly is a
 * compile error even though it is an ordinary string at runtime.
 */
const setNodeEnv = (value: string | undefined) => {
    (process.env as Record<string, string | undefined>).NODE_ENV = value;
};

beforeEach(() => resetRateLimits());

describe('checkRateLimit', () => {
    const NOW = 1_700_000_000_000;

    it('allows exactly the limit and refuses the next one', () => {
        for (let i = 0; i < 3; i++) {
            expect(checkRateLimit('login', 'ip-1', 3, 60_000, NOW).allowed, `attempt ${i + 1}`).toBe(true);
        }

        expect(checkRateLimit('login', 'ip-1', 3, 60_000, NOW).allowed).toBe(false);
    });

    it('counts each identity separately, so one noisy caller cannot lock out another', () => {
        for (let i = 0; i < 3; i++) checkRateLimit('login', 'ip-1', 3, 60_000, NOW);

        expect(checkRateLimit('login', 'ip-2', 3, 60_000, NOW).allowed).toBe(true);
    });

    it('counts each bucket separately, so signing in does not consume registrations', () => {
        for (let i = 0; i < 3; i++) checkRateLimit('login', 'ip-1', 3, 60_000, NOW);

        expect(checkRateLimit('register', 'ip-1', 3, 60_000, NOW).allowed).toBe(true);
    });

    it('starts a fresh window once the old one expires', () => {
        for (let i = 0; i < 3; i++) checkRateLimit('login', 'ip-1', 3, 60_000, NOW);
        expect(checkRateLimit('login', 'ip-1', 3, 60_000, NOW).allowed).toBe(false);

        expect(checkRateLimit('login', 'ip-1', 3, 60_000, NOW + 60_001).allowed).toBe(true);
    });

    it('reports how long to wait, rounded up to at least a second', () => {
        for (let i = 0; i < 3; i++) checkRateLimit('login', 'ip-1', 3, 60_000, NOW);

        const blocked = checkRateLimit('login', 'ip-1', 3, 60_000, NOW + 30_000);
        expect(blocked.retryAfterSeconds).toBe(30);

        // 1ms left still reads as "wait a second", never 0.
        const almostOver = checkRateLimit('login', 'ip-1', 3, 60_000, NOW + 59_999);
        expect(almostOver.retryAfterSeconds).toBe(1);
    });
});

describe('clientIdentifier — the address must not be attacker-controlled', () => {
    it('prefers x-real-ip, which only a proxy sets', () => {
        expect(clientIdentifier(headers({ 'x-real-ip': '203.0.113.7' }))).toBe('203.0.113.7');
    });

    it('takes the RIGHTMOST forwarded-for hop, not the leftmost', () => {
        // Each proxy APPENDS, so a value the client invented sits on the left.
        // Reading the left would let an attacker send a different fake address
        // with every request and never accumulate a count at all.
        const spoofed = headers({ 'x-forwarded-for': '1.1.1.1, 2.2.2.2, 198.51.100.9' });

        expect(clientIdentifier(spoofed)).toBe('198.51.100.9');
    });

    it('is stable across requests where only the spoofed prefix changes', () => {
        const a = clientIdentifier(headers({ 'x-forwarded-for': 'aaa, 198.51.100.9' }));
        const b = clientIdentifier(headers({ 'x-forwarded-for': 'bbb, 198.51.100.9' }));

        expect(a).toBe(b);
    });

    it('falls back to a single shared bucket when there is no proxy at all', () => {
        // Throttles the endpoint rather than one caller — the safe direction for
        // a login form, and the reason this is not the only control.
        expect(clientIdentifier(headers({}))).toBe('unknown');
        expect(clientIdentifier(headers({ 'x-real-ip': '   ' }))).toBe('unknown');
    });
});

describe('isRateLimitEnabled / enforceRateLimit', () => {
    const original = { node: process.env.NODE_ENV, flag: process.env.ENABLE_RATE_LIMIT };

    afterEach(() => {
        setNodeEnv(original.node);
        if (original.flag === undefined) delete process.env.ENABLE_RATE_LIMIT;
        else process.env.ENABLE_RATE_LIMIT = original.flag;
    });

    it('is off outside production, so a developer cannot lock themselves out', () => {
        setNodeEnv('development');
        delete process.env.ENABLE_RATE_LIMIT;

        expect(isRateLimitEnabled()).toBe(false);
    });

    it('is on in production by default', () => {
        setNodeEnv('production');
        delete process.env.ENABLE_RATE_LIMIT;

        expect(isRateLimitEnabled()).toBe(true);
    });

    it('can be forced either way by ENABLE_RATE_LIMIT', () => {
        setNodeEnv('development');
        process.env.ENABLE_RATE_LIMIT = 'true';
        expect(isRateLimitEnabled()).toBe(true);

        setNodeEnv('production');
        process.env.ENABLE_RATE_LIMIT = 'false';
        expect(isRateLimitEnabled()).toBe(false);
    });

    it('lets everything through while disabled', () => {
        process.env.ENABLE_RATE_LIMIT = 'false';
        const req = headers({ 'x-real-ip': '203.0.113.7' });

        for (let i = 0; i < LOGIN_IP_RULE.limit + 5; i++) {
            expect(enforceRateLimit(req, 'login-ip', LOGIN_IP_RULE)).toBeNull();
        }
    });

    it('returns a 429 carrying Retry-After once over the limit', async () => {
        process.env.ENABLE_RATE_LIMIT = 'true';
        const req = headers({ 'x-real-ip': '203.0.113.7' });

        for (let i = 0; i < LOGIN_IP_RULE.limit; i++) {
            expect(enforceRateLimit(req, 'login-ip', LOGIN_IP_RULE)).toBeNull();
        }

        const blocked = enforceRateLimit(req, 'login-ip', LOGIN_IP_RULE);

        expect(blocked).not.toBeNull();
        expect(blocked!.status).toBe(429);
        expect(Number(blocked!.headers.get('Retry-After'))).toBeGreaterThan(0);
        expect((await blocked!.json()).success).toBe(false);
    });

    it('counts the supplied identity instead of the address when one is given', async () => {
        // Login passes the email, so one account is protected even when the
        // attempts arrive from many different addresses.
        process.env.ENABLE_RATE_LIMIT = 'true';

        for (let i = 0; i < LOGIN_IP_RULE.limit; i++) {
            const req = headers({ 'x-real-ip': `203.0.113.${i}` });
            expect(enforceRateLimit(req, 'login-email', LOGIN_IP_RULE, 'victim@example.com')).toBeNull();
        }

        const fromYetAnotherAddress = headers({ 'x-real-ip': '198.51.100.1' });
        const blocked = enforceRateLimit(
            fromYetAnotherAddress, 'login-email', LOGIN_IP_RULE, 'victim@example.com'
        );

        expect(blocked).not.toBeNull();
        expect(blocked!.status).toBe(429);
    });
});
