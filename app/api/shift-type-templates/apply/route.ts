import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse, validateRequiredFields } from '@/lib/api-helpers';
import { findUpcomingShiftIdsOfType, resyncShiftTasks } from '@/lib/checklist-engine';

/**
 * POST /api/shift-type-templates/apply
 *
 * Applies a shift type's current default templates to its upcoming shifts.
 * Assigning or removing a template only changes the mapping; the Checklists
 * page calls this after the owner confirms "Update N upcoming shifts?".
 *
 * Only pending template tasks are added or removed. Ticked tasks, hand-typed
 * tasks, templates attached to a single shift by hand, and shifts that have
 * already started are left alone.
 *
 * Body: { "shift_type": "morning" }
 * Access: Owner, Manager (same as changing the mapping)
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requirePermission('roster', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json();
        const validationError = validateRequiredFields(body, ['shift_type']);
        if (validationError) return errorResponse(validationError, 400);

        const supabase = await createClient();
        const shiftIds = await findUpcomingShiftIdsOfType(authUser.business_id, String(body.shift_type), supabase);
        const result = await resyncShiftTasks(shiftIds, authUser.business_id, supabase);

        return successResponse(
            {
                shifts: shiftIds.length,
                added: result.added,
                removed: result.removed,
                skipped_started: result.skippedStarted.length,
            },
            `Updated ${shiftIds.length} upcoming shift(s): ${result.added} task(s) added, ${result.removed} removed.`
        );
    } catch (err) {
        console.error('Apply shift type templates error:', err);
        return errorResponse('Internal server error', 500);
    }
}
