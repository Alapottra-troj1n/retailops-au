import { cache } from 'react';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { unstable_cache } from 'next/cache';
import { UserRole, PermissionMap } from '@/types/database';
import { readAuthClaims, authClaimsUpdate } from '@/lib/auth-claims';
import { getImpersonationSession } from './impersonation';
import { canHoldCustomRoles } from '@/lib/permissions/modules';
import { resolveRoleClaims, EMPTY_ROLE_CLAIMS, type RoleClaims } from '@/lib/permissions/resolve-roles';

export interface AuthUser {
    user_id: string;
    email: string;
    role: UserRole | 'employee';
    /**
     * The person's real built-in role, set only when requirePermission() is
     * serving a manager, supervisor or employee THROUGH one of their add-on
     * roles — `role` then reads 'custom' for that one request. See
     * asAddOnUser in lib/permissions/index.ts.
     */
    base_role?: UserRole | 'employee';
    business_id: string;
    first_name: string;
    last_name: string;
    employee_id?: string;
    /** True if owner granted this manager access to Liquor Key Items ordering */
    can_order_liquor: boolean;
    /** The PRIMARY custom role this user holds, if any. */
    custom_role_id?: string;
    /** Every custom role held, primary first (migration 038). */
    custom_role_ids?: string[];
    /** The primary role's owner-supplied name, e.g. "Head Chef". Display only. */
    role_name?: string;
    role_names?: string[];
    /**
     * The primary role's URL segment, e.g. "head-chef" — for a custom-only
     * person. See lib/permissions slugPathFor.
     */
    role_slug?: string;
    /**
     * Module access matrix, merged across every custom role held. For a 'custom'
     * user it is all they may do. For a manager, supervisor or employee it is
     * what their add-on roles grant ON TOP of their built-in role. Undefined for
     * the owner and for built-in users with no add-ons, who are decided by
     * requireRole()'s allow-lists alone.
     */
    permissions?: PermissionMap;
}

/** Spread the resolved role claims onto an AuthUser. */
function roleFieldsFor(claims: RoleClaims): Pick<
    AuthUser,
    'custom_role_id' | 'custom_role_ids' | 'role_name' | 'role_names' | 'role_slug' | 'permissions'
> {
    return {
        custom_role_id: claims.custom_role_id ?? undefined,
        custom_role_ids: claims.custom_role_ids,
        role_name: claims.role_name ?? undefined,
        role_names: claims.role_names,
        role_slug: claims.role_slug ?? undefined,
        permissions: claims.permissions ?? undefined,
    };
}

/**
 * Is the cached claims blob complete enough to serve without a DB read?
 *
 * A person who may hold custom roles is servable only once the role claims are
 * actually in it — other writers touch this metadata without them (the login
 * route merges just `role`), and a blob written before migration 038 has no
 * `custom_role_ids`. Key PRESENCE, not truthiness: an empty list and a null
 * slug are real answers, and demanding a value would re-read forever.
 */
export function claimsHaveRoles(meta: Record<string, unknown> | null | undefined): boolean {
    if (!meta) return false;
    if (!canHoldCustomRoles(meta.role)) return true;
    return 'permissions' in meta && 'role_slug' in meta && 'custom_role_ids' in meta;
}

/** Columns every deployment's "User" table has. */
const BASE_USER_COLUMNS = ['user_id', 'role', 'business_id', 'first_name', 'last_name'];

/**
 * Columns that may or may not exist, depending on the database.
 *
 * `can_order_liquor` was added to the app without a migration and is absent
 * here; `custom_role_id` arrives with migration 027; `email` lives on Employee
 * rather than User in this schema but is selected by some callers. Selecting a
 * missing column fails the WHOLE select, and a null user row silently demotes
 * the person to 'employee' — so reading a User row has always needed a retry.
 */
const OPTIONAL_USER_COLUMNS = ['can_order_liquor', 'custom_role_id', 'email'];

/**
 * Read a "User" row through whichever columns this database actually has.
 *
 * Degrades ONE COLUMN AT A TIME, dropping only the column PostgREST named.
 *
 * WHY THAT MATTERS
 *   A fallback that drops several optional columns together takes down ones the
 *   database really does have. That is precisely how impersonating a
 *   custom-role user came back as a permission-less 'employee': the lookup
 *   asked for can_order_liquor, custom_role_id AND email, and its single retry
 *   dropped the first two while still asking for email — so both attempts
 *   failed, the User row came back null, and the caller fell through to the
 *   Employee table. Every module then read as denied, at every access level.
 */
export async function selectUserRow(
    client: any,
    userId: string,
    opts?: { businessId?: string }
): Promise<{ data: any; error: any }> {
    let columns = [...BASE_USER_COLUMNS, ...OPTIONAL_USER_COLUMNS];
    let res: { data: any; error: any } = { data: null, error: null };

    // At most one pass per optional column, plus the final base-only read.
    for (let attempt = 0; attempt <= OPTIONAL_USER_COLUMNS.length; attempt++) {
        let query = client.from('User').select(columns.join(', ')).eq('user_id', userId);
        if (opts?.businessId) query = query.eq('business_id', opts.businessId);

        res = await query.maybeSingle();
        if (!res.error) return res;

        const message = res.error.message || '';
        const missing = OPTIONAL_USER_COLUMNS.find(
            (col) => columns.includes(col) && message.includes(col)
        );
        // A real failure, not an absent column — report it rather than
        // degrading forever.
        if (!missing) return res;
        columns = columns.filter((col) => col !== missing);
    }

    return res;
}

/**
 * The role claims for a "User" row — every custom role held, merged.
 *
 * Always resolved through the ADMIN client. UserCustomRole and CustomRole sit
 * behind business-isolation RLS keyed on the JWT's own business_id claim, and
 * the cache-miss path runs precisely when that claim may be missing — reading
 * through the user's session then returns no rows, and an empty matrix would be
 * cached as the person's real access.
 */
export async function resolveUserRoleClaims(userRecord: {
    user_id: string;
    role: string;
    business_id: string;
    custom_role_id?: string | null;
}): Promise<RoleClaims> {
    return resolveRoleClaims(createAdminClient(), userRecord);
}

/**
 * Get the currently authenticated user with their role and business_id.
 * Returns null if not authenticated or no role found.
 *
 * Memoised per request. A route handler that calls this and then builds its own
 * client used to authenticate twice, and each call was free to refresh — and
 * rotate — the same refresh token. React's cache() scopes the result to one
 * request, so N callers share one getUser() and one possible rotation. It is
 * never shared across requests: the cache lives in the per-request async store,
 * and outside one (a script, a test) it degrades to calling straight through.
 */
export const getAuthUser = cache(async function getAuthUser(): Promise<AuthUser | null> {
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
            // Through readAuthClaims: app_metadata wins, so a self-assigned
            // user_metadata.role cannot decide who may impersonate.
            const realClaims = readAuthClaims(user);
            let realRole = realClaims.role;
            let realBusinessId = realClaims.business_id;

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
                //
                // Through selectUserRow, not a bespoke select: this used to
                // hand-roll its own two-step fallback, and because that fallback
                // still asked for a column the table does not have, BOTH
                // attempts failed. The row came back null and every impersonated
                // custom role was served as a permission-less 'employee' by the
                // Employee branch below. The business filter is passed through
                // so the same-business guarantee is unchanged.
                const targetRes = await selectUserRow(
                    adminClient,
                    impersonation.target_user_id,
                    { businessId: realBusinessId }
                );

                const targetUser: any = targetRes.data;

                if (targetUser) {
                    const { data: targetEmp } = await adminClient
                        .from('Employee')
                        .select('employee_id')
                        .eq('user_id', impersonation.target_user_id)
                        .maybeSingle();

                    // Impersonation is read-only (the write guard in
                    // lib/supabase/middleware.ts blocks every mutation), but the
                    // owner still needs the target's matrix or every page they
                    // open would render empty.
                    const targetClaims = await resolveRoleClaims(adminClient, targetUser);

                    return {
                        user_id: impersonation.target_user_id,
                        email: targetUser.email || '',
                        role: targetUser.role as UserRole,
                        business_id: targetUser.business_id,
                        first_name: targetUser.first_name,
                        last_name: targetUser.last_name,
                        employee_id: targetEmp?.employee_id,
                        can_order_liquor: targetUser.can_order_liquor ?? false,
                        ...roleFieldsFor(targetClaims),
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
    // The authorisation claims, app_metadata authoritative. user_metadata is
    // client-writable — see lib/auth-claims.ts — so reading it directly here is
    // what let a user promote themselves.
    const meta = readAuthClaims(user);

    // Deactivation has to be enforced HERE, not only at the login route.
    // Soft-deleting an employee writes Employee.status and nothing else, so a
    // manager who was already signed in kept a valid token and every protected
    // route accepted it — /api/auth/login is the one door a deactivated person
    // does not need. `status` is carried in the metadata so the check costs
    // nothing on the hot path; `getUser()` re-reads it from the auth server on
    // every request, so a deactivation takes effect on the caller's next one.
    if (meta?.status === 'inactive') {
        return null;
    }

    // Only servable from cache once the role claims are actually in the
    // metadata — see claimsHaveRoles. Falling through re-reads the roles and
    // repairs the cache.
    if (meta && meta.role && meta.business_id && 'employee_id' in meta && claimsHaveRoles(meta)) {
        return {
            user_id: user.id,
            email: user.email!,
            role: meta.role as UserRole,
            business_id: meta.business_id,
            first_name: meta.first_name || '',
            last_name: meta.last_name || '',
            employee_id: meta.employee_id === 'none' ? undefined : meta.employee_id,
            can_order_liquor: meta.can_order_liquor ?? false,
            // The matrix rides in the metadata so this fast path stays a single
            // auth call with no DB round-trip. It is refreshed by
            // syncUsersWithCustomRole() whenever the owner edits a role, and by
            // syncUserMetadata() whenever someone's roles are reassigned.
            custom_role_id: meta.custom_role_id ?? undefined,
            custom_role_ids: meta.custom_role_ids ?? [],
            role_name: meta.role_name ?? undefined,
            role_names: meta.role_names ?? [],
            role_slug: meta.role_slug ?? undefined,
            permissions: (meta.permissions ?? undefined) as PermissionMap | undefined,
        };
    }

    // 2. Fetch employee and user records safely (cache miss)
    const empPromise = supabase
        .from('Employee')
        .select('employee_id, business_id, first_name, last_name, status')
        .eq('user_id', user.id)
        .maybeSingle();

    const userRes = await selectUserRow(supabase, user.id);

    const userRecord = userRes.data;
    const { data: employeeRecord } = await empPromise;

    // Same refusal on the cache-miss path. Checked against the row rather than
    // the metadata because this branch runs precisely when the metadata is not
    // trustworthy — and it covers a manager, whose User row carries no status.
    if (employeeRecord?.status === 'inactive') {
        return null;
    }

    let authUser: AuthUser | null = null;

    if (userRecord) {
        // Custom roles carry their privileges on separate rows, so this is the
        // one case that needs a second read. It happens on the cache-miss path
        // only — from here the matrix is written into the metadata below and the
        // fast path serves it. A 'custom' user whose roles all fail to resolve
        // gets {} — no access — never an unchecked undefined.
        const roleClaims = await resolveUserRoleClaims(userRecord);

        authUser = {
            user_id: user.id,
            email: user.email!,
            role: userRecord.role as UserRole,
            business_id: userRecord.business_id,
            first_name: userRecord.first_name,
            last_name: userRecord.last_name,
            employee_id: employeeRecord?.employee_id,
            can_order_liquor: userRecord.can_order_liquor ?? false,
            ...roleFieldsFor(roleClaims),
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

    // 3. Cache the metadata so the fast path above serves the next request.
    //
    // Written through the ADMIN client, and awaited. It used to be a
    // fire-and-forget supabase.auth.updateUser() on the caller's own session,
    // which had two failure modes that both ended with the user signed out:
    //
    //   - updateUser() resolves its session first, so it could rotate the
    //     refresh token. Un-awaited, it resolved after the response had been
    //     sent, so the rotated token was written to cookies nobody would
    //     receive. The browser kept a token the server had already revoked.
    //   - By the time it landed, the session it was holding could be gone
    //     already, which is what the `403: Session not found` on PUT /user was.
    //
    // admin.updateUserById() touches no session and no cookies, so neither can
    // happen. Existing metadata is spread explicitly rather than trusting the
    // provider's merge semantics — same reason as syncUserMetadata() below.
    if (authUser) {
        try {
            const admin = createAdminClient();
            const { error: metadataError } = await admin.auth.admin.updateUserById(
                user.id,
                authClaimsUpdate({
                    role: authUser.role,
                    business_id: authUser.business_id,
                    first_name: authUser.first_name,
                    last_name: authUser.last_name,
                    employee_id: authUser.employee_id || 'none',
                    can_order_liquor: authUser.can_order_liquor,
                    custom_role_id: authUser.custom_role_id ?? null,
                    // Written even when empty: claimsHaveRoles() checks these
                    // keys are PRESENT, so leaving them out for a plain employee
                    // would send every one of their requests to the database.
                    custom_role_ids: authUser.custom_role_ids ?? [],
                    role_name: authUser.role_name ?? null,
                    role_names: authUser.role_names ?? [],
                    role_slug: authUser.role_slug ?? null,
                    permissions: authUser.permissions ?? null,
                    status: employeeRecord?.status ?? 'active',
                }, user)
            );
            if (metadataError) {
                console.error('[Auth] Metadata cache write failed:', metadataError.message);
            }
        } catch (err: any) {
            // Best-effort: a failed cache write costs a repeat lookup next
            // request, it must never fail the request that is already authorised.
            console.error('[Auth] Metadata cache write failed:', err?.message ?? err);
        }
    }

    return authUser;
});

/**
 * Re-sync a user's cached auth metadata from the authoritative database rows.
 *
 * WHY THIS EXISTS
 *   getAuthUser() short-circuits on `user.user_metadata` (step 1 above) to avoid
 *   a database round-trip per request. That cache had no invalidation path, so
 *   changing someone's role — or revoking `can_order_liquor` — left the OLD
 *   privileges in force until something else happened to rewrite the metadata.
 *
 * CALL THIS after any write that changes:
 *   - User.role
 *   - User.can_order_liquor
 *   - User.business_id / Employee.business_id
 *   - the Employee ↔ auth user link
 *
 * Reads through the admin client so it is unaffected by the caller's own
 * privileges. Best-effort: it logs and returns false rather than throwing, so a
 * sync failure cannot roll back an already-committed privilege change — but the
 * caller should surface that, because a false return means the user keeps their
 * old access until their metadata is next rewritten.
 */
export async function syncUserMetadata(userId: string): Promise<boolean> {
    try {
        const admin = createAdminClient();

        const { data: existing, error: getErr } = await admin.auth.admin.getUserById(userId);
        if (getErr || !existing?.user) {
            console.error(`[Auth] syncUserMetadata: no auth user ${userId}:`, getErr?.message);
            return false;
        }

        const userRes = await selectUserRow(admin, userId);

        const { data: employeeRecord } = await admin
            .from('Employee')
            .select('employee_id, business_id, first_name, last_name, status')
            .eq('user_id', userId)
            .maybeSingle();

        const userRecord: any = userRes.data;

        let next: Record<string, any> | null = null;
        if (userRecord) {
            // Same rule as getAuthUser: a 'custom' user whose roles no longer
            // resolve gets an empty matrix, not a missing one.
            const roleClaims = await resolveRoleClaims(admin, userRecord);

            next = {
                role: userRecord.role,
                business_id: userRecord.business_id,
                first_name: userRecord.first_name,
                last_name: userRecord.last_name,
                employee_id: employeeRecord?.employee_id || 'none',
                can_order_liquor: userRecord.can_order_liquor ?? false,
                ...roleClaims,
                // A manager's User row has no status; theirs lives on the
                // Employee row, which is what deactivation writes.
                status: employeeRecord?.status ?? 'active',
            };
        } else if (employeeRecord) {
            // Demoted out of the User table — they are a plain employee again.
            next = {
                role: 'employee',
                business_id: employeeRecord.business_id,
                first_name: employeeRecord.first_name ?? '',
                last_name: employeeRecord.last_name ?? '',
                employee_id: employeeRecord.employee_id,
                can_order_liquor: false,
                ...EMPTY_ROLE_CLAIMS,
                status: employeeRecord.status ?? 'active',
            };
        }

        if (!next) {
            console.warn(`[Auth] syncUserMetadata: ${userId} has neither a User nor an Employee row.`);
            return false;
        }

        // Merge explicitly rather than trusting the provider's merge semantics —
        // dropping an unrelated metadata key here would be a silent regression.
        const { error: updErr } = await admin.auth.admin.updateUserById(
            userId,
            authClaimsUpdate(next, existing.user)
        );

        if (updErr) {
            console.error(`[Auth] syncUserMetadata: failed writing metadata for ${userId}:`, updErr.message);
            return false;
        }

        return true;
    } catch (err: any) {
        console.error(`[Auth] syncUserMetadata: unexpected failure for ${userId}:`, err?.message ?? err);
        return false;
    }
}

/**
 * Re-sync every user holding a given custom role.
 *
 * WHY THIS EXISTS SEPARATELY FROM syncUserMetadata
 *   Editing a custom role's matrix changes privileges for EVERY user holding it,
 *   not for one user. syncUserMetadata(userId) is the wrong shape for that: the
 *   owner revokes `roster` from "Head Chef" and, without this, all three head
 *   chefs keep the roster in their cached metadata until something else happens
 *   to rewrite it. Revoking access that does not actually revoke is the worst
 *   failure this feature can have.
 *
 * CALL THIS after any write to CustomRole.permissions, .is_active or .name.
 *
 * Best-effort, like syncUserMetadata: returns counts rather than throwing, so a
 * sync failure cannot roll back an already-committed permission change. A
 * non-zero `failed` means those users keep their old access — surface it.
 */
export async function syncUsersWithCustomRole(
    roleId: string
): Promise<{ total: number; synced: number; failed: number }> {
    try {
        const admin = createAdminClient();

        // Holders come from UserCustomRole — EVERY person holding this role,
        // including those for whom it is a second role or an add-on on top of
        // manager/staff. Reading User.custom_role_id would find only the people
        // for whom it is primary, and revoking a module from anyone else's
        // add-on would silently not revoke.
        //
        // User.custom_role_id is unioned in as well: on a database not yet on
        // migration 038 it is the only record there is.
        const [joinRes, legacyRes] = await Promise.all([
            admin.from('UserCustomRole').select('user_id').eq('role_id', roleId),
            admin.from('User').select('user_id').eq('custom_role_id', roleId),
        ]);

        if (joinRes.error && legacyRes.error) {
            console.error(`[Auth] syncUsersWithCustomRole: lookup failed for ${roleId}:`, joinRes.error.message);
            return { total: 0, synced: 0, failed: 0 };
        }

        const ids: string[] = Array.from(
            new Set([...(joinRes.data ?? []), ...(legacyRes.data ?? [])].map((h: any) => h.user_id as string))
        );
        if (ids.length === 0) return { total: 0, synced: 0, failed: 0 };

        const results = await Promise.all(ids.map((id) => syncUserMetadata(id)));
        const synced = results.filter(Boolean).length;

        return { total: ids.length, synced, failed: ids.length - synced };
    } catch (err: any) {
        console.error(`[Auth] syncUsersWithCustomRole: unexpected failure for ${roleId}:`, err?.message ?? err);
        return { total: 0, synced: 0, failed: 0 };
    }
}

/**
 * Check if the authenticated user has one of the required roles.
 * Returns the AuthUser if authorized, null otherwise.
 *
 * NOTE: a user whose role is 'custom' matches none of the four built-in roles,
 * so this denies them by default. That is intentional — a route that should be
 * reachable by a custom role must opt in via requirePermission() in
 * lib/permissions, which names the module and level it needs.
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
async function readBusinessTimezone(businessId: string): Promise<string> {
    const supabase = createAdminClient();
    const { data } = await supabase
        .from('Business')
        .select('timezone')
        .eq('business_id', businessId)
        .single();
    return data?.timezone || 'Australia/Sydney';
}

const cachedBusinessTimezone = unstable_cache(
    readBusinessTimezone,
    ['business-timezone'],
    { revalidate: 3600 } // 1 hour cache
);

/**
 * unstable_cache needs Next's request-scoped cache. Code that runs outside one
 * — the WhatsApp assistant's work after the webhook has answered, scripts,
 * tests — gets an "incrementalCache missing" invariant instead of a timezone,
 * so it reads the row directly.
 */
export async function getBusinessTimezone(businessId: string): Promise<string> {
    try {
        return await cachedBusinessTimezone(businessId);
    } catch (err) {
        if (err instanceof Error && /incrementalCache missing/i.test(err.message)) {
            return readBusinessTimezone(businessId);
        }
        throw err;
    }
}

