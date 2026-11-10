import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requirePermission } from '@/lib/permissions';
import { errorResponse } from '@/lib/api-helpers';
import { toResponse } from '@/lib/action-result';
import { decideAttendanceEditRequest } from '@/lib/attendance-actions';

/**
 * PUT /api/attendance/requests/[id]
 * 
 * Approve or Reject an attendance edit request
 * Access: Owner, Manager
 *
 * The rules live in lib/attendance-actions.ts, shared with the owner's
 * WhatsApp assistant.
 */
export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    try {
        const authUser = await requirePermission('attendance', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const body = await request.json();
        const supabase = await createClient();
        return toResponse(await decideAttendanceEditRequest(supabase, authUser, id, {
            status: body.status, // 'approved' or 'rejected'
            manager_note: body.manager_note,
        }));
    } catch (err) {
        console.error('Process edit request error:', err);
        return errorResponse('Internal server error', 500);
    }
}
