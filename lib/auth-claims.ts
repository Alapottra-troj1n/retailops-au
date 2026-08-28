import type { PermissionMap } from '@/types/database';

/**
 * Where a user's authorisation claims live, and which copy is believed.
 *
 * THE PROBLEM THIS SOLVES
 *   role, business_id and the custom-role permission matrix were kept in
 *   `user_metadata`. Supabase lets any signed-in user rewrite their own
 *   `user_metadata` — `supabase.auth.updateUser({ data: … })` is a normal,
 *   documented client call — so those claims were attacker-controlled. Since
 *   get_user_role() and get_user_business_id() read them inside RLS policies,
 *   a user could self-assign `role: 'owner'` and read every row in the tenant,
 *   or set `business_id` and read ANOTHER tenant's.
 *
 *   `app_metadata` is writable only by the service role. It is carried in the
 *   JWT exactly like user_metadata, so RLS can read it the same way, and a
 *   client `updateUser({ data })` cannot touch it.
 *
 * THE TRANSITION
 *   Reads merge both, app_metadata LAST so it wins wherever it is populated.
 *   Writes populate BOTH. That makes every deploy order safe:
 *
 *     - a session whose JWT predates the backfill still has its claims in
 *       user_metadata and keeps working;
 *     - the moment app_metadata carries a claim, the user_metadata copy is
 *       ignored, so a forged one is inert;
 *     - rolling the app back does not lock anyone out, because user_metadata is
 *       still being written.
 *
 *   Once every live token has rotated past the backfill (see migration 031),
 *   the user_metadata copy is dead weight and writing it can stop. Until then
 *   it is what keeps existing sessions alive.
 */

/**
 * The claims that decide what someone may do, and therefore the ones that must
 * come from app_metadata. Anything outside this list is presentation data that
 * a user rewriting it can only mislead themselves with.
 */
export const AUTH_CLAIM_KEYS = [
    'role',
    'business_id',
    'employee_id',
    'custom_role_id',
    'role_name',
    'role_slug',
    'permissions',
    'can_order_liquor',
    'status',
    'first_name',
    'last_name',
] as const;

/**
 * The shape both metadata blobs are written with.
 *
 * The known keys are typed so call sites keep their types without casting; the
 * index signature carries the rest (Supabase's own `provider`/`providers`, and
 * any presentation key another writer has added) through a read/merge/write
 * cycle without this file needing to know about them.
 */
export interface AuthClaims {
    role?: string;
    business_id?: string;
    first_name?: string;
    last_name?: string;
    employee_id?: string;
    can_order_liquor?: boolean;
    custom_role_id?: string | null;
    role_name?: string | null;
    role_slug?: string | null;
    permissions?: PermissionMap | null;
    status?: string;
    [key: string]: unknown;
}

interface MetadataCarrier {
    app_metadata?: AuthClaims | null;
    user_metadata?: AuthClaims | null;
}

/**
 * The claims to trust for a user.
 *
 * app_metadata is spread LAST and therefore wins. During the transition a claim
 * missing from app_metadata falls through to the user_metadata copy, which is
 * what keeps pre-backfill sessions working — a fallback that closes on its own
 * as tokens rotate.
 *
 * Note this returns app_metadata's Supabase-owned keys (`provider`,
 * `providers`) too. They are inert here and cheaper to carry than to filter.
 */
export function readAuthClaims(user: MetadataCarrier | null | undefined): AuthClaims {
    if (!user) return {};
    return { ...(user.user_metadata || {}), ...(user.app_metadata || {}) };
}

/**
 * The payload for admin.updateUserById() that stores `next` in both blobs.
 *
 * Existing keys are merged in explicitly rather than relying on the provider's
 * merge semantics — dropping an unrelated key here would be a silent
 * regression, and this runs on the hot auth path.
 *
 * MUST be called with the ADMIN client. A client-side updateUser() cannot write
 * app_metadata, so routing this through a user session would silently write
 * only the copy that is not believed.
 */
export function authClaimsUpdate(
    next: AuthClaims,
    existing: MetadataCarrier | null | undefined
): { app_metadata: AuthClaims; user_metadata: AuthClaims } {
    return {
        app_metadata: { ...(existing?.app_metadata || {}), ...next },
        user_metadata: { ...(existing?.user_metadata || {}), ...next },
    };
}
