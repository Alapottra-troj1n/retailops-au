import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { requireRole } from '@/lib/auth';
import { resolveRoleClaims } from '@/lib/permissions/resolve-roles';
import { setImpersonationCookie, ImpersonationSession } from '@/lib/impersonation';
import { logAudit } from '@/lib/audit';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { grantedModules, primaryPathFor, slugPathFor } from '@/lib/permissions/modules';
import type { PermissionMap } from '@/types/database';

/**
 * POST /api/impersonate/start
 *
 * Body: { target_user_id: string }
 *
 * Owner-only. Validates that the target belongs to the same business,
 * then writes the impersonation cookie and returns the target dashboard URL.
 */
export async function POST(request: NextRequest) {
    try {
        // 1. Authenticate — owner only
        const authUser = await requireRole('owner');
        if (!authUser) {
            return errorResponse('Unauthorized', 401);
        }

        // 2. Parse request body
        const body = await request.json();
        const { target_user_id } = body as { target_user_id?: string };

        if (!target_user_id) {
            return errorResponse('target_user_id is required', 400);
        }

        // 3. Prevent self-impersonation
        if (target_user_id === authUser.user_id) {
            return errorResponse('You cannot impersonate yourself', 400);
        }

        const adminClient = createAdminClient();

        // 4. Try to find target in the User table (manager / supervisor / custom)
        let userRes = await adminClient
            .from('User')
            .select('user_id, role, business_id, first_name, last_name, custom_role_id')
            .eq('user_id', target_user_id)
            .eq('business_id', authUser.business_id) // must be same business
            .maybeSingle();

        // Degrade if custom_role_id is absent (pre-migration-027 database).
        if (userRes.error && /custom_role_id/.test(userRes.error.message || '')) {
            userRes = await adminClient
                .from('User')
                .select('user_id, role, business_id, first_name, last_name')
                .eq('user_id', target_user_id)
                .eq('business_id', authUser.business_id)
                .maybeSingle();
        }

        const userRecord: any = userRes.data;

        // 5. Fallback: try Employee table
        const { data: employeeRecord } = !userRecord
            ? await adminClient
                .from('Employee')
                .select('user_id, business_id, first_name, last_name')
                .eq('user_id', target_user_id)
                .eq('business_id', authUser.business_id)
                .maybeSingle()
            : { data: null };

        const target = userRecord || employeeRecord;

        if (!target) {
            return errorResponse('User not found in your business', 403);
        }

        // 6. Determine target role
        let targetRole: ImpersonationSession['target_role'];
        let targetPermissions: PermissionMap | undefined;
        let targetSlug: string | undefined;

        if (userRecord) {
            const r = userRecord.role as string;
            // 'employee' is listed because a Staff member who holds an add-on
            // role has a User row (migration 038) — they are still Staff.
            if (r === 'manager' || r === 'supervisor' || r === 'employee' || r === 'custom') {
                targetRole = r;
                // The middleware gates pages against the impersonator's own
                // metadata, and an owner has no matrix — so the target's merged
                // matrix has to travel on the cookie or every page it opens
                // would be denied. Empty rather than undefined for a 'custom'
                // target whose roles were deleted: they see nothing, and so
                // should the owner.
                const claims = await resolveRoleClaims(adminClient, {
                    user_id: target_user_id,
                    role: r,
                    business_id: authUser.business_id,
                    custom_role_id: userRecord.custom_role_id,
                });
                targetPermissions = claims.permissions ?? undefined;
                targetSlug = claims.role_slug ?? undefined;
            } else {
                return errorResponse('Cannot impersonate this role', 403);
            }
        } else {
            targetRole = 'employee';
        }

        // 7. Build and write impersonation session cookie
        const session: ImpersonationSession = {
            owner_id: authUser.user_id,
            owner_first_name: authUser.first_name,
            owner_last_name: authUser.last_name,
            target_user_id,
            target_role: targetRole,
            target_permissions: targetPermissions,
            target_slug: targetSlug,
            target_first_name: target.first_name ?? '',
            target_last_name: target.last_name ?? '',
            started_at: new Date().toISOString(),
        };

        await setImpersonationCookie(session);

        // 8. Write audit log
        await logAudit({
            businessId: authUser.business_id,
            tableName: 'ImpersonationSession',
            recordId: target_user_id,
            action: 'INSERT',
            changedBy: authUser.user_id,
            afterValue: {
                target_user_id,
                target_role: targetRole,
                target_name: `${target.first_name} ${target.last_name}`,
                started_at: session.started_at,
            },
            reason: 'Owner impersonation started',
        });

        // 9. Return dashboard redirect URL for the impersonated role
        const dashboardMap: Record<string, string> = {
            manager: '/manager/dashboard',
            supervisor: '/supervisor/dashboard',
            employee: '/employee/dashboard',
        };

        // A custom role may not have been granted `dashboard`, so land on its
        // first granted module — mirroring dashboardFor() in the middleware.
        if (targetRole === 'custom') {
            const [firstModule] = grantedModules(targetPermissions);
            const landing = firstModule
                ? (targetSlug ? slugPathFor(targetSlug, firstModule) : primaryPathFor(firstModule))
                : '/owner/employees';
            return successResponse({
                redirectTo: landing,
                target_name: `${target.first_name} ${target.last_name}`,
                target_role: targetRole,
            });
        }

        return successResponse({
            redirectTo: dashboardMap[targetRole] ?? '/manager/dashboard',
            target_name: `${target.first_name} ${target.last_name}`,
            target_role: targetRole,
        });
    } catch (error) {
        console.error('[Impersonate/start] Error:', error);
        return errorResponse('Internal server error', 500);
    }
}
