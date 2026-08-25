import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { requireRole } from '@/lib/auth';
import { logAudit } from '@/lib/audit';
import { getAuditChangedBy, assertNotImpersonating } from '@/lib/impersonation';
import { successResponse, errorResponse, validateRequiredFields } from '@/lib/api-helpers';
import { normalisePermissions, slugify, isValidSlug, RESERVED_SLUGS } from '@/lib/permissions/modules';

/** Owner-supplied role names are shown in dropdowns and headers. */
const MAX_NAME_LENGTH = 60;
const MAX_DESCRIPTION_LENGTH = 200;

/**
 * Validate an owner-submitted role payload.
 *
 * Hand-rolled rather than schema-based because this repo has no zod — see the
 * same note at lib/utils/docket.ts:4. Returns an error string, or the cleaned
 * values ready to write.
 */
export function validateRolePayload(body: any): { error: string } | {
    name: string;
    slug: string;
    description: string | null;
    permissions: Record<string, string>;
} {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) return { error: 'Role name is required' };
    if (name.length > MAX_NAME_LENGTH) {
        return { error: `Role name must be ${MAX_NAME_LENGTH} characters or fewer` };
    }

    const description = typeof body.description === 'string' ? body.description.trim() : '';
    if (description.length > MAX_DESCRIPTION_LENGTH) {
        return { error: `Description must be ${MAX_DESCRIPTION_LENGTH} characters or fewer` };
    }

    const { permissions, unknownModules, forbiddenModules, invalidLevels } =
        normalisePermissions(body.permissions);

    // Reject rather than silently drop: an owner who ticked something and was
    // told "saved" must not later discover it was never stored.
    if (unknownModules.length) {
        return { error: `Unknown module(s): ${unknownModules.join(', ')}` };
    }
    if (forbiddenModules.length) {
        return { error: `These modules cannot be granted to a custom role: ${forbiddenModules.join(', ')}` };
    }
    if (invalidLevels.length) {
        return { error: `Invalid access level — must be none, read or write. Got ${invalidLevels.join('; ')}` };
    }

    // The slug is the first segment of this role's URLs, so a name that reduces
    // to nothing ("!!!") or to a real route ("Owner", "API") has to be refused
    // here — the alternative is a role whose pages are shadowed by a route that
    // already exists, which looks like a permissions bug rather than a naming one.
    const slug = slugify(name);
    if (!slug) {
        return { error: 'Give the role a name containing at least one letter or number' };
    }
    if (RESERVED_SLUGS.has(slug)) {
        return { error: `"${name}" can't be used — it collides with a reserved address (/${slug}). Try a different name.` };
    }
    if (!isValidSlug(slug)) {
        return { error: `"${name}" can't be turned into a web address. Try a different name.` };
    }

    return { name, slug, description: description || null, permissions };
}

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
        // and the slug is what the URL is built from — so check both.
        const { data: clashes } = await admin
            .from('CustomRole')
            .select('role_id, name, slug')
            .eq('business_id', authUser.business_id)
            .eq('is_active', true)
            .or(`name.ilike.${validated.name},slug.eq.${validated.slug}`);

        if (clashes && clashes.length > 0) {
            return errorResponse(
                `A role using the address /${validated.slug} already exists ("${clashes[0].name}")`,
                409
            );
        }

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
