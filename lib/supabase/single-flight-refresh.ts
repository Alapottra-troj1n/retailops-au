/**
 * Collapses concurrent refresh-token exchanges into one.
 *
 * THE PROBLEM
 *   Supabase rotates the refresh token on every exchange and runs reuse
 *   detection: present a token that has already been exchanged and it does not
 *   merely fail, it revokes the whole token family. The user is signed out
 *   mid-session and the next call returns 401.
 *
 *   lib/supabase/middleware.ts already removed one source of duplicate
 *   exchanges — the middleware refreshing on /api/* requests on top of the
 *   route's own client. lib/supabase/server.ts removed another, memoising the
 *   client so one REQUEST refreshes once.
 *
 *   Neither covers concurrent requests. A page that fires several API calls at
 *   once builds several clients, in several request scopes, each holding the
 *   same expired session, and each exchanges the same refresh token. The auth
 *   logs for 30 Aug show exactly that: /token ×3 in one second at 08:12:14,
 *   ×4 at 08:51:47, then `Invalid Refresh Token: Refresh Token Not Found`
 *   and `Session not found` for the rest of the session.
 *
 * WHAT THIS DOES
 *   Wraps fetch. A refresh POST is keyed on the refresh token it carries; while
 *   one is in flight, every other caller presenting the SAME token awaits that
 *   response instead of starting its own exchange. One rotation happens, all
 *   callers receive it, and reuse detection is never tripped.
 *
 *   Every other request — and a refresh of a DIFFERENT token, i.e. another user
 *   — passes straight through untouched.
 *
 * SCOPE, HONESTLY
 *   The map is per process. On one dev server, or one warm serverless instance,
 *   that is the whole story. Across instances two processes can still race, so
 *   this narrows the window rather than closing it; closing it entirely means
 *   not refreshing in API routes at all, which costs a 401 on any call made
 *   after expiry with no navigation in between.
 */

type FetchInput = Parameters<typeof fetch>[0];
type FetchInit = Parameters<typeof fetch>[1];

/** refresh token -> the exchange currently in flight for it. */
const inFlight = new Map<string, Promise<Response>>();

function urlOf(input: FetchInput): string {
    if (typeof input === 'string') return input;
    if (input instanceof URL) return input.toString();
    return (input as Request).url ?? '';
}

/**
 * The refresh token this call is exchanging, or null when the call is not a
 * refresh at all. Reads the body rather than trusting the URL alone, so a
 * request without one is never keyed on an empty string and shared with
 * unrelated traffic.
 */
function refreshTokenOf(input: FetchInput, init: FetchInit): string | null {
    const url = urlOf(input);
    if (!url.includes('/auth/v1/token')) return null;
    if (!url.includes('grant_type=refresh_token')) return null;

    const body = init?.body;
    if (typeof body !== 'string') return null;

    try {
        const parsed = JSON.parse(body);
        const token = parsed?.refresh_token;
        return typeof token === 'string' && token.length > 0 ? token : null;
    } catch {
        return null;
    }
}

/**
 * A fetch that de-duplicates in-flight refresh-token exchanges.
 *
 * Pass as `global.fetch` to createServerClient.
 */
export function singleFlightFetch(baseFetch: typeof fetch = fetch): typeof fetch {
    return async function fetchWithSingleFlightRefresh(input: FetchInput, init?: FetchInit) {
        const token = refreshTokenOf(input, init);
        if (!token) return baseFetch(input, init);

        const existing = inFlight.get(token);
        if (existing) {
            // Every caller needs its own readable body — a Response can only be
            // consumed once, and the waiters would otherwise fight over it.
            return (await existing).clone();
        }

        const exchange = baseFetch(input, init);
        inFlight.set(token, exchange);

        try {
            const response = await exchange;
            return response.clone();
        } finally {
            // Cleared whether it resolved or threw: the token is spent either
            // way, and a stale entry would pin a dead promise for this token.
            inFlight.delete(token);
        }
    } as typeof fetch;
}

/** Test seam. Never call this from application code. */
export function __resetSingleFlightRefresh() {
    inFlight.clear();
}
