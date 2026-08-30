import { errorResponse, successResponse } from '@/lib/api-helpers';
import { requirePermission } from '@/lib/permissions';
import { createAdminClient } from '@/lib/supabase/admin';

/**
 * GET /api/compliance-templates/recipients
 *
 * The people a compliance template may nominate to be alerted when a log fails
 * validation or needs sign-off — owners and managers of this business.
 *
 * Access: Owner, Manager
 *
 * WHY NOT /api/managers
 *   That route is owner-only, so a manager building a template could not read
 *   it, and it returns role='manager' exclusively — omitting the owners, who are
 *   the default recipients today. Both make it the wrong list for this picker.
 */
export async function GET() {
    try {
        const authUser = await requirePermission('compliance', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const supabase = createAdminClient();

        const { data: users, error } = await supabase
            .from('User')
            .select('user_id, first_name, last_name, role')
            .eq('business_id', authUser.business_id)
            .in('role', ['owner', 'manager'])
            .order('role', { ascending: true });

        if (error) return errorResponse(error.message, 400);

        const recipients = (users ?? []).map((u: any) => ({
            user_id: u.user_id,
            name: `${u.first_name ?? ''} ${u.last_name ?? ''}`.trim() || 'Unnamed user',
            role: u.role,
        }));

        return successResponse(recipients, `Found ${recipients.length} possible recipient(s)`);
    } catch (err) {
        console.error('List compliance recipients error:', err);
        return errorResponse('Internal server error', 500);
    }
}
