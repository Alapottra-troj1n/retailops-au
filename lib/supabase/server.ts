import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';
import { createAdminClient } from './admin';

export async function createClient() {
    const cookieStore = await cookies();

    const standardClient = createServerClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
        {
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
                let role = user.user_metadata?.role;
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
}
