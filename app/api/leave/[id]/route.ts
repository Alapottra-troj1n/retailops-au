import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getAuthUser } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { errorResponse } from '@/lib/api-helpers';
import { toResponse } from '@/lib/action-result';
import { decideLeave, deleteLeave } from '@/lib/leave-actions';

/**
 * The rules for both handlers live in lib/leave-actions.ts, shared with the
 * owner's WhatsApp assistant. These handlers only authenticate and translate.
 */

/**
 * PUT /api/leave/[id]
 * 
 * Update leave status (Approve/Reject)
 * Access: Owner, Manager
 * 
 * Body:
 * {
 *   "status": "approved" | "rejected" | "cancelled",
 *   "rejection_reason": "string" (optional),
 *   "manager_note": "string" (optional),
 *   "acknowledge_shift_conflicts": boolean (optional)
 * }
 */
export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    try {
        const { id } = await params;
        const authUser = await requirePermission('leave', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json();
        const supabase = await createClient();
        return toResponse(await decideLeave(supabase, authUser, id, {
            status: body.status,
            rejection_reason: body.rejection_reason,
            manager_note: body.manager_note,
            acknowledge_shift_conflicts: body.acknowledge_shift_conflicts,
        }));
    } catch (err: any) {
        return errorResponse(err.message, 500);
    }
}

/**
 * DELETE /api/leave/[id]
 * 
 * Cancel a leave request
 * Access: Owner, Manager, Employee (if pending)
 */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    try {
        const { id } = await params;
        const authUser = await getAuthUser();
        if (!authUser) return errorResponse('Unauthorized', 401);

        const supabase = await createClient();
        return toResponse(await deleteLeave(supabase, authUser, id));
    } catch (err: any) {
        return errorResponse(err.message, 500);
    }
}
