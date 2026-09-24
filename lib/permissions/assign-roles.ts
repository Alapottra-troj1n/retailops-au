/**
 * Assigning custom roles to a person — the one write path for UserCustomRole.
 *
 * Shared by PUT /api/employees/[id], POST /api/employees and the invite route so
 * the rules below cannot drift between the three places an owner hands out
 * access. Server-only: it writes through the service role.
 *
 * THE MODEL (migration 038)
 *   User.role is the BASE role — employee, supervisor, manager, or 'custom'.
 *   On top of it a person may hold up to MAX_CUSTOM_ROLES custom roles, one of
 *   them primary. For base 'custom' they are the whole of the person's access
 *   and at least one is required; for the built-in roles they are add-ons.
 */

import { MAX_CUSTOM_ROLES, canHoldCustomRoles } from './modules';

export interface RoleAssignmentRequest {
    /** The full role set to hold after this request, primary first. */
    roleIds: string[];
    primaryId: string | null;
}

/**
 * Read the requested role set off a request body.
 *
 *   custom_role_ids          the new, complete set (may be [] to clear)
 *   primary_custom_role_id   optional; defaults to the first id
 *   custom_role_id           the pre-038 single-role field, still accepted so
 *                            an older client keeps working: [id]
 *
 * Returns `undefined` when the body says nothing about roles — the caller then
 * decides what "unchanged" means — and `{ error }` for a malformed request.
 */
export function parseRoleAssignment(body: any): RoleAssignmentRequest | { error: string } | undefined {
    let raw: unknown;
    if (body?.custom_role_ids !== undefined) raw = body.custom_role_ids;
    else if (body?.custom_role_id !== undefined) raw = body.custom_role_id ? [body.custom_role_id] : [];
    else return undefined;

    if (raw === null) raw = [];
    if (!Array.isArray(raw) || raw.some((id) => typeof id !== 'string' || !id.trim())) {
        return { error: 'custom_role_ids must be a list of role ids.' };
    }

    const roleIds = Array.from(new Set((raw as string[]).map((id) => id.trim())));
    if (roleIds.length > MAX_CUSTOM_ROLES) {
        return { error: `A person can hold at most ${MAX_CUSTOM_ROLES} custom roles.` };
    }

    const requestedPrimary =
        typeof body?.primary_custom_role_id === 'string' && body.primary_custom_role_id
            ? body.primary_custom_role_id
            : null;
    if (requestedPrimary && !roleIds.includes(requestedPrimary)) {
        return { error: 'The primary role must be one of the roles being assigned.' };
    }

    const primaryId = requestedPrimary ?? roleIds[0] ?? null;
    // Primary first, the rest in the order the owner picked them.
    const ordered = primaryId ? [primaryId, ...roleIds.filter((id) => id !== primaryId)] : roleIds;

    return { roleIds: ordered, primaryId };
}

/**
 * The role set a person should end up with, given their base role before and
 * after this request and what (if anything) the request asked for.
 *
 * Changing the BASE role without naming roles clears them. A "Head Chef" who is
 * demoted to Staff must not quietly keep Head Chef as an add-on — that would be
 * the same access under a smaller title.
 *
 * Returns an error string for a combination that cannot be saved.
 */
export function finalRoleSet(opts: {
    currentBase: string;
    nextBase: string;
    currentRoleIds: string[];
    requested: RoleAssignmentRequest | undefined;
}): { roleIds: string[]; primaryId: string | null } | { error: string } {
    const { currentBase, nextBase, currentRoleIds, requested } = opts;

    let next: { roleIds: string[]; primaryId: string | null };
    if (requested) next = requested;
    else if (nextBase !== currentBase) next = { roleIds: [], primaryId: null };
    else next = { roleIds: currentRoleIds, primaryId: currentRoleIds[0] ?? null };

    if (next.roleIds.length > 0 && !canHoldCustomRoles(nextBase)) {
        return { error: `A${nextBase === 'owner' ? 'n owner' : ` ${nextBase}`} cannot hold custom roles.` };
    }
    if (nextBase === 'custom' && next.roleIds.length === 0) {
        return { error: 'Choose at least one custom role, or pick a built-in access level instead.' };
    }
    return next;
}

/** Same set, same primary? Order past the primary does not matter. */
export function sameRoleSet(a: string[], b: string[]): boolean {
    if (a.length !== b.length) return false;
    if ((a[0] ?? null) !== (b[0] ?? null)) return false;
    const setB = new Set(b);
    return a.every((id) => setB.has(id));
}

/**
 * Check every requested role is live and in the caller's business, before
 * anything is written. The RPC checks again; this exists to give the owner a
 * readable message instead of a database exception.
 */
export async function validateRolesExist(
    admin: any,
    businessId: string,
    roleIds: string[]
): Promise<string | null> {
    if (roleIds.length === 0) return null;
    const { data, error } = await admin
        .from('CustomRole')
        .select('role_id')
        .in('role_id', roleIds)
        .eq('business_id', businessId)
        .eq('is_active', true);

    if (error) return 'Could not check the selected roles. Please try again.';
    if ((data ?? []).length !== roleIds.length) {
        return 'One of the selected roles does not exist in your business any more.';
    }
    return null;
}

/**
 * Replace the person's whole role set, atomically, via set_user_custom_roles().
 *
 * The person must already have a "User" row. On a database not yet on
 * migration 038 the function does not exist; a single role then falls back to
 * User.custom_role_id, which is all such a database can represent, and more
 * than one is refused rather than silently truncated.
 */
export async function applyRoleAssignment(
    admin: any,
    args: { userId: string; businessId: string; roleIds: string[]; primaryId: string | null; assignedBy: string }
): Promise<{ error?: string }> {
    const { error } = await admin.rpc('set_user_custom_roles', {
        p_user_id: args.userId,
        p_business_id: args.businessId,
        p_role_ids: args.roleIds,
        p_primary: args.primaryId,
        p_assigned_by: args.assignedBy,
    });

    if (!error) return {};

    const message = error.message || '';
    const missingFunction =
        error.code === 'PGRST202' ||
        (/set_user_custom_roles/.test(message) && /not find|does not exist/i.test(message));
    if (missingFunction) {
        if (args.roleIds.length > 1) {
            return { error: 'Holding more than one custom role needs database migration 038. Apply it first.' };
        }
        const { error: legacyError } = await admin
            .from('User')
            .update({ custom_role_id: args.primaryId })
            .eq('user_id', args.userId)
            .eq('business_id', args.businessId);
        return legacyError ? { error: 'Failed to assign the role. Please try again.' } : {};
    }

    console.error('[Roles] set_user_custom_roles failed:', error.message);
    return { error: 'Failed to assign roles. Please try again.' };
}

/**
 * Make sure the person has a "User" row, which UserCustomRole hangs off.
 *
 * A plain Staff member usually has none — they are synthesised from their
 * Employee row. Giving them an add-on creates one with role 'employee', which
 * getAuthUser() already reads as a plain employee.
 */
export async function ensureUserRow(
    admin: any,
    args: { userId: string; businessId: string; role: string; firstName: string | null; lastName: string | null }
): Promise<{ error?: string }> {
    const { data: existing } = await admin
        .from('User')
        .select('user_id')
        .eq('user_id', args.userId)
        .maybeSingle();
    if (existing) return {};

    const { error } = await admin.from('User').insert({
        user_id: args.userId,
        business_id: args.businessId,
        role: args.role,
        first_name: args.firstName ?? '',
        last_name: args.lastName ?? '',
    });
    if (error) {
        console.error('[Roles] could not create User row:', error.message);
        return { error: 'Failed to set up this person\'s access. Please try again.' };
    }
    return {};
}
