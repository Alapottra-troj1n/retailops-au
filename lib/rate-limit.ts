import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';

/**
 * Rate limiting for the endpoints anyone on the internet can reach:
 * /api/auth/login, /api/auth/register and /api/employees/join.
 *
 * None of them had any. Login in particular would answer password guesses as
 * fast as Supabase could reject them, and /employees/join is a public account
 * creator gated only by a shared secret — exactly the thing worth guessing.
 *
 * WHERE THE COUNT LIVES
 *   Preferably in Postgres (`consume_rate_limit`, migration 019), so every app
 *   instance shares one counter and a restart does not reset it. An in-memory
 *   counter is kept as a fallback for when that function is absent (migration
 *   not yet applied) or the database is unreachable.
 *
 *   The fallback is per-process, so on a multi-instance deployment the
 *   effective limit multiplies by the instance count. That is a degraded mode,
 *   not the design — `rateLimitBackend()` reports which one answered.
 *
 *   Supabase Auth applies its own limits underneath; this sits in front of them
 *   rather than replacing them.
 */

export type RateLimitRule = {
    /** Requests permitted per window. */
    limit: number;
    /** Window length in milliseconds. */
    windowMs: number;
};

/**
 * Password guessing is worth slowing from both directions: one address working
 * through many accounts, and many addresses working on one account.
 */
export const LOGIN_IP_RULE: RateLimitRule = { limit: 10, windowMs: 5 * 60_000 };
export const LOGIN_EMAIL_RULE: RateLimitRule = { limit: 10, windowMs: 15 * 60_000 };

/** Account creation is rare and deliberate, so it can be held much tighter. */
export const REGISTER_RULE: RateLimitRule = { limit: 5, windowMs: 60 * 60_000 };
export const JOIN_RULE: RateLimitRule = { limit: 5, windowMs: 60 * 60_000 };

/**
 * Docket extraction calls a paid vision API, so this is a COST control as much
 * as an abuse one, and it is keyed on the business rather than the address:
 * one owner on a flaky connection retrying an upload must not be able to spend
 * without bound, and two owners behind one office IP must not share a budget.
 *
 * 60/hour is far above normal use — a store closes a handful of shifts a day —
 * while still bounding the damage from a stuck retry loop.
 */
export const DOCKET_EXTRACT_RULE: RateLimitRule = { limit: 60, windowMs: 60 * 60_000 };

export type RateLimitResult = {
    allowed: boolean;
    /** Requests left in the current window. 0 once the limit is reached. */
    remaining: number;
    /** Seconds until the window resets. 0 when the request was allowed. */
    retryAfterSeconds: number;
};

type Window = { count: number; resetAt: number };

const store = new Map<string, Window>();

/**
 * Above this many live keys the map is swept of expired windows. Without it a
 * long-running process accumulates one entry per distinct caller forever, which
 * is a slow memory leak an attacker can drive deliberately.
 */
const SWEEP_THRESHOLD = 10_000;

function sweep(now: number): void {
    for (const [key, window] of store) {
        if (window.resetAt <= now) store.delete(key);
    }

    // Still oversized after dropping everything expired: the traffic is live and
    // the only options are unbounded memory or forgetting someone. Forget the
    // windows closest to resetting, which are the ones with least left to say.
    if (store.size > SWEEP_THRESHOLD) {
        const byExpiry = [...store.entries()].sort((a, b) => a[1].resetAt - b[1].resetAt);
        for (const [key] of byExpiry.slice(0, store.size - SWEEP_THRESHOLD)) {
            store.delete(key);
        }
    }
}

/**
 * Count one request against `bucket`/`identity` and report whether it may
 * proceed.
 *
 * `bucket` namespaces the counter so the login and register limits do not share
 * one; `identity` is whatever the caller is being limited by — an address, an
 * email, or both joined together.
 *
 * Fixed window: simple, and its known weakness (up to 2x the limit across a
 * window boundary) does not matter at these sizes.
 */
export function checkRateLimit(
    bucket: string,
    identity: string,
    limit: number,
    windowMs: number,
    now = Date.now()
): RateLimitResult {
    if (store.size > SWEEP_THRESHOLD) sweep(now);

    const key = `${bucket}:${identity}`;
    const existing = store.get(key);

    if (!existing || existing.resetAt <= now) {
        store.set(key, { count: 1, resetAt: now + windowMs });
        return { allowed: true, remaining: limit - 1, retryAfterSeconds: 0 };
    }

    existing.count += 1;

    if (existing.count > limit) {
        return {
            allowed: false,
            remaining: 0,
            retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
        };
    }

    return { allowed: true, remaining: limit - existing.count, retryAfterSeconds: 0 };
}

/** Drop all counters. Exists for tests; nothing in the app should call it. */
export function resetRateLimits(): void {
    store.clear();
    sharedStoreUnavailable = false;
    lastBackend = 'memory';
}

type HeaderCarrier = { headers: { get(name: string): string | null } };

/**
 * Identify the caller for rate limiting purposes.
 *
 * `x-forwarded-for` is a list that each proxy APPENDS to, so a client that sets
 * the header itself ends up on the LEFT and the address the nearest proxy
 * actually saw ends up on the RIGHT. Reading the leftmost value — the obvious
 * thing to do — would let anyone reset their own counter by sending a random
 * value with each request. So: `x-real-ip` if the proxy set it, otherwise the
 * RIGHTMOST forwarded-for entry.
 *
 * This assumes exactly one trusted proxy in front of the app, which is the
 * normal deployment. With no proxy at all every caller collapses into a single
 * bucket named 'unknown' — which fails closed, and is why local development
 * generally wants generous limits rather than none.
 */
export function clientIdentifier(request: HeaderCarrier): string {
    const realIp = request.headers.get('x-real-ip');
    if (realIp && realIp.trim() !== '') return realIp.trim();

    const forwarded = request.headers.get('x-forwarded-for');
    if (forwarded) {
        const hops = forwarded.split(',').map(h => h.trim()).filter(Boolean);
        if (hops.length > 0) return hops[hops.length - 1];
    }

    return 'unknown';
}

/**
 * Off outside production unless ENABLE_RATE_LIMIT=true.
 *
 * Locally there is no proxy, so every caller collapses into the 'unknown'
 * bucket and a developer signing in repeatedly would lock themselves out of
 * their own dev server. The limiter itself is covered by tests rather than by
 * being left switched on.
 */
export function isRateLimitEnabled(): boolean {
    if (process.env.ENABLE_RATE_LIMIT === 'true') return true;
    if (process.env.ENABLE_RATE_LIMIT === 'false') return false;
    return process.env.NODE_ENV === 'production';
}

/**
 * Apply `rule` to this request and return a 429 response if it is over the
 * limit, or null to carry on.
 *
 * `bucket` namespaces the counter so the login and register limits do not share
 * one. `identity` overrides who is being counted — login passes the email so an
 * account is protected from a distributed attempt, not just an address.
 */
export function enforceRateLimit(
    request: HeaderCarrier,
    bucket: string,
    rule: RateLimitRule,
    identity?: string
): NextResponse | null {
    if (!isRateLimitEnabled()) return null;

    const who = identity ?? clientIdentifier(request);
    const result = checkRateLimit(bucket, who, rule.limit, rule.windowMs);

    if (result.allowed) return null;

    return NextResponse.json(
        {
            success: false,
            error: `Too many attempts. Please try again in ${result.retryAfterSeconds} seconds.`,
        },
        { status: 429, headers: { 'Retry-After': String(result.retryAfterSeconds) } }
    );
}


/**
 * Which store answered the most recent check. Exists so a deployment can tell
 * "shared counter" from "degraded to per-process" without reading logs.
 */
let lastBackend: 'database' | 'memory' = 'memory';

export function rateLimitBackend(): 'database' | 'memory' {
    return lastBackend;
}

/**
 * True once the shared counter has failed, so every later call in this process
 * goes straight to memory instead of paying a failing round trip per request.
 * Reset by `resetRateLimits`.
 */
let sharedStoreUnavailable = false;

/**
 * Count one request against the SHARED counter, falling back to memory.
 *
 * FAILS OPEN on a database error, deliberately. If Postgres is unreachable then
 * login is broken regardless, and refusing every sign-in because the limiter
 * cannot be consulted would turn a database blip into a total outage. The
 * in-memory counter still applies underneath, so the endpoint is not left
 * completely uncounted.
 */
export async function consumeRateLimit(
    bucket: string,
    identity: string,
    limit: number,
    windowMs: number
): Promise<RateLimitResult> {
    const key = `${bucket}:${identity}`;

    if (!sharedStoreUnavailable) {
        try {
            const admin = createAdminClient();
            const { data, error } = await admin.rpc('consume_rate_limit', {
                p_key: key,
                p_limit: limit,
                p_window_ms: windowMs,
            });

            if (error) throw new Error(error.message);

            // Postgres returns a one-row table; supabase-js hands it back as an array.
            const row = Array.isArray(data) ? data[0] : data;

            if (row && typeof row.allowed === 'boolean') {
                lastBackend = 'database';
                return {
                    allowed: row.allowed,
                    remaining: row.allowed ? Math.max(0, limit - 1) : 0,
                    retryAfterSeconds: row.retry_after_seconds ?? 0,
                };
            }

            throw new Error('consume_rate_limit returned an unrecognised shape');
        } catch (err) {
            sharedStoreUnavailable = true;
            console.error(
                '[rate-limit] Shared counter unavailable, falling back to per-process counting. ' +
                'Limits now multiply by the number of running instances. ' +
                `Has migration 019 been applied? ${err instanceof Error ? err.message : String(err)}`
            );
        }
    }

    lastBackend = 'memory';
    return checkRateLimit(bucket, identity, limit, windowMs);
}

/**
 * Apply `rule` to this request and return a 429 response if it is over the
 * limit, or null to carry on. The async counterpart of `enforceRateLimit`, and
 * the one the routes use — it consults the shared counter.
 */
export async function enforceRateLimitAsync(
    request: HeaderCarrier,
    bucket: string,
    rule: RateLimitRule,
    identity?: string
): Promise<NextResponse | null> {
    if (!isRateLimitEnabled()) return null;

    const who = identity ?? clientIdentifier(request);
    const result = await consumeRateLimit(bucket, who, rule.limit, rule.windowMs);

    if (result.allowed) return null;

    return NextResponse.json(
        {
            success: false,
            error: `Too many attempts. Please try again in ${result.retryAfterSeconds} seconds.`,
        },
        { status: 429, headers: { 'Retry-After': String(result.retryAfterSeconds) } }
    );
}
