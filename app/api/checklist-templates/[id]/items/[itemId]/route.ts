import { NextRequest } from 'next/server';
import { ORDER_TEMPLATE_TASK_MESSAGE } from '@/lib/sales-entry';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { syncTemplateItemUpdate, syncTemplateItemDelete, resyncTemplateShifts } from '@/lib/checklist-engine';
import { readScheduleFields } from '@/lib/scheduled-task-fields';

/**
 * PUT /api/checklist-templates/[id]/items/[itemId]
 * 
 * Update a single template item
 * Access: Owner, Manager
 */
export async function PUT(
    request: NextRequest,
    { params }: { params: Promise<{ id: string; itemId: string }> }
) {
    try {
        const authUser = await requirePermission('checklists', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { itemId } = await params;
        const body = await request.json();
        const supabase = await createClient();

        // A Sales Entry task stays required (lib/sales-entry.ts).
        const { data: existing } = await supabase
            .from('ChecklistTemplateItem')
            .select('item_type, ChecklistTemplate:template_id(category)')
            .eq('item_id', itemId)
            .eq('business_id', authUser.business_id)
            .maybeSingle();
        const isSalesEntry = (body.item_type ?? existing?.item_type) === 'sales_entry';
        // An order template cannot carry a Sales Entry task: it would never reach a shift.
        const parent = existing?.ChecklistTemplate as { category?: string } | { category?: string }[] | null | undefined;
        const parentCategory = Array.isArray(parent) ? parent[0]?.category : parent?.category;
        if (body.item_type === 'sales_entry' && parentCategory === 'ordering') {
            return errorResponse(ORDER_TEMPLATE_TASK_MESSAGE, 400);
        }

        const schedule = readScheduleFields(body, { itemType: body.item_type ?? existing?.item_type ?? 'task', templateCategory: parentCategory ?? null });
        if ('error' in schedule) return errorResponse(schedule.error, 400);

        const { data: item, error } = await supabase
            .from('ChecklistTemplateItem')
            .update({
                task_text: body.task_text,
                instructions: body.instructions,
                is_required: isSalesEntry ? true : body.is_required,
                proof_image_required: isSalesEntry ? false : body.proof_image_required,
                is_active: body.is_active,
                sort_order: body.sort_order,
                item_type: body.item_type,
                compliance_template_id: body.compliance_template_id,
                ...schedule.fields,
            })
            .eq('item_id', itemId)
            .eq('business_id', authUser.business_id)
            .select()
            .single();

        if (error) return errorResponse(error.message, 400);
        if (!item) return errorResponse('Item not found', 404);

        // Sync to open shifts. The template row is already committed, so a sync
        // failure must not fail the request — but it must not be silent either.
        let syncWarning: string | null = null;
        try {
            await syncTemplateItemUpdate(itemId, authUser.business_id, supabase, item);
        } catch (syncErr: any) {
            console.error('[checklist-templates] Sync after item update failed:', syncErr?.message ?? syncErr);
            syncWarning = 'Item updated, but the change could not be applied to already-open shifts. Their checklists may be out of date.';
        }

        // sync_warning rides on the row because apiClient() unwraps the
        // envelope to `data` and drops `message` — a failed sync was invisible
        // to the manager who made the change, so a template task that never
        // reached the open shifts looked like it had saved cleanly.
        return successResponse(
            { ...item, sync_warning: syncWarning },
            syncWarning ?? 'Item updated successfully'
        );
    } catch (err) {
        console.error('Update item error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * DELETE /api/checklist-templates/[id]/items/[itemId]
 * 
 * Remove an item from a template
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

        // Pending copies on shifts that have not started go; every other copy
        // stays as history, unlinked from the item (the FK requires it).
        await syncTemplateItemDelete(itemId, authUser.business_id, supabase);

        const { error } = await supabase
            .from('ChecklistTemplateItem')
            .delete()
            .eq('item_id', itemId)
            .eq('business_id', authUser.business_id);

        if (error) return errorResponse(error.message, 400);

        // An ordering template's category task falls back to its default
        // wording once its custom item is gone; re-sync puts that back.
        let syncWarning: string | null = null;
        try {
            await resyncTemplateShifts([id], authUser.business_id, supabase);
        } catch (syncErr: any) {
            console.error('[checklist-templates] Re-sync after item delete failed:', syncErr?.message ?? syncErr);
            syncWarning = 'Item deleted, but upcoming shifts could not be updated. Their checklists may be out of date.';
        }

        return successResponse({ sync_warning: syncWarning }, syncWarning ?? 'Item deleted successfully');
    } catch (err) {
        console.error('Delete item error:', err);
        return errorResponse('Internal server error', 500);
    }
}
