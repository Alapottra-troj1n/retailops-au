import { getBusinessTimezone } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { createAdminClient } from '@/lib/supabase/admin';
import { businessToday } from '@/lib/business-time';
import { loadCorrectionPolicy } from '@/lib/past-shift-correction';

/**
 * GET /api/shift/correction-policy
 *
 * Whether the caller may correct shifts that have already happened, and the
 * earliest date they can reach. The roster screen uses it to decide whether
 * to offer "Correct past shift" at all. The shift routes enforce the same
 * rules on every save; this is only so the screen does not offer what would
 * be refused.
 *
 * Access: Owner, Manager, Roster write
 */
export async function GET() {
    try {
        const authUser = await requirePermission('roster', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        // Admin client, scoped to the caller's own business and user_id from
        // their verified claims: a manager cannot read Payroll under RLS, and
        // only its latest period_end is used.
        const today = businessToday(await getBusinessTimezone(authUser.business_id));
        const policy = await loadCorrectionPolicy(createAdminClient(), authUser, today);
        if ('error' in policy) {
            console.error('[CorrectionPolicy] Failed:', policy.error);
            return errorResponse('Could not load the past shift correction settings.', 500);
        }
        return successResponse(policy);
    } catch (err) {
        console.error('Correction policy error:', err);
        return errorResponse('Internal server error', 500);
    }
}
