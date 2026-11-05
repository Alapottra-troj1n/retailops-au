import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getBusinessTimezone } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { businessToday } from '@/lib/business-time';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { logAudit } from '@/lib/audit';
import { isValidDate, mirrorSignoff } from '@/lib/training-engine';

/**
 * PATCH /api/training/assignments/[id]
 *
 *   { action: 'sign_off' }            manager confirms a completed item (PDF §5.2)
 *   { action: 'undo_sign_off' }
 *   { action: 'set_due_date', due_date: 'YYYY-MM-DD' | null }
 *
 * Access: Owner, Manager, Supervisor (PDF §4: "sign off completion if
 * authorised"), or "Training: Add & edit" on a custom role. Nobody signs off
 * their own training.
 */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    try {
        const authUser = await requirePermission('training', 'write', 'owner', 'manager', 'supervisor');
        if (!authUser) return errorResponse('Unauthorized', 401);
        const { id } = await params;

        const body = await request.json().catch(() => ({}));
        const db = createAdminClient();
        const bid = authUser.business_id;

        const { data: before } = await db
            .from('TrainingAssignment')
            .select('*')
            .eq('assignment_id', id)
            .eq('business_id', bid)
            .maybeSingle();
        if (!before) return errorResponse('Assignment not found.', 404);

        let update: Record<string, unknown>;
        let reason: string;

        switch (body.action) {
            case 'sign_off':
                if (before.status !== 'completed') return errorResponse('Only completed training can be signed off.', 400);
                if (before.signed_off_at) return errorResponse('This is already signed off.', 409);
                if (authUser.employee_id && authUser.employee_id === before.employee_id) {
                    return errorResponse('You cannot sign off your own training.', 403);
                }
                update = { signed_off_by: authUser.user_id, signed_off_at: new Date().toISOString() };
                reason = 'Training signed off';
                break;
            case 'undo_sign_off':
                if (!before.signed_off_at) return errorResponse('This is not signed off.', 400);
                update = { signed_off_by: null, signed_off_at: null };
                reason = 'Training sign-off removed';
                break;
            case 'set_due_date': {
                const due = body.due_date;
                if (due !== null && due !== '' && !isValidDate(due)) return errorResponse('Pick a valid due date.', 400);
                if (due && due < businessToday(await getBusinessTimezone(bid))) return errorResponse('The due date cannot be in the past.', 400);
                update = { due_date: due || null };
                reason = due ? `Training due date set to ${due}` : 'Training due date removed';
                break;
            }
            default:
                return errorResponse('Unknown action.', 400);
        }

        const { data, error } = await db
            .from('TrainingAssignment')
            .update(update)
            .eq('assignment_id', id)
            .eq('business_id', bid)
            .select('*')
            .single();
        if (error) return errorResponse(error.message, 400);

        // Keep the completion history (migration 055) in step with the sign-off.
        if (body.action === 'sign_off' || body.action === 'undo_sign_off') {
            await mirrorSignoff(db, bid, id, before.completed_at, data.signed_off_by, data.signed_off_at);
        }

        await logAudit({
            businessId: bid,
            tableName: 'TrainingAssignment',
            recordId: id,
            action: 'UPDATE',
            changedBy: authUser.user_id,
            beforeValue: before,
            afterValue: data,
            reason,
        });

        return successResponse(data, reason);
    } catch (err) {
        console.error('[training/assignments PATCH]', err);
        return errorResponse('Could not update the assignment.', 500);
    }
}

/**
 * DELETE /api/training/assignments/[id]
 * Un-assign. Refused once completed — that row is the proof of training.
 * Access: Owner, Manager, Supervisor, or "Training: Full access" on a custom role.
 */
export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    try {
        const authUser = await requirePermission('training', 'delete', 'owner', 'manager', 'supervisor');
        if (!authUser) return errorResponse('Unauthorized', 401);
        const { id } = await params;

        const db = createAdminClient();
        const { data: before } = await db
            .from('TrainingAssignment')
            .select('*')
            .eq('assignment_id', id)
            .eq('business_id', authUser.business_id)
            .maybeSingle();
        if (!before) return errorResponse('Assignment not found.', 404);
        if (before.status === 'completed') {
            return errorResponse('Completed training cannot be removed — it is the record that they were trained.', 409);
        }

        const { error } = await db.from('TrainingAssignment').delete().eq('assignment_id', id).eq('business_id', authUser.business_id);
        if (error) return errorResponse(error.message, 400);

        await logAudit({
            businessId: authUser.business_id,
            tableName: 'TrainingAssignment',
            recordId: id,
            action: 'DELETE',
            changedBy: authUser.user_id,
            beforeValue: before,
            reason: 'Training un-assigned',
        });

        return successResponse({ assignment_id: id }, 'Training un-assigned');
    } catch (err) {
        console.error('[training/assignments DELETE]', err);
        return errorResponse('Could not remove the assignment.', 500);
    }
}
