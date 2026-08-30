import { cache } from 'react';
import { readAuthClaims } from '@/lib/auth-claims';
import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';
import { createAdminClient } from './admin';
import { singleFlightFetch } from './single-flight-refresh';

/**
 * The request-scoped Supabase client.
 *
 * Memoised, because every extra client is an extra token refresher. Each one
 * carries its own GoTrue state and its own copy of the session, and when the
 * access token has expired each will independently exchange the SAME refresh
 * token. Supabase rotates on exchange, so the second one replays a token that
 * has just been revoked — reuse detection then revokes the whole family and the
 * user is signed out mid-session. Sharing one client per request means the
 * refresh happens once and every caller awaits that one promise.
 *
 * cache() keys on the arguments (there are none) within a single request only.
 * Two concurrent requests never see each other's client, and outside a request
 * scope it simply builds a new one — which is why the refresh exchange itself
 * is additionally de-duplicated across requests by singleFlightFetch. Memoising
 * per request stops one request refreshing twice; it cannot stop four
 * simultaneous requests refreshing the same token four times.
 */
export const createClient = cache(async function createClient() {
    const cookieStore = await cookies();

    const standardClient = createServerClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
        {
            global: { fetch: singleFlightFetch() },
            cookies: {
                getAll() {
                    return cookieStore.getAll();
                },
                setAll(cookiesToSet) {
                    try {
                        cookiesToSet.forEach(({ name, value, options }) =>
                            cookieStore.set(name, value, options)
                        );
                    } catch {
                        // The `setAll` method was called from a Server Component.
                        // This can be ignored if you have middleware refreshing user sessions.
                    }
                },
            },
        }
    );

    // Impersonation detection
    let rawImpersonation: string | undefined;
    try {
        rawImpersonation = cookieStore.get('impersonation_session')?.value;
    } catch {
        // cookies() might throw if run outside request context (e.g. build time static paths)
    }

    if (rawImpersonation) {
        try {
            const session = JSON.parse(rawImpersonation);
            const { data: { user }, error } = await standardClient.auth.getUser();
            
            if (user) {
                let role = readAuthClaims(user).role;
                if (!role) {
                    const adminClient = createAdminClient();
                    const { data: dbUser } = await adminClient
                        .from('User')
                        .select('role')
                        .eq('user_id', user.id)
                        .maybeSingle();
                    role = dbUser?.role;
                }

                if (role === 'owner') {
                    const adminClient = createAdminClient();
                    const proxyClient = new Proxy(adminClient, {
                        get(target, prop, receiver) {
                            if (prop === 'auth') {
                                return standardClient.auth;
                            }
                            return Reflect.get(target, prop, receiver);
                        }
                    });
                    return proxyClient as any;
                }
            }
        } catch (err: any) {
            console.error('[SupabaseServer] Impersonation proxy setup failed:', err.message);
        }
    }

    return standardClient;
});
