import { NextRequest } from 'next/server';
import { errorResponse } from '@/lib/api-helpers';

/**
 * Shared authorization guard for scheduled (cron) endpoints.
 *
 * FAILS CLOSED: if CRON_SECRET is not configured, every request is rejected.
 * The previous per-route guards used `if (process.env.CRON_SECRET && ...)`,
 * which silently disabled authentication whenever the variable was unset —
 * and it was unset, because .env.local defined `CORN_SECRET` (typo).
 *
 * Accepts the secret via either:
 *   - `Authorization: Bearer <secret>`   (Vercel Cron default)
 *   - `x-cron-secret: <secret>`
 *
 * @returns a 401 response when unauthorized, or `null` when the caller may proceed.
 */
export function assertCronRequest(request: NextRequest) {
    const expected = process.env.CRON_SECRET;

    if (!expected) {
        console.error(
            '[cron-auth] CRON_SECRET is not configured — rejecting request. ' +
            'Set CRON_SECRET in the environment to enable scheduled jobs.'
        );
        return errorResponse('Cron authentication is not configured.', 503);
    }

    const authHeader = request.headers.get('Authorization');
    const bearer = authHeader?.startsWith('Bearer ')
        ? authHeader.slice('Bearer '.length)
        : null;
    const provided = request.headers.get('x-cron-secret') || bearer;

    if (!provided || !timingSafeEquals(provided, expected)) {
        return errorResponse('Unauthorized', 401);
    }

    return null;
}

/**
 * Constant-time string comparison, so a caller cannot recover the secret
 * by measuring how long a mismatch takes to reject.
 */
function timingSafeEquals(a: string, b: string): boolean {
    if (a.length !== b.length) return false;
    let mismatch = 0;
    for (let i = 0; i < a.length; i++) {
        mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
    }
    return mismatch === 0;
}
