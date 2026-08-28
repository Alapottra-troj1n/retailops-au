/**
 * The server-side authz primitive for owner-defined custom roles.
 *
 * The matrix evaluation itself (hasAccess, grantedModules, normalisePermissions)
 * and the module registry live in ./modules, which has no runtime dependencies
 * so the edge middleware and client components can import it. This file adds the
 * one piece that needs the server: reading the current user.
 *
 * DESIGN CONSTRAINT: this must not change behaviour for the four built-in roles.
 * requirePermission() therefore takes the SAME allow-list requireRole() takes
 * today, and for any non-custom role it defers to exactly that list. Converting
 * a route is a one-line swap that cannot regress:
 *
 *     - const authUser = await requireRole('owner', 'manager');
 *     + const authUser = await requirePermission('roster', 'write', 'owner', 'manager');
 *
 * Only a user whose role is 'custom' is routed through the matrix.
 */

import { getAuthUser, type AuthUser } from '@/lib/auth';
import type { UserRole } from '@/types/database';
import { hasApiAccess, type AccessNeed, type ModuleKey } from './modules';

export * from './modules';

/**
 * @param mod           the module this route belongs to
 * @param need          'read' for GET, 'write' for anything mutating, and
 *                      'delete' for an HTTP DELETE. The last is what separates
 *                      the 'edit' level (add and change) from 'write' (which
 *                      also destroys) — a DELETE handler asking for 'write'
 *                      would let an add-and-edit role delete.
 * @param fallbackRoles the built-in roles allowed, exactly as passed to
 *                      requireRole() today. Non-custom roles are checked
 *                      against this and nothing else.
 *
 * Returns the AuthUser when authorised, null otherwise — same contract as
 * requireRole(), so call sites keep their
 * `if (!authUser) return errorResponse('Unauthorized', 401)`.
 */
export async function requirePermission(
    mod: ModuleKey,
    need: AccessNeed,
    ...fallbackRoles: Array<UserRole | 'employee'>
): Promise<AuthUser | null> {
    const authUser = await getAuthUser();
    if (!authUser) return null;

    if (authUser.role === 'custom') {
        // hasApiAccess, not hasAccess: a granted module's supporting endpoints
        // have to work, or the module itself does not. See impliedReadModules.
        // It widens READ only, and never for an ownerOnly module.
        return hasApiAccess(authUser.permissions, mod, need) ? authUser : null;
    }

    return fallbackRoles.includes(authUser.role) ? authUser : null;
}

/**
 * Same contract as requirePermission, for a route that genuinely belongs to
 * MORE THAN ONE module. Authorised if the caller satisfies `need` on ANY of
 * them.
 *
 * WHY THIS IS NEEDED
 *   /api/shift is the roster's write surface — creating, editing, deleting and
 *   notifying the shifts on a roster — and it is ALSO how the "My Shifts" pages
 *   read and act on a person's own shift. It was guarded on `shifts` alone, so
 *   "Roster: Full access" granted the roster page and then refused every shift
 *   it exists to create: the roster loaded, and nothing on it could be changed.
 *
 * Widening, never narrowing: anyone authorised before is still authorised, so
 * converting a route to this cannot lock anyone out. The fallback list works
 * exactly as it does in requirePermission.
 */
export async function requireAnyPermission(
    mods: ModuleKey[],
    need: AccessNeed,
    ...fallbackRoles: Array<UserRole | 'employee'>
): Promise<AuthUser | null> {
    const authUser = await getAuthUser();
    if (!authUser) return null;

    if (authUser.role === 'custom') {
        return mods.some((mod) => hasApiAccess(authUser.permissions, mod, need)) ? authUser : null;
    }

    return fallbackRoles.includes(authUser.role) ? authUser : null;
}
