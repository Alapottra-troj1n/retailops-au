import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { assertBelongsToBusiness } from '@/lib/tenant';
import { logAudit } from '@/lib/audit';
import { keepOwnIds, validateItemInput } from '@/lib/training-engine';

/*
 * Every handler scopes by item_id AND business_id, so an id from another
 * business simply matches nothing.
 */

/**
 * PATCH /api/training/items/[id]
 * Edit a training item. The full item is sent, as on create. Making an item
 * inactive hides it from staff (AC9) without losing anyone's completion.
 * Access: Owner, Manager, or "Training: Add & edit" on a custom role.
 */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    try {
        const authUser = await requirePermission('training', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);
        const { id } = await params;

        const parsed = validateItemInput(await request.json().catch(() => ({})));
        if (!parsed.ok) return errorResponse(parsed.error, 400);
        const input = parsed.value;

        const db = createAdminClient();
        const bid = authUser.business_id;

        const { data: before } = await db.from('TrainingItem').select('*').eq('item_id', id).eq('business_id', bid).maybeSingle();
        if (!before) return errorResponse('Training item not found.', 404);

        if (input.category_id && !(await assertBelongsToBusiness(db, 'TrainingCategory', 'category_id', input.category_id, bid))) {
            return errorResponse('That category does not exist.', 400);
        }
        const custom_role_ids = await keepOwnIds(db, bid, 'CustomRole', 'role_id', input.custom_role_ids);

        const { data, error } = await db
            .from('TrainingItem')
            .update({ ...input, custom_role_ids, updated_at: new Date().toISOString() })
            .eq('item_id', id)
            .eq('business_id', bid)
            .select('*')
            .single();
        if (error) return errorResponse(error.message, 400);

        await logAudit({
            businessId: bid,
            tableName: 'TrainingItem',
            recordId: id,
            action: 'UPDATE',
            changedBy: authUser.user_id,
            beforeValue: before,
            afterValue: data,
            reason: `Training item edited: ${data.title}`,
        });

        return successResponse(data, 'Training item saved');
    } catch (err) {
        console.error('[training/items PATCH]', err);
        return errorResponse('Could not save the training item.', 500);
    }
}

/**
 * DELETE /api/training/items/[id]
 * Remove a training item. Refused once anyone has completed it — that
 * completion is the proof they were trained — so the item should be made
 * inactive instead.
 * Access: Owner, Manager, or "Training: Full access" on a custom role.
 */
export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    try {
        const authUser = await requirePermission('training', 'delete', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);
        const { id } = await params;

        const db = createAdminClient();
        const bid = authUser.business_id;

        const { data: before } = await db.from('TrainingItem').select('*').eq('item_id', id).eq('business_id', bid).maybeSingle();
        if (!before) return errorResponse('Training item not found.', 404);

        const { count, error: countError } = await db
            .from('TrainingAssignment')
            .select('assignment_id', { count: 'exact', head: true })
            .eq('business_id', bid)
            .eq('item_id', id)
            .eq('status', 'completed');
        if (countError) return errorResponse(countError.message, 400);
        if ((count ?? 0) > 0) {
            return errorResponse(
                `${count} ${count === 1 ? 'person has' : 'people have'} completed this training. Make it inactive instead, so their records are kept.`,
                409
            );
        }

        const { error } = await db.from('TrainingItem').delete().eq('item_id', id).eq('business_id', bid);
        if (error) return errorResponse(error.message, 400);

        await logAudit({
            businessId: bid,
            tableName: 'TrainingItem',
            recordId: id,
            action: 'DELETE',
            changedBy: authUser.user_id,
            beforeValue: before,
            reason: `Training item deleted: ${before.title}`,
        });

        return successResponse({ item_id: id }, 'Training item deleted');
    } catch (err) {
        console.error('[training/items DELETE]', err);
        return errorResponse('Could not delete the training item.', 500);
    }
}
