import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { getImpersonationSession } from '@/lib/impersonation';
import { fetchCustomRole } from '@/lib/auth';
import type { PermissionMap } from '@/types/database';

/**
 * Resolve the display name and module matrix for a "User" row, so the client can
 * gate its own UI (useAuth -> usePermission).
 *
 * Returns nulls for the four built-in roles, which are still decided by
 * requireRole()'s allow-lists rather than by a matrix. For a custom role that no
 * longer resolves the matrix is {} — no access — never null, which the client
 * would read as "not a custom user".
 */
async function resolveRoleFields(
    client: any,
    userRecord: any
): Promise<{ role_name: string | null; role_slug: string | null; permissions: PermissionMap | null }> {
    if (userRecord?.role !== 'custom') {
        return { role_name: null, role_slug: null, permissions: null };
    }

    const resolved = userRecord.custom_role_id
        ? await fetchCustomRole(client, userRecord.custom_role_id, userRecord.business_id)
        : null;

    return {
        role_name: resolved?.name ?? null,
        role_slug: resolved?.slug ?? null,
        permissions: resolved?.permissions ?? {},
    };
}

/**
 * GET /api/auth/me
 * 
 * Get current authenticated user's profile and role.
 * When an impersonation session is active (owner only), returns the
 * impersonated user's profile enriched with `is_impersonating: true`
 * and `real_owner` so the UI can render the impersonation banner.
 * Access: Authenticated
 */
export async function GET() {
    try {
        const supabase = await createClient();

        // ── Impersonation session check ─────────────────────────────────────
        const impersonation = await getImpersonationSession();
        if (impersonation) {
            // Fetch the target user's profile using admin client (bypasses RLS)
            const adminClient = createAdminClient();

            // Try User table first (manager / supervisor)
            const { data: userRecord } = await adminClient
                .from('User')
                .select('*, Business(*)')
                .eq('user_id', impersonation.target_user_id)
                .maybeSingle();

            if (userRecord) {
                const { data: linkedEmp } = await adminClient
                    .from('Employee')
                    .select('employee_id')
                    .eq('user_id', impersonation.target_user_id)
                    .maybeSingle();

                const roleFields = await resolveRoleFields(adminClient, userRecord);

                return successResponse({
                    user_id: impersonation.target_user_id,
                    email: userRecord.email ?? '',
                    role: userRecord.role,
                    first_name: userRecord.first_name,
                    last_name: userRecord.last_name,
                    business_id: userRecord.business_id,
                    business: userRecord.Business,
                    employee_id: linkedEmp?.employee_id,
                    can_order_liquor: userRecord.can_order_liquor ?? false,
                    custom_role_id: userRecord.custom_role_id ?? null,
                    ...roleFields,
                    // Impersonation metadata
                    is_impersonating: true,
                    real_owner: {
                        user_id: impersonation.owner_id,
                        first_name: impersonation.owner_first_name,
                        last_name: impersonation.owner_last_name,
                    },
                });
            }

            // Fallback: Employee table
            const { data: employeeRecord } = await adminClient
                .from('Employee')
                .select('*, Business:business_id(*)')
                .eq('user_id', impersonation.target_user_id)
                .maybeSingle();

            if (employeeRecord) {
                return successResponse({
                    user_id: impersonation.target_user_id,
                    email: employeeRecord.email ?? '',
                    role: 'employee',
                    employee_id: employeeRecord.employee_id,
                    first_name: employeeRecord.first_name,
                    last_name: employeeRecord.last_name,
                    business_id: employeeRecord.business_id,
                    business: employeeRecord.Business,
                    status: employeeRecord.status,
                    can_order_liquor: false,
                    // Impersonation metadata
                    is_impersonating: true,
                    real_owner: {
                        user_id: impersonation.owner_id,
                        first_name: impersonation.owner_first_name,
                        last_name: impersonation.owner_last_name,
                    },
                });
            }
        }
        // ── End impersonation check ─────────────────────────────────────────

        // Get authenticated user
        const { data: { user }, error: authError } = await supabase.auth.getUser();

        if (authError || !user) {
            return errorResponse('Not authenticated', 401);
        }

        // Check User table (Owner/Manager) and Employee table in parallel
        const [userRes, linkedEmpRes] = await Promise.all([
            supabase.from('User').select('*, Business(*)').eq('user_id', user.id).maybeSingle(),
            supabase.from('Employee').select('employee_id').eq('user_id', user.id).maybeSingle(),
        ]);

        const userRecord = userRes.data;
        const linkedEmp = linkedEmpRes.data;

        if (userRecord) {
            const roleFields = await resolveRoleFields(supabase, userRecord);

            return successResponse({
                user_id: user.id,
                email: user.email,
                role: userRecord.role,
                first_name: userRecord.first_name,
                last_name: userRecord.last_name,
                business_id: userRecord.business_id,
                business: userRecord.Business,
                employee_id: linkedEmp?.employee_id,
                can_order_liquor: userRecord.can_order_liquor ?? false,
                custom_role_id: userRecord.custom_role_id ?? null,
                ...roleFields,
            });
        }

        // Fallback: Check Employee table only (pure employee account with no User row)
        const { data: employeeRecord } = await supabase
            .from('Employee')
            .select('*, Business:business_id(*)')
            .eq('user_id', user.id)
            .maybeSingle();

        if (employeeRecord) {
            return successResponse({
                user_id: user.id,
                email: user.email,
                role: 'employee',
                employee_id: employeeRecord.employee_id,
                first_name: employeeRecord.first_name,
                last_name: employeeRecord.last_name,
                business_id: employeeRecord.business_id,
                business: employeeRecord.Business,
                status: employeeRecord.status,
                can_order_liquor: false,
            });
        }

        return errorResponse('User profile not found', 404);
    } catch (error) {
        console.error('Get user error:', error);
        return errorResponse('Internal server error', 500);
    }
}
