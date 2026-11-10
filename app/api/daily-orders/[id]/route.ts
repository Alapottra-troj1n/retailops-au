import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requirePermission } from '@/lib/permissions';
import { errorResponse } from '@/lib/api-helpers';
import { toResponse } from '@/lib/action-result';
import { deleteDailyOrderTask, updateDailyOrderTask } from '@/lib/daily-order-actions';

/**
 * PATCH /api/daily-orders/[id]
 * Update a single DailyOrderTask — current stock, final qty, order status.
 * Handles both existing and virtual IDs (via upsert).
 * Access: Owner, Manager, Clocked-in Employee (editing today's date)
 *
 * The rules live in lib/daily-order-actions.ts, shared with the owner's
 * WhatsApp assistant.
 */
export async function PATCH(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authUser = await requirePermission('orders', 'write', 'owner', 'manager', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const body = await request.json();
        const supabase = await createClient();
        return toResponse(await updateDailyOrderTask(supabase, authUser, id, body));
    } catch (err) {
        console.error('[daily-orders/:id PATCH]', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * DELETE /api/daily-orders/[id]
 * Delete a single DailyOrderTask.
 * Access: Owner, Manager
 */
export async function DELETE(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authUser = await requirePermission('orders', 'delete', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const supabase = await createClient();
        return toResponse(await deleteDailyOrderTask(supabase, authUser, id));
    } catch (err) {
        console.error('[daily-orders/:id DELETE]', err);
        return errorResponse('Internal server error', 500);
    }
}
