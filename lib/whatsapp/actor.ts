import type { SupabaseClient } from '@supabase/supabase-js';
import { selectUserRow, type AuthUser } from '@/lib/auth';
import { resolveRoleClaims } from '@/lib/permissions/resolve-roles';

/**
 * The linked person as an AuthUser, read fresh from the database.
 *
 * A WhatsApp message carries no session, so getAuthUser() cannot be used.
 * This reads the same rows syncUserMetadata() does — User, Employee and the
 * custom roles — on every message, so a role change or a deactivation takes
 * effect on the very next message rather than whenever a cache expires.
 *
 * Returns null for anyone who is deactivated, has moved business, or no
 * longer exists: the caller treats that exactly like an unlinked number.
 */
export async function loadActor(
    admin: SupabaseClient,
    link: { user_id: string; business_id: string }
): Promise<AuthUser | null> {
    const [userRes, empRes] = await Promise.all([
        selectUserRow(admin, link.user_id),
        admin
            .from('Employee')
            .select('employee_id, business_id, first_name, last_name, email, status')
            .eq('user_id', link.user_id)
            .maybeSingle(),
    ]);

    const userRecord: any = userRes.data;
    const employee: any = empRes.data;

    if (employee?.status === 'inactive') return null;

    if (userRecord) {
        if (userRecord.business_id !== link.business_id) return null;
        const claims = await resolveRoleClaims(admin, userRecord);
        return {
            user_id: link.user_id,
            email: userRecord.email || employee?.email || '',
            role: userRecord.role,
            business_id: userRecord.business_id,
            first_name: userRecord.first_name || employee?.first_name || '',
            last_name: userRecord.last_name || employee?.last_name || '',
            employee_id: employee?.employee_id,
            can_order_liquor: userRecord.can_order_liquor ?? false,
            custom_role_id: claims.custom_role_id ?? undefined,
            custom_role_ids: claims.custom_role_ids,
            role_name: claims.role_name ?? undefined,
            role_names: claims.role_names,
            role_slug: claims.role_slug ?? undefined,
            permissions: claims.permissions ?? undefined,
        };
    }

    if (employee) {
        if (employee.business_id !== link.business_id) return null;
        return {
            user_id: link.user_id,
            email: employee.email || '',
            role: 'employee',
            business_id: employee.business_id,
            first_name: employee.first_name || '',
            last_name: employee.last_name || '',
            employee_id: employee.employee_id,
            can_order_liquor: false,
        };
    }

    return null;
}
