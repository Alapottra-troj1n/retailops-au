import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { requireRole, syncUsersWithCustomRole } from '@/lib/auth';
import { logAudit } from '@/lib/audit';
import { getAuditChangedBy, assertNotImpersonating } from '@/lib/impersonation';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { validateRolePayload, findRoleClash, roleClashMessage } from '@/lib/utils/roles';
import { fetchRoleHolders } from '@/lib/permissions/resolve-roles';

/**
 * Load a role and confirm it belongs to the caller's business.
 *
 * The tenant check is the load-bearing guard — this route uses the admin client,
 * which bypasses RLS. Returns 404 rather than 403 for another business's role so
 * an owner cannot probe for role ids outside their own business.
 */
async function loadRole(admin: any, roleId: string, businessId: string) {
    const { data, error } = await admin
        .from('CustomRole')
        .select('*')
        .eq('role_id', roleId)
        .maybeSingle();

    if (error || !data) return null;
    if (data.business_id !== businessId) return null;
    return data;
}

/**
 * GET /api/roles/[id]
 *
 * Access: owner
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    try {
        const authUser = await requireRole('owner');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const admin = createAdminClient();

        const role = await loadRole(admin, id, authUser.business_id);
        if (!role) return errorResponse('Role not found', 404);

        // Named, so the Roles screen can say WHO a matrix edit will change —
        // including people who hold this as a second role or as an add-on.
        const holders = (await fetchRoleHolders(admin, authUser.business_id, id)).get(id) ?? [];

        return successResponse({
            ...role,
            assigned_count: holders.length,
            holders: holders.map((h) => ({ user_id: h.user_id, name: `${h.first_name} ${h.last_name}`.trim() })),
        });
    } catch (error) {
        console.error('Get custom role error:', error);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * PUT /api/roles/[id]
 *
 * Update a role's name, description or module matrix.
 *
 * Access: owner
 * Body: { name: string, description?: string, permissions: { [moduleKey]: 'read' | 'write' } }
 */
export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    try {
        const authUser = await requireRole('owner');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const blocked = await assertNotImpersonating();
        if (blocked) return blocked;

        const { id } = await params;
        const body = await request.json();

        const validated = validateRolePayload(body);
        if ('error' in validated) return errorResponse(validated.error, 400);

        const admin = createAdminClient();

        const before = await loadRole(admin, id, authUser.business_id);
        if (!before) return errorResponse('Role not found', 404);

        // Same comparison the create path uses, minus this role itself — a
        // rename that only changes capitalisation must not clash with its own row.
        const { data: existingRoles } = await admin
            .from('CustomRole')
            .select('role_id, name, slug')
            .eq('business_id', authUser.business_id)
            .eq('is_active', true);

        const clash = findRoleClash(existingRoles, validated, id);
        if (clash) return errorResponse(roleClashMessage(clash, validated), 409);

        const { data: updated, error } = await admin
            .from('CustomRole')
            .update({
                // Renaming moves the role's URLs with it: "Head Chef" browsing
                // /head-chef/roster becomes "Kitchen Lead" browsing
                // /kitchen-lead/roster. Keeping the old slug would leave an
                // address that no longer matches the name anyone sees, which is
                // the confusion this whole feature exists to remove. Existing
                // bookmarks stop resolving and land on the role's first module.
                name: validated.name,
                slug: validated.slug,
                description: validated.description,
                permissions: validated.permissions,
                updated_at: new Date().toISOString(),
            })
            .eq('role_id', id)
            .eq('business_id', authUser.business_id)
            .select('*')
            .single();

        if (error) {
            if ((error as any).code === '23505') {
                return errorResponse(`A role named "${validated.name}" already exists`, 409);
            }
            return errorResponse(error.message, 400);
        }

        await logAudit({
            businessId: authUser.business_id,
            tableName: 'CustomRole',
            recordId: id,
            action: 'UPDATE',
            changedBy: await getAuditChangedBy(authUser.user_id),
            beforeValue: before,
            afterValue: updated,
            reason: `Custom role "${updated.name}" permissions updated`,
        });

        // THE CRITICAL STEP. getAuthUser() serves the matrix AND the URL slug
        // from cached auth metadata, so without this every holder of this role
        // keeps the OLD permissions until something else happens to rewrite
        // their metadata — a revoke that does not revoke — and keeps browsing
        // under the previous name's URLs. Deliberately after the write and
        // best-effort: a sync failure must not roll back a committed change,
        // but it does have to be told to the owner.
        const sync = await syncUsersWithCustomRole(id);

        return successResponse(
            { ...updated, assigned_count: sync.total, privilegeSyncFailed: sync.failed > 0 },
            sync.failed > 0
                ? `Role "${updated.name}" saved, but ${sync.failed} of ${sync.total} assigned user(s) could not be refreshed — they keep their previous access until their next sign-in.`
                : `Role "${updated.name}" saved`
        );
    } catch (error) {
        console.error('Update custom role error:', error);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * DELETE /api/roles/[id]
 *
 * Soft-deletes the role (is_active = false) so AuditLog rows referencing it stay
 * resolvable. Refuses while staff are still assigned — silently stranding people
 * with a role that no longer resolves would leave them signed in with no access
 * and no explanation.
 *
 * Access: owner
 */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    try {
        const authUser = await requireRole('owner');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const blocked = await assertNotImpersonating();
        if (blocked) return blocked;

        const { id } = await params;
        const admin = createAdminClient();

        const before = await loadRole(admin, id, authUser.business_id);
        if (!before) return errorResponse('Role not found', 404);

        // Everyone holding it in any position — a role that is only someone's
        // add-on is still load-bearing for them.
        const holders = (await fetchRoleHolders(admin, authUser.business_id, id)).get(id) ?? [];

        if (holders.length > 0) {
            return errorResponse(
                `"${before.name}" is still assigned to ${holders.length} staff member(s). Remove it from them first.`,
                409,
                {
                    assigned_count: holders.length,
                    assigned: holders.map((h: any) => `${h.first_name} ${h.last_name}`.trim()),
                }
            );
        }

        const { error } = await admin
            .from('CustomRole')
            .update({ is_active: false, updated_at: new Date().toISOString() })
            .eq('role_id', id)
            .eq('business_id', authUser.business_id);

        if (error) return errorResponse(error.message, 400);

        await logAudit({
            businessId: authUser.business_id,
            tableName: 'CustomRole',
            recordId: id,
            action: 'DELETE',
            changedBy: await getAuditChangedBy(authUser.user_id),
            beforeValue: before,
            reason: `Custom role "${before.name}" deleted`,
        });

        return successResponse({ role_id: id }, `Role "${before.name}" deleted`);
    } catch (error) {
        console.error('Delete custom role error:', error);
        return errorResponse('Internal server error', 500);
    }
}
