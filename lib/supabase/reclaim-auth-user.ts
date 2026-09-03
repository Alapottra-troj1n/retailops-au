import type { SupabaseClient, User } from '@supabase/supabase-js';
import { findAuthUserByEmail } from './find-auth-user';

/**
 * What an email address's auth account looks like from the app's side.
 *
 * WHY THIS EXISTS
 *   Every account-creating route (register, invite, add employee, add manager,
 *   self-join) creates the Supabase auth user FIRST and the profile rows after.
 *   When a later step failed — or the request simply died — the auth user was
 *   left behind with no User row and no Employee row: an account nobody can
 *   sign in with, holding the email hostage.
 *
 *   Such an orphan is not harmless. One left by a failed business registration
 *   still carries `role: 'owner'` in app_metadata. Inviting that email as an
 *   employee then attached the new Employee row to the stale account and
 *   sent a magic link ("direct login") instead of an invitation; the invitee
 *   signed in with an owner claim plus the inviting business's id.
 *
 * WHAT IT DOES
 *   - no auth account for the email             → 'none'      (create freely)
 *   - an account with a User or Employee row     → 'linked'    (refuse: in use)
 *   - an account with neither                    → deleted, 'reclaimed'
 *   - an account with neither that will not go   → 'failed'    (say why)
 *
 * Deleting is safe because an account with neither row has never been able to
 * do anything: /api/auth/login refuses it and getAuthUser() resolves to null.
 * auth.users cascades to identities/sessions; app tables referencing it are
 * SET NULL or would RESTRICT — and RESTRICT means it was not an orphan, which
 * is reported as 'failed' rather than guessed around.
 */
export type ReclaimResult =
    | { status: 'none' }
    | { status: 'reclaimed'; previousUserId: string }
    | { status: 'linked'; user: User; businessId: string | null }
    | { status: 'failed'; user: User; message: string };

export async function reclaimOrphanAuthUser(
    adminClient: SupabaseClient<any, any, any>,
    email: string
): Promise<ReclaimResult> {
    const user = await findAuthUserByEmail(adminClient, email);
    if (!user) return { status: 'none' };

    const [{ data: userRow }, { data: employeeRow }] = await Promise.all([
        adminClient.from('User').select('user_id, business_id').eq('user_id', user.id).maybeSingle(),
        adminClient.from('Employee').select('employee_id, business_id').eq('user_id', user.id).maybeSingle(),
    ]);

    if (userRow?.user_id || employeeRow?.employee_id) {
        return {
            status: 'linked',
            user,
            businessId: userRow?.business_id ?? employeeRow?.business_id ?? null,
        };
    }

    const { error } = await adminClient.auth.admin.deleteUser(user.id);
    if (error) {
        console.error(
            `[reclaim-auth-user] Auth account ${user.id} has no User or Employee row but could not ` +
            `be removed: ${error.message}. Its email stays unusable until it is deleted by hand.`
        );
        return { status: 'failed', user, message: error.message };
    }

    console.warn(
        `[reclaim-auth-user] Removed orphaned auth account ${user.id} (created ${user.created_at}, ` +
        `no User or Employee row) so its email can be used again.`
    );
    return { status: 'reclaimed', previousUserId: user.id };
}

/** The refusal for an email whose account is genuinely in use. */
export const ACCOUNT_IN_USE = 'An account with this email address already exists.';

/** What to tell the caller when an orphan was found but could not be removed. */
export function describeReclaimFailure(result: Extract<ReclaimResult, { status: 'failed' }>): string {
    return (
        'An earlier, incomplete account exists for this email address and could not be removed ' +
        `(${result.message}). Please contact support.`
    );
}
