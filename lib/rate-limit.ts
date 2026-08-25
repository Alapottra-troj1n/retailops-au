import { NextResponse } from 'next/server';

/**
 * Rate limiting for the endpoints anyone on the internet can reach:
 * /api/auth/login, /api/auth/register and /api/employees/join.
 *
 * None of them had any. Login in particular would answer password guesses as
 * fast as Supabase could reject them, and /employees/join is a public account
 * creator gated only by a shared secret — exactly the thing worth guessing.
 *
 * ⚠️ SCOPE — this counter lives in the process memory of one instance.
 *   On a single long-lived server (the usual `next start` deployment) that is
 *   the whole picture. On a platform that runs several instances or recycles
 *   them per request, an attacker's requests spread across instances and each
 *   one counts only its own share, so the effective limit is multiplied by the
 *   instance count and resets on cold start.
 *
 *   It is therefore a real control against naive scripted guessing and NOT a
 *   defence against a distributed attempt. Closing that gap needs a shared
 *   store — Postgres or Redis — which is an infrastructure decision rather
 *   than a code one. Supabase Auth applies its own limits underneath, which
 *   this sits in front of rather than replaces.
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
