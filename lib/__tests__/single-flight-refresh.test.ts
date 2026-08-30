import { describe, it, expect, beforeEach } from 'vitest';
import {
    singleFlightFetch,
    __resetSingleFlightRefresh,
} from '@/lib/supabase/single-flight-refresh';

/**
 * The bug this guards against, from the 30 Aug auth logs:
 *
 *   08:12:14  /token  x3
 *   08:51:47  /token  x4
 *   ...       /token  400: Invalid Refresh Token: Refresh Token Not Found
 *   ...       /user   Session not found
 *
 * Supabase rotates the refresh token on exchange and revokes the whole family
 * when a spent one is replayed. Concurrent API requests each holding the same
 * expired session therefore signed the user out. One exchange must be shared.
 */

const TOKEN_URL = 'https://project.supabase.co/auth/v1/token?grant_type=refresh_token';

function deferred<T>() {
    let resolve!: (v: T) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function refreshInit(refresh_token: string) {
    return { method: 'POST', body: JSON.stringify({ refresh_token }) };
}

beforeEach(() => {
    __resetSingleFlightRefresh();
});

describe('singleFlightFetch — refresh exchanges', () => {
    it('collapses concurrent exchanges of the same token into ONE upstream call', async () => {
        const gate = deferred<Response>();
        let calls = 0;

        const base = (async () => {
            calls++;
            return gate.promise;
        }) as unknown as typeof fetch;

        const f = singleFlightFetch(base);

        // Four requests land together, exactly as the logs recorded.
        const all = Promise.all([
            f(TOKEN_URL, refreshInit('rt-abc')),
            f(TOKEN_URL, refreshInit('rt-abc')),
            f(TOKEN_URL, refreshInit('rt-abc')),
            f(TOKEN_URL, refreshInit('rt-abc')),
        ]);

        gate.resolve(new Response(JSON.stringify({ access_token: 'new' }), { status: 200 }));
        const responses = await all;

        expect(calls).toBe(1);
        expect(responses).toHaveLength(4);
    });

    it('gives every caller its own readable body', async () => {
        const base = (async () =>
            new Response(JSON.stringify({ access_token: 'shared' }), {
                status: 200,
            })) as unknown as typeof fetch;

        const f = singleFlightFetch(base);

        const [a, b] = await Promise.all([
            f(TOKEN_URL, refreshInit('rt-body')),
            f(TOKEN_URL, refreshInit('rt-body')),
        ]);

        // A Response body can only be consumed once, so a shared instance would
        // make the second read throw.
        expect(await a.json()).toEqual({ access_token: 'shared' });
        expect(await b.json()).toEqual({ access_token: 'shared' });
    });

    it('does NOT share between different tokens — one user per exchange', async () => {
        let calls = 0;
        const base = (async () => {
            calls++;
            return new Response('{}', { status: 200 });
        }) as unknown as typeof fetch;

        const f = singleFlightFetch(base);

        await Promise.all([
            f(TOKEN_URL, refreshInit('rt-user-one')),
            f(TOKEN_URL, refreshInit('rt-user-two')),
        ]);

        expect(calls).toBe(2);
    });

    it('allows a later refresh once the first has settled', async () => {
        let calls = 0;
        const base = (async () => {
            calls++;
            return new Response('{}', { status: 200 });
        }) as unknown as typeof fetch;

        const f = singleFlightFetch(base);

        await f(TOKEN_URL, refreshInit('rt-seq'));
        await f(TOKEN_URL, refreshInit('rt-seq'));

        // Sequential, not concurrent: the second is a genuine new exchange and
        // must not be answered from a stale entry.
        expect(calls).toBe(2);
    });

    it('clears the entry when the exchange rejects, so the next attempt retries', async () => {
        let calls = 0;
        const base = (async () => {
            calls++;
            if (calls === 1) throw new Error('network down');
            return new Response('{}', { status: 200 });
        }) as unknown as typeof fetch;

        const f = singleFlightFetch(base);

        await expect(f(TOKEN_URL, refreshInit('rt-retry'))).rejects.toThrow('network down');
        await expect(f(TOKEN_URL, refreshInit('rt-retry'))).resolves.toBeInstanceOf(Response);
        expect(calls).toBe(2);
    });

    it('leaves every non-refresh request alone', async () => {
        let calls = 0;
        const base = (async () => {
            calls++;
            return new Response('{}', { status: 200 });
        }) as unknown as typeof fetch;

        const f = singleFlightFetch(base);

        await Promise.all([
            f('https://project.supabase.co/auth/v1/user'),
            f('https://project.supabase.co/auth/v1/user'),
            f('https://project.supabase.co/rest/v1/Shift'),
            // A password grant is not a rotation and must never be de-duplicated.
            f('https://project.supabase.co/auth/v1/token?grant_type=password', {
                method: 'POST',
                body: JSON.stringify({ email: 'a@b.c', password: 'x' }),
            }),
        ]);

        expect(calls).toBe(4);
    });
});
