import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { logAudit } from '@/lib/audit';
import { getBusinessTimezone } from '@/lib/auth';
import { businessToday } from '@/lib/business-time';
import { keepOwnIds, syncAutoAssignments, validatePackInput } from '@/lib/training-engine';

/**
 * PATCH /api/training/packs/[id]
 * Edit a pack. The full pack is sent, as on create; its item list is replaced.
 * Changing a pack does not touch assignments already made from it.
 * Access: Owner, Manager, or "Training: Add & edit" on a custom role.
 */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    try {
        const authUser = await requirePermission('training', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);
        const { id } = await params;

        const parsed = validatePackInput(await request.json().catch(() => ({})));
        if (!parsed.ok) return errorResponse(parsed.error, 400);
        const { item_ids: wantedItems, ...input } = parsed.value;

        const db = createAdminClient();
        const bid = authUser.business_id;

        const { data: before } = await db.from('TrainingPack').select('*').eq('pack_id', id).eq('business_id', bid).maybeSingle();
        if (!before) return errorResponse('Training pack not found.', 404);

        const item_ids = await keepOwnIds(db, bid, 'TrainingItem', 'item_id', wantedItems);
        if (item_ids.length !== wantedItems.length) return errorResponse('One or more training items do not exist.', 400);
        const custom_role_ids = await keepOwnIds(db, bid, 'CustomRole', 'role_id', input.custom_role_ids);

        const { data: pack, error } = await db
            .from('TrainingPack')
            .update({ ...input, custom_role_ids, updated_at: new Date().toISOString() })
            .eq('pack_id', id)
            .eq('business_id', bid)
            .select('pack_id, name, description, roles, custom_role_ids, is_active, auto_assign, auto_due_days')
            .single();
        if (error) return errorResponse(error.message, 400);

        // Replace the item list: drop what was removed, upsert the rest with its new position.
        const { error: delError } = await db
            .from('TrainingPackItem')
            .delete()
            .eq('pack_id', id)
            .eq('business_id', bid)
            .not('item_id', 'in', `(${item_ids.join(',')})`);
        if (delError) return errorResponse(delError.message, 400);

        const { error: upError } = await db
            .from('TrainingPackItem')
            .upsert(item_ids.map((item_id, i) => ({ pack_id: id, item_id, business_id: bid, sort_order: i })), { onConflict: 'pack_id,item_id' });
        if (upError) return errorResponse(upError.message, 400);

        const result = { ...pack, item_ids };
        await logAudit({
            businessId: bid,
            tableName: 'TrainingPack',
            recordId: id,
            action: 'UPDATE',
            changedBy: authUser.user_id,
            beforeValue: before,
            afterValue: result,
            reason: `Training pack edited: ${pack.name}`,
        });

        // An auto-assign pack goes out now to everyone already in its roles,
        // not only to people who join later (PDF §13).
        let auto_assigned = 0;
        if (result.auto_assign && result.is_active) {
            ({ created: auto_assigned } = await syncAutoAssignments(db, bid, businessToday(await getBusinessTimezone(bid))));
        }

        return successResponse({ ...result, auto_assigned }, 'Training pack saved');
    } catch (err) {
        console.error('[training/packs PATCH]', err);
        return errorResponse('Could not save the training pack.', 500);
    }
}

/**
 * DELETE /api/training/packs/[id]
 * Removes the pack only. Assignments made from it stay (their pack_id is cleared).
 * Access: Owner, Manager, or "Training: Full access" on a custom role.
 */
export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    try {
        const authUser = await requirePermission('training', 'delete', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);
        const { id } = await params;

        const db = createAdminClient();
        const { data: before } = await db.from('TrainingPack').select('*').eq('pack_id', id).eq('business_id', authUser.business_id).maybeSingle();
        if (!before) return errorResponse('Training pack not found.', 404);

        const { error } = await db.from('TrainingPack').delete().eq('pack_id', id).eq('business_id', authUser.business_id);
        if (error) return errorResponse(error.message, 400);

        await logAudit({
            businessId: authUser.business_id,
            tableName: 'TrainingPack',
            recordId: id,
            action: 'DELETE',
            changedBy: authUser.user_id,
            beforeValue: before,
            reason: `Training pack deleted: ${before.name}`,
        });

        return successResponse({ pack_id: id }, 'Training pack deleted');
    } catch (err) {
        console.error('[training/packs DELETE]', err);
        return errorResponse('Could not delete the training pack.', 500);
    }
}
