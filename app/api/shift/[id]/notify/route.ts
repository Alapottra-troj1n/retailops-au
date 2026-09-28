import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { notifyShiftPublished } from '@/lib/notifications';
import { ROSTER_CHECK_FAILED_MESSAGE } from '@/lib/leave-logic';
import { loadBusinessRoster, ROSTER_LOCKED_MESSAGE, screenForPublish, syncRosterStatus } from '@/lib/roster-guards';

/*
 * Publishing is roster work: it needs 'roster' (ROSTER_AUDIT.md 1.2). "My
 * Shifts" used to be accepted here and could publish anyone's shift.
 */

interface RouteParams {
    params: Promise<{ id: string }>;
}

/**
 * POST /api/shift/[id]/notify
 *
 * Publish a single shift and notify the assigned employee.
 * Refused (409) when the employee is on approved leave that day or no longer
 * active, or the roster is locked — the same rules as every publish path.
 * Access: Owner, Manager, Roster write
 */
export async function POST(request: NextRequest, { params }: RouteParams) {
    try {
        const authUser = await requirePermission('roster', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const supabase = await createClient();

        // 1. Get the shift
        const { data: shift, error: findError } = await supabase
            .from('Shift')
            .select('*')
            .eq('shift_id', id)
            .eq('business_id', authUser.business_id)
            .single();

        if (findError || !shift) return errorResponse('Shift not found', 404);

        if (shift.roster_id) {
            const roster = await loadBusinessRoster(supabase, authUser.business_id, shift.roster_id);
            if (roster?.status === 'locked') return errorResponse(ROSTER_LOCKED_MESSAGE, 409);
        }

        try {
            const { refused } = await screenForPublish(supabase, authUser.business_id, [shift]);
            if (refused.length > 0) return errorResponse(`Cannot publish: ${refused[0].reason}.`, 409);
        } catch (checkErr) {
            console.error('Publish check failed:', checkErr);
            return errorResponse(ROSTER_CHECK_FAILED_MESSAGE, 503);
        }

        // 2. Mark shift as published
        const { data: updated, error: updateError } = await supabase
            .from('Shift')
            .update({
                shift_status: 'published',
                updated_at: new Date().toISOString(),
            })
            .eq('shift_id', id)
            .eq('business_id', authUser.business_id)
            .select()
            .single();

        if (updateError) return errorResponse(updateError.message, 400);

        // A roster holding a published shift is published (4.2).
        await syncRosterStatus(supabase, authUser.business_id, [shift.roster_id], {
            publishedNow: shift.shift_status !== 'published',
        });

        // 3. Send the notification to the employee (non-blocking)
        if (shift.employee_id) {
            await notifyShiftPublished(id).catch(err =>
                console.error(`[Notify] shift publish email failed for ${id}:`, err)
            );
        }

        return successResponse(updated, 'Shift published and employee notified');
    } catch (err) {
        console.error('Notify shift error:', err);
        return errorResponse('Internal server error', 500);
    }
}
