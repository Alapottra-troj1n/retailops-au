import { NextRequest } from 'next/server';
import { getAuthUser } from '@/lib/auth';
import { errorResponse } from '@/lib/api-helpers';
import { toResponse } from '@/lib/action-result';
import { actOnSwap } from '@/lib/swap-actions';
import { LeaveConflictCheckError, ROSTER_CHECK_FAILED_MESSAGE } from '@/lib/leave-logic';

interface RouteParams {
    params: Promise<{ id: string }>;
}

/**
 * PUT /api/shifts/swaps/[id]
 *
 * Handle multi-stage swap actions
 * Access: Owner, Manager, Employee (involved)
 *
 * Body:
 * {
 *   "action": "accept" | "decline" | "approve" | "reject" | "cancel",
 *   "manager_note": "string" (optional)
 * }
 *
 * The rules live in lib/swap-actions.ts, shared with the owner's WhatsApp
 * assistant. This handler only authenticates and translates.
 */
export async function PUT(request: NextRequest, { params }: RouteParams) {
    try {
        const authUser = await getAuthUser();
        if (!authUser) return errorResponse('Unauthorized', 401);

        // Employees must have an employee_id linked to their account
        if (authUser.role === 'employee' && !authUser.employee_id) {
            return errorResponse('Valid employee profile required to manage shift swaps.', 401);
        }

        const { id } = await params;
        const body = await request.json();
        return toResponse(await actOnSwap(authUser, id, { action: body.action, manager_note: body.manager_note }));
    } catch (err) {
        if (err instanceof LeaveConflictCheckError) return errorResponse(ROSTER_CHECK_FAILED_MESSAGE, 503);
        console.error('Update swap action error:', err);
        return errorResponse('Internal server error', 500);
    }
}
