import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requirePermission } from '@/lib/permissions';
import { errorResponse, successResponse } from '@/lib/api-helpers';
import { notifyShiftPublished } from '@/lib/notifications';
import { ROSTER_CHECK_FAILED_MESSAGE } from '@/lib/leave-logic';
import { ROSTER_LOCKED_MESSAGE, screenForPublish, syncRosterStatus } from '@/lib/roster-guards';

type RouteParams = { params: Promise<{ id: string }> };

/**
 * POST /api/rosters/[id]/publish
 * Publishes all draft shifts within a roster and updates roster status.
 *
 * Only the shifts THIS action publishes are notified (4.5): it used to
 * re-notify everything created or touched since the first publish on every
 * click. Notifications go through the same in-app helper as every other
 * publish path (notifyShiftPublished), so a roster publish no longer emails
 * while a single or bulk publish does not.
 *
 * A draft whose employee is on approved leave that day, or no longer active,
 * is NOT published and is reported back (3.2). A locked roster is refused
 * (409). published_at is stamped on every publish.
 *
 * Response: { message, publishedCount, notifiedCount, refused: [{ shift_id, reason }] }
 */
export async function POST(request: NextRequest, { params }: RouteParams) {
    try {
        const authUser = await requirePermission('roster', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const supabase = await createClient();

        // 1. Check roster exists
        const { data: roster, error: findError } = await supabase
            .from('Roster')
            .select('*')
            .eq('roster_id', id)
            .eq('business_id', authUser.business_id)
            .single();

        if (findError || !roster) return errorResponse('Roster not found', 404);
        if (roster.status === 'locked') return errorResponse(ROSTER_LOCKED_MESSAGE, 409);

        // 2. The drafts this publish is about
        const { data: drafts, error: draftsError } = await supabase
            .from('Shift')
            .select('shift_id, employee_id, shift_date, start_time, end_time')
            .eq('roster_id', id)
            .eq('business_id', authUser.business_id)
            .eq('shift_status', 'draft');
        if (draftsError) return errorResponse(draftsError.message, 400);

        let screened;
        try {
            screened = await screenForPublish(supabase, authUser.business_id, drafts ?? []);
        } catch (checkErr) {
            console.error('Roster publish check failed:', checkErr);
            return errorResponse(ROSTER_CHECK_FAILED_MESSAGE, 503);
        }
        const toPublish = screened.publishable;

        // 3. Publish them
        if (toPublish.length > 0) {
            const { error: shiftUpdateError } = await supabase
                .from('Shift')
                .update({ shift_status: 'published', updated_at: new Date().toISOString() })
                .eq('business_id', authUser.business_id)
                .in('shift_id', toPublish.map(s => s.shift_id));
            if (shiftUpdateError) return errorResponse(shiftUpdateError.message, 400);
        }

        // 4. Roster status follows its shifts; published_at = this publish.
        await syncRosterStatus(supabase, authUser.business_id, [id], { publishedNow: toPublish.length > 0 });

        // 5. Notify only the people whose shifts were published just now
        const assigned = toPublish.filter(s => s.employee_id);
        await Promise.allSettled(
            assigned.map(s =>
                notifyShiftPublished(s.shift_id).catch((err: Error) =>
                    console.error(`[Notify] roster publish notification failed for ${s.shift_id}:`, err)
                )
            )
        );

        const refused = screened.refused;
        return successResponse({
            message: refused.length > 0
                ? `${toPublish.length} shift(s) published; ${refused.length} not published: ${refused.map(r => r.reason).join('; ')}`
                : 'Roster and all shifts published successfully',
            publishedCount: toPublish.length,
            notifiedCount: assigned.length,
            refused,
        });
    } catch (error: any) {
        console.error('Error publishing roster:', error);
        return errorResponse(error.message || 'Internal Server Error', 500);
    }
}
