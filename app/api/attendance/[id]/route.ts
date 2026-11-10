import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requirePermission } from '@/lib/permissions';
import { errorResponse } from '@/lib/api-helpers';
import { toResponse } from '@/lib/action-result';
import { deleteAttendanceLog, updateAttendanceLog } from '@/lib/attendance-actions';

/**
 * PATCH /api/attendance/[id]
 * 
 * Update an existing attendance log (Manual Override)
 * Access: Owner, Manager
 *
 * The rules live in lib/attendance-actions.ts, shared with the owner's
 * WhatsApp assistant.
 */
export async function PATCH(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authUser = await requirePermission('attendance', 'write', 'owner', 'manager', 'supervisor');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id: log_id } = await params;
        const body = await request.json();
        const supabase = await createClient();
        return toResponse(await updateAttendanceLog(supabase, authUser, log_id, body));
    } catch (err) {
        console.error('Update attendance error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * DELETE /api/attendance/[id]
 * 
 * Delete an attendance log
 * Access: Owner, Manager
 */
export async function DELETE(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authUser = await requirePermission('attendance', 'delete', 'owner');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id: log_id } = await params;
        const supabase = await createClient();
        return toResponse(await deleteAttendanceLog(supabase, authUser, log_id));
    } catch (err) {
        console.error('Delete attendance error:', err);
        return errorResponse('Internal server error', 500);
    }
}
