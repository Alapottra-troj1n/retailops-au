import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { requireRole } from '@/lib/auth';
import { logAudit } from '@/lib/audit';
import { getAuditChangedBy, assertNotImpersonating } from '@/lib/impersonation';
import { successResponse, errorResponse, validateRequiredFields } from '@/lib/api-helpers';
import { validateRolePayload, findRoleClash, roleClashMessage } from '@/lib/utils/roles';

/**
 * GET /api/roles
 *
 * List the business's active custom roles, each with the number of staff
 * currently assigned, so the Roles screen can warn before a delete.
 *
 * Access: owner
 */
export async function GET() {
    try {
        const authUser = await requireRole('owner');
        if (!authUser) return errorResponse('Unauthorized', 401);

        // Admin client because "User" is read to count holders across the
        // business, and the tenant filter below is the load-bearing guard.
        const admin = createAdminClient();

        const { data: roles, error } = await admin
            .from('CustomRole')
            .select('*')
            .eq('business_id', authUser.business_id)
            .eq('is_active', true)
            .order('name', { ascending: true });

        if (error) return errorResponse(error.message, 400);

        const { data: holders } = await admin
            .from('User')
            .select('custom_role_id')
            .eq('business_id', authUser.business_id)
            .not('custom_role_id', 'is', null);

        const counts = new Map<string, number>();
        for (const h of holders ?? []) {
            counts.set(h.custom_role_id, (counts.get(h.custom_role_id) ?? 0) + 1);
        }

        return successResponse(
            (roles ?? []).map((r: any) => ({
                ...r,
                assigned_count: counts.get(r.role_id) ?? 0,
                module_count: Object.keys(r.permissions ?? {}).length,
            }))
        );
    } catch (error) {
        console.error('List custom roles error:', error);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * POST /api/roles
 *
 * Create a custom role.
 *
 * Access: owner
 * Body: { name: string, description?: string, permissions: { [moduleKey]: 'read' | 'write' } }
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requireRole('owner');
        if (!authUser) return errorResponse('Unauthorized', 401);

        // Creating a role is a privilege escalation primitive — never allow it
        // through an impersonation session.
        const blocked = await assertNotImpersonating();
        if (blocked) return blocked;

        const body = await request.json();

        const missing = validateRequiredFields(body, ['name']);
        if (missing) return errorResponse(missing, 400);

        const validated = validateRolePayload(body);
        if ('error' in validated) return errorResponse(validated.error, 400);

        const admin = createAdminClient();

        // Checked here for a readable message; the partial unique index on
        // (business_id, lower(name)) WHERE is_active is what actually guarantees
        // it against a concurrent second create.
        // Two different names can reduce to one slug ("Head Chef" / "head-chef"),
        // and the slug is what the URL is built from — so check both. The
        // comparison happens in findRoleClash rather than in the filter; see
        // there for the two names this got wrong when it was a PostgREST `.or`.
        const { data: existingRoles } = await admin
            .from('CustomRole')
            .select('role_id, name, slug')
            .eq('business_id', authUser.business_id)
            .eq('is_active', true);

        const clash = findRoleClash(existingRoles, validated);
        if (clash) return errorResponse(roleClashMessage(clash, validated), 409);

        const { data: created, error } = await admin
            .from('CustomRole')
            .insert({
                business_id: authUser.business_id,
                name: validated.name,
                slug: validated.slug,
                description: validated.description,
                permissions: validated.permissions,
                created_by: authUser.user_id,
            })
            .select('*')
            .single();

        if (error) {
            // 23505 = unique_violation, i.e. the index caught a race.
            if ((error as any).code === '23505') {
                return errorResponse(`A role named "${validated.name}" already exists`, 409);
            }
            return errorResponse(error.message, 400);
        }

        await logAudit({
            businessId: authUser.business_id,
            tableName: 'CustomRole',
            recordId: created.role_id,
            action: 'INSERT',
            changedBy: await getAuditChangedBy(authUser.user_id),
            afterValue: created,
            reason: `Custom role "${created.name}" created`,
        });

        return successResponse(created, `Role "${created.name}" created`, 201);
    } catch (error) {
        console.error('Create custom role error:', error);
        return errorResponse('Internal server error', 500);
    }
}
