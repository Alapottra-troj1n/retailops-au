import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { unstable_cache } from 'next/cache';
import { UserRole } from '@/types/database';
import { getImpersonationSession } from './impersonation';

export interface AuthUser {
    user_id: string;
    email: string;
    role: UserRole | 'employee';
    business_id: string;
    first_name: string;
    last_name: string;
    employee_id?: string;
    /** True if owner granted this manager access to Liquor Key Items ordering */
    can_order_liquor: boolean;
}

/**
 * Get the currently authenticated user with their role and business_id.
 * Returns null if not authenticated or no role found.
 */
export async function getAuthUser(): Promise<AuthUser | null> {
    const supabase = await createClient();

    const {
        data: { user },
        error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) return null;

    // ── Impersonation override check ─────────────────────────────────────────
    try {
        const impersonation = await getImpersonationSession();
        if (impersonation) {
            // First resolve the real user's role and business_id safely
            let realRole = user.user_metadata?.role;
            let realBusinessId = user.user_metadata?.business_id;

            if (!realRole || !realBusinessId) {
                const adminClient = createAdminClient();
                const { data: dbUser } = await adminClient
                    .from('User')
                    .select('role, business_id')
                    .eq('user_id', user.id)
                    .maybeSingle();
                
                if (dbUser) {
                    realRole = dbUser.role;
                    realBusinessId = dbUser.business_id;
                } else {
                    const { data: dbEmp } = await adminClient
                        .from('Employee')
                        .select('business_id')
                        .eq('user_id', user.id)
                        .maybeSingle();
                    if (dbEmp) {
                        realRole = 'employee';
                        realBusinessId = dbEmp.business_id;
                    }
                }
            }

            if (realRole === 'owner' && realBusinessId) {
                const adminClient = createAdminClient();
                // 1. Fetch the target user details from the User table (managers / supervisors)
                const { data: targetUser } = await adminClient
                    .from('User')
                    .select('user_id, role, business_id, first_name, last_name, email, can_order_liquor')
                    .eq('user_id', impersonation.target_user_id)
                    .eq('business_id', realBusinessId) // ensure same business
                    .maybeSingle();

                if (targetUser) {
                    const { data: targetEmp } = await adminClient
                        .from('Employee')
                        .select('employee_id')
                        .eq('user_id', impersonation.target_user_id)
                        .maybeSingle();

                    return {
                        user_id: impersonation.target_user_id,
                        email: targetUser.email || '',
                        role: targetUser.role as UserRole,
                        business_id: targetUser.business_id,
                        first_name: targetUser.first_name,
                        last_name: targetUser.last_name,
                        employee_id: targetEmp?.employee_id,
                        can_order_liquor: targetUser.can_order_liquor ?? false,
                    };
                }

                // 2. Fetch target from the Employee table
                const { data: targetEmp } = await adminClient
                    .from('Employee')
                    .select('employee_id, business_id, first_name, last_name, email')
                    .eq('user_id', impersonation.target_user_id)
                    .eq('business_id', realBusinessId) // ensure same business
                    .maybeSingle();

                if (targetEmp) {
                    return {
                        user_id: impersonation.target_user_id,
                        email: targetEmp.email || '',
                        role: 'employee',
                        business_id: targetEmp.business_id,
                        first_name: targetEmp.first_name || '',
                        last_name: targetEmp.last_name || '',
                        employee_id: targetEmp.employee_id,
                        can_order_liquor: false,
                    };
                }
            }
        }
    } catch (e) {
        console.error('[Auth] Impersonation override failed:', e);
    }
    // ── End Impersonation override check ─────────────────────────────────────

    // 1. Check metadata cache first
    const meta = user.user_metadata;
    if (meta && meta.role && meta.business_id && 'employee_id' in meta) {
        return {
            user_id: user.id,
            email: user.email!,
            role: meta.role as UserRole,
            business_id: meta.business_id,
            first_name: meta.first_name || '',
            last_name: meta.last_name || '',
            employee_id: meta.employee_id === 'none' ? undefined : meta.employee_id,
            can_order_liquor: meta.can_order_liquor ?? false,
        };
    }

    // 2. Fetch employee and user records safely (cache miss)
    const empPromise = supabase
        .from('Employee')
        .select('employee_id, business_id, first_name, last_name')
        .eq('user_id', user.id)
        .maybeSingle();

    let userRes = await supabase
        .from('User')
        .select('role, business_id, first_name, last_name, can_order_liquor')
        .eq('user_id', user.id)
        .maybeSingle();

    // Fallback if can_order_liquor column is missing in database
    if (userRes.error && userRes.error.message.includes('can_order_liquor')) {
        userRes = await supabase
            .from('User')
            .select('role, business_id, first_name, last_name')
            .eq('user_id', user.id)
            .maybeSingle();
    }

    const userRecord = userRes.data;
    const { data: employeeRecord } = await empPromise;

    let authUser: AuthUser | null = null;

    if (userRecord) {
        authUser = {
            user_id: user.id,
            email: user.email!,
            role: userRecord.role as UserRole,
            business_id: userRecord.business_id,
            first_name: userRecord.first_name,
            last_name: userRecord.last_name,
            employee_id: employeeRecord?.employee_id,
            can_order_liquor: userRecord.can_order_liquor ?? false,
        };
    } else if (employeeRecord) {

        authUser = {
            user_id: user.id,
            email: user.email!,
            role: 'employee',
            business_id: employeeRecord.business_id,
            first_name: employeeRecord.first_name ?? '',
            last_name: employeeRecord.last_name ?? '',
            employee_id: employeeRecord.employee_id,
            can_order_liquor: false,
        };
    }

    // 3. Background sync metadata to bypass DB lookups next time
    if (authUser) {
        supabase.auth.updateUser({
            data: {
                role: authUser.role,
                business_id: authUser.business_id,
                first_name: authUser.first_name,
                last_name: authUser.last_name,
                employee_id: authUser.employee_id || 'none',
                can_order_liquor: authUser.can_order_liquor
            }
        }).catch((err: any) => {
            console.error('[Auth] Background metadata update failed:', err);
        });
    }

    return authUser;
}

/**
 * Check if the authenticated user has one of the required roles.
 * Returns the AuthUser if authorized, null otherwise.
 */
export async function requireRole(
    ...allowedRoles: Array<UserRole | 'employee'>
): Promise<AuthUser | null> {
    const authUser = await getAuthUser();
    if (!authUser) return null;
    if (!allowedRoles.includes(authUser.role)) return null;
    return authUser;
}

/**
 * Get the timezone for a given business.
 * Cached for 1 hour — business timezone almost never changes.
 * Falls back to 'Australia/Sydney' if none is set.
 */
export const getBusinessTimezone = unstable_cache(
    async (businessId: string): Promise<string> => {
        const supabase = createAdminClient();
        const { data } = await supabase
            .from('Business')
            .select('timezone')
            .eq('business_id', businessId)
            .single();
        return data?.timezone || 'Australia/Sydney';
    },
    ['business-timezone'],
    { revalidate: 3600 } // 1 hour cache
);

