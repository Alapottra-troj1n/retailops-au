import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireAnyPermission, requirePermission } from '@/lib/permissions';
import { errorResponse } from '@/lib/api-helpers';
import { toResponse } from '@/lib/action-result';
import { removeShiftTask, updateShiftTask } from '@/lib/shift-task-actions';

/*
 * A shift's task list belongs to TASK MANAGEMENT, not to the roster.
 *
 * Rostering someone and deciding what they must do on that shift are two
 * different jobs, and an owner grants them separately: "Roster: Full access"
 * publishes and staffs the roster, and adding tasks to a shift needs Task
 * Management on top. 'shifts' stays alongside it on the PATCH only, because
 * this is also how a person works through the checklist on their OWN shift —
 * and only their own, while it is on (ROSTER_AUDIT.md 1.3, 9.6). Removing a
 * task needs Task Management.
 */
/**
 * PATCH /api/shift/[id]/checklist/[itemId]
 * 
 * Update a shift checklist item status or metadata
 * Access: Owner, Manager, or the Assigned Employee
 *
 * The rules live in lib/shift-task-actions.ts, shared with the owner's
 * WhatsApp assistant.
 */
export async function PATCH(
    request: NextRequest,
    { params }: { params: Promise<{ id: string; itemId: string }> }
) {
    try {
        const authUser = await requireAnyPermission(['checklists', 'shifts'], 'write', 'owner', 'manager', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id, itemId } = await params;
        const body = await request.json();
        const supabase = await createClient();
        return toResponse(await updateShiftTask(supabase, authUser, id, itemId, body));
    } catch (err) {
        console.error('Update shift task error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * DELETE /api/shift/[id]/checklist/[itemId]
 * 
 * Remove an item from a shift's checklist
 * Access: Owner, Manager
 */
export async function DELETE(
    request: NextRequest,
    { params }: { params: Promise<{ id: string; itemId: string }> }
) {
    try {
        const authUser = await requirePermission('checklists', 'delete', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id, itemId } = await params;
        const supabase = await createClient();
        return toResponse(await removeShiftTask(supabase, authUser, id, itemId));
    } catch (err) {
        console.error('Remove shift task error:', err);
        return errorResponse('Internal server error', 500);
    }
}
