/**
 * Resolve the custom roles a person holds into the claims every guard reads.
 *
 * ONE implementation for every resolver. lib/auth.ts (getAuthUser,
 * syncUserMetadata), the login and /auth/me routes, impersonation, and the edge
 * middleware all used to hand-roll their own single-role lookup; with several
 * roles per person a drifted copy is how one surface ends up granting a module
 * another one refuses. This file takes a Supabase client as a parameter and
 * imports nothing server-only, so the edge middleware can use it too.
 *
 * See migration 038 and MULTI_ROLE_PLAN.md for the model.
 */

import type { PermissionMap } from '@/types/database';
import { canHoldCustomRoles, mergePermissions } from './modules';

export interface HeldCustomRole {
    role_id: string;
    name: string;
    slug: string | null;
    permissions: PermissionMap;
    is_primary: boolean;
}

/** The role-derived claims, in the shape they are cached in app_metadata. */
export interface RoleClaims {
    /** The primary role. Mirrors User.custom_role_id. */
    custom_role_id: string | null;
    /** Every role held, primary first. */
    custom_role_ids: string[];
    /** The primary role's name — what the UI calls this person. */
    role_name: string | null;
    role_names: string[];
    /**
     * The primary role's URL segment. Set ONLY for a custom-only person: a
     * manager or employee with add-ons keeps browsing their own /manager or
     * /employee prefix, and the middleware only rewrites slug URLs for 'custom'.
     */
    role_slug: string | null;
    /**
     * The merged matrix. Always an object for a 'custom' person ({} = nothing
     * resolved = no access, never "unchecked"). null for a built-in person with
     * no add-ons and for the owner, which keeps them on the exact pre-038 path.
     */
    permissions: PermissionMap | null;
}

export const EMPTY_ROLE_CLAIMS: RoleClaims = {
    custom_role_id: null,
    custom_role_ids: [],
    role_name: null,
    role_names: [],
    role_slug: null,
    permissions: null,
};

/**
 * The active roles a person holds in `businessId`, primary first.
 *
 * Soft-deleted roles and roles from another business are dropped here, so they
 * simply stop contributing — they never widen anything. If the primary itself
 * was dropped, the next role becomes the effective primary.
 *
 * `legacyRoleId` is User.custom_role_id. It is read only when UserCustomRole
 * cannot be queried at all (a database not yet on migration 038), so deploying
 * the code first degrades to today's single role instead of locking every
 * custom-role user out.
 */
export async function fetchHeldCustomRoles(
    client: any,
    userId: string,
    businessId: string,
    legacyRoleId?: string | null
): Promise<HeldCustomRole[]> {
    try {
        const { data, error } = await client
            .from('UserCustomRole')
            .select('role_id, is_primary, assigned_at, CustomRole(name, slug, permissions, is_active, business_id)')
            .eq('user_id', userId)
            .eq('business_id', businessId);

        if (error) {
            console.error('[Roles] UserCustomRole lookup failed — is migration 038 applied?', error.message);
            return legacyRoleId ? fetchLegacyRole(client, legacyRoleId, businessId) : [];
        }

        const held: (HeldCustomRole & { assigned_at: string })[] = [];
        for (const row of data ?? []) {
            const role = Array.isArray(row.CustomRole) ? row.CustomRole[0] : row.CustomRole;
            if (!role || !role.is_active || role.business_id !== businessId) continue;
            held.push({
                role_id: row.role_id,
                name: role.name,
                slug: role.slug ?? null,
                permissions: (role.permissions ?? {}) as PermissionMap,
                is_primary: !!row.is_primary,
                assigned_at: row.assigned_at ?? '',
            });
        }

        held.sort((a, b) =>
            a.is_primary !== b.is_primary ? (a.is_primary ? -1 : 1) : a.assigned_at.localeCompare(b.assigned_at)
        );

        return held.map(({ assigned_at: _assignedAt, ...role }, index) => ({ ...role, is_primary: index === 0 }));
    } catch (err: any) {
        console.error('[Roles] fetchHeldCustomRoles failed:', err?.message ?? err);
        return [];
    }
}

async function fetchLegacyRole(client: any, roleId: string, businessId: string): Promise<HeldCustomRole[]> {
    const { data } = await client
        .from('CustomRole')
        .select('role_id, name, slug, permissions, is_active, business_id')
        .eq('role_id', roleId)
        .maybeSingle();

    if (!data || !data.is_active || data.business_id !== businessId) return [];
    return [{
        role_id: data.role_id,
        name: data.name,
        slug: data.slug ?? null,
        permissions: (data.permissions ?? {}) as PermissionMap,
        is_primary: true,
    }];
}

/** Pure: the claims for a base role plus the roles held. Tested directly. */
export function roleClaimsFor(baseRole: string | null | undefined, held: HeldCustomRole[]): RoleClaims {
    if (!canHoldCustomRoles(baseRole)) return { ...EMPTY_ROLE_CLAIMS };

    const primary = held[0];
    const isCustomOnly = baseRole === 'custom';

    return {
        custom_role_id: primary?.role_id ?? null,
        custom_role_ids: held.map((r) => r.role_id),
        role_name: primary?.name ?? null,
        role_names: held.map((r) => r.name),
        role_slug: isCustomOnly ? primary?.slug ?? null : null,
        permissions: isCustomOnly || held.length > 0 ? mergePermissions(held.map((r) => r.permissions)) : null,
    };
}

export interface RoleHolder {
    user_id: string;
    first_name: string;
    last_name: string;
}

/**
 * Who holds each custom role in a business — as primary, as a second role, or
 * as an add-on on top of manager/supervisor/staff. Keyed by role_id.
 *
 * Unions User.custom_role_id so the answer is still right on a database not yet
 * on migration 038. Pass `roleId` to look up a single role.
 */
export async function fetchRoleHolders(
    client: any,
    businessId: string,
    roleId?: string
): Promise<Map<string, RoleHolder[]>> {
    let joinQuery = client
        .from('UserCustomRole')
        .select('role_id, user_id, User(first_name, last_name)')
        .eq('business_id', businessId);
    let legacyQuery = client
        .from('User')
        .select('custom_role_id, user_id, first_name, last_name')
        .eq('business_id', businessId)
        .not('custom_role_id', 'is', null);
    if (roleId) {
        joinQuery = joinQuery.eq('role_id', roleId);
        legacyQuery = legacyQuery.eq('custom_role_id', roleId);
    }

    const [joinRes, legacyRes] = await Promise.all([joinQuery, legacyQuery]);

    const byRole = new Map<string, Map<string, RoleHolder>>();
    const add = (rid: string, holder: RoleHolder) => {
        if (!byRole.has(rid)) byRole.set(rid, new Map());
        byRole.get(rid)!.set(holder.user_id, holder);
    };

    for (const row of joinRes.data ?? []) {
        const u = Array.isArray(row.User) ? row.User[0] : row.User;
        add(row.role_id, { user_id: row.user_id, first_name: u?.first_name ?? '', last_name: u?.last_name ?? '' });
    }
    for (const row of legacyRes.data ?? []) {
        add(roleId ?? row.custom_role_id, { user_id: row.user_id, first_name: row.first_name ?? '', last_name: row.last_name ?? '' });
    }

    return new Map(Array.from(byRole, ([rid, holders]) => [rid, Array.from(holders.values())]));
}

/** Fetch and resolve in one step, for a "User" row. */
export async function resolveRoleClaims(
    client: any,
    userRecord: { user_id: string; role: string; business_id: string; custom_role_id?: string | null }
): Promise<RoleClaims> {
    if (!canHoldCustomRoles(userRecord.role)) return { ...EMPTY_ROLE_CLAIMS };
    const held = await fetchHeldCustomRoles(
        client,
        userRecord.user_id,
        userRecord.business_id,
        userRecord.custom_role_id
    );
    return roleClaimsFor(userRecord.role, held);
}
