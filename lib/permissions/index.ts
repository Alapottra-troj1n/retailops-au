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
 * A user whose role is 'custom' is routed through the matrix. A manager,
 * supervisor or employee who ALSO holds custom roles (migration 038) keeps
 * everything the allow-list gives them, and the matrix can only add to it —
 * see authoriseWithAddOns below.
 */

import { headers } from 'next/headers';
import { getAuthUser, type AuthUser } from '@/lib/auth';
import type { UserRole } from '@/types/database';
import {
    hasApiAccess,
    hasAnyGrant,
    isAddOnBaseRole,
    isAddOnPage,
    type AccessNeed,
    type ModuleKey,
} from './modules';

export * from './modules';

/**
 * The page this API request was made from.
 *
 * lib/api-client.ts sends it as `x-page-path`; every other same-origin fetch
 * carries it in Referer (no Referrer-Policy is set, so the browser default sends
 * the full URL same-origin). Undefined outside a request, or when neither is
 * present — which reads as "not an add-on page", i.e. the base role's own view.
 *
 * Not a security input: see isAddOnPage. It only picks between two
 * authorisations the caller already holds.
 */
async function requestPagePath(): Promise<string | undefined> {
    try {
        const h = await headers();
        const explicit = h.get('x-page-path');
        if (explicit && explicit.startsWith('/')) return explicit;
        const referer = h.get('referer');
        if (referer) return new URL(referer).pathname;
    } catch {
        // No request scope (a script or a test) — no page to speak of.
    }
    return undefined;
}

/**
 * The caller as a route should see them when they are acting through an add-on.
 *
 * Presented as a 'custom' user carrying their merged matrix. Every route already
 * handles a custom user correctly — scoping, redaction, which client to read
 * through — so an add-on reuses that tested path instead of teaching ~40 handlers
 * that `role === 'employee'` might now mean "but with the roster too".
 * `base_role` keeps the truth for anything that needs it, such as audit rows.
 */
function asAddOnUser(authUser: AuthUser): AuthUser {
    return { ...authUser, role: 'custom', base_role: authUser.base_role ?? (authUser.role as UserRole), role_slug: undefined };
}

/**
 * The decision for a manager, supervisor or employee who holds custom roles.
 *
 *   base allows, add-on doesn't  -> the base role, exactly as before
 *   add-on allows, base doesn't  -> the add-on (served as a custom user)
 *   both allow                   -> a manager stays a manager: their own access
 *                                   is already the wider one. A supervisor or
 *                                   employee is served by whichever the PAGE
 *                                   belongs to, so their personal pages stay
 *                                   personal and the add-on pages show the team.
 */
async function authoriseWithAddOns(
    authUser: AuthUser,
    mods: ModuleKey[],
    need: AccessNeed,
    fallbackRoles: Array<UserRole | 'employee'>
): Promise<AuthUser | null> {
    const baseAllows = fallbackRoles.includes(authUser.role);
    const addOnAllows = mods.some((mod) => hasApiAccess(authUser.permissions, mod, need));

    if (!addOnAllows) return baseAllows ? authUser : null;
    if (!baseAllows) return asAddOnUser(authUser);
    if (authUser.role === 'manager') return authUser;

    return isAddOnPage(authUser.role, await requestPagePath()) ? asAddOnUser(authUser) : authUser;
}

/**
 * The caller as a route that admits EVERYONE and then scopes by role should see
 * them — "Staff see their own, everyone else sees the business".
 *
 * Such routes (availability, timesheets) call getAuthUser() rather than
 * requirePermission(), because there is no one to refuse. That also meant an
 * add-on never reached them: Staff + "Head Chef" opened the roster and every
 * availability request came back 403, because the route saw only 'employee'.
 * This applies the same rule requirePermission does — on an add-on page, with
 * a grant covering `mod`, the caller is served as a custom user — and returns
 * the plain user in every other case, so nobody without add-ons is affected.
 */
export async function getScopedAuthUser(mod: ModuleKey, need: AccessNeed): Promise<AuthUser | null> {
    const authUser = await getAuthUser();
    if (!authUser) return null;
    if (!isAddOnBaseRole(authUser.role) || !hasAnyGrant(authUser.permissions)) return authUser;
    // The base role is always admitted here, so authoriseWithAddOns only ever
    // chooses between the base view and the add-on view — it cannot refuse.
    return authoriseWithAddOns(authUser, [mod], need, [authUser.role]);
}

/**
 * @param mod           the module this route belongs to
 * @param need          'read' for GET, 'write' for anything mutating, and
 *                      'delete' for an HTTP DELETE. The last is what separates
 *                      the 'edit' level (add and change) from 'write' (which
 *                      also destroys) — a DELETE handler asking for 'write'
 *                      would let an add-and-edit role delete.
 * @param fallbackRoles the built-in roles allowed, exactly as passed to
 *                      requireRole() today. Non-custom roles are checked
 *                      against this, plus any add-on roles they hold.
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
    return requireAnyPermission([mod], need, ...fallbackRoles);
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
        // hasApiAccess, not hasAccess: a granted module's supporting endpoints
        // have to work, or the module itself does not. See impliedReadModules.
        // It widens READ only, and never for an ownerOnly module.
        return mods.some((mod) => hasApiAccess(authUser.permissions, mod, need)) ? authUser : null;
    }

    if (isAddOnBaseRole(authUser.role) && hasAnyGrant(authUser.permissions)) {
        return authoriseWithAddOns(authUser, mods, need, fallbackRoles);
    }

    return fallbackRoles.includes(authUser.role) ? authUser : null;
}
