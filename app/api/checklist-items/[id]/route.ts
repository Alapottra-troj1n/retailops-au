import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { verifyOrderingTaskCompleteness, rememberRemovedTasks } from '@/lib/checklist-engine';

/**
 * PATCH /api/checklist-items/[id]
 * 
 * Update a specific checklist item status or text
 * Access: Owner, Manager, or Assigned Employee (for status only)
 */
export async function PATCH(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authUser = await requirePermission('checklists', 'write', 'owner', 'manager', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const { status, task_text, instructions, is_required, sort_order } = await request.json();

        const supabase = await createClient();

        // Fetch current item to check shift ownership
        const { data: item, error: fetchError } = await supabase
            .from('ShiftChecklistItem')
            .select(`
                *,
                Shift!inner(employee_id, shift_date, business_id)
            `)
            .eq('checklist_item_id', id)
            .single();

        if (fetchError || !item) return errorResponse('Item not found', 404);

        // A shared check (migration 069) is answered for the whole shop through
        // the shift checklist (lib/shift-task-actions.ts), never from here.
        if (item.shop_task_id) return errorResponse('This is a shared check. Update it from the shift checklist.', 400);

        // Security: If employee, they can only update STATUS and only for THEIR shifts
        if (authUser.role === 'employee') {
            if (item.Shift.employee_id !== authUser.user_id) {
                return errorResponse('You are not authorized to update this task', 403);
            }
            
            // Employee can only update status
            const updateData: any = { status };
            if (status === 'done') {
                const { allowed, message } = await verifyOrderingTaskCompleteness(
                    {
                        task_text: item.task_text,
                        source_template_id: item.source_template_id,
                        business_id: item.Shift.business_id,
                        shift_id: item.shift_id,
                        current_status: item.status,
                        order_category_id: item.order_category_id ?? null,
                        instructions: item.instructions ?? null
                    },
                    supabase
                );
                if (!allowed) return errorResponse(message || 'Incomplete ordering tasks', 400);

                updateData.completed_at = new Date().toISOString();
                updateData.completed_by = authUser.user_id;
            } else if (status === 'pending') {
                updateData.completed_at = null;
                updateData.completed_by = null;
            }

            const { data, error } = await supabase
                .from('ShiftChecklistItem')
                .update(updateData)
                .eq('checklist_item_id', id)
                .select()
                .single();

            if (error) return errorResponse(error.message, 400);
            return successResponse(data, 'Task updated successfully');
        }

        // Managers/Owners can update everything
        const updateData: any = {};
        if (status !== undefined) updateData.status = status;
        if (task_text !== undefined) updateData.task_text = task_text;
        if (instructions !== undefined) updateData.instructions = instructions;
        if (is_required !== undefined) updateData.is_required = is_required;
        if (sort_order !== undefined) updateData.sort_order = sort_order;

        if (status === 'done' && item.status !== 'done') {
            const { allowed, message } = await verifyOrderingTaskCompleteness(
                {
                    task_text: item.task_text,
                    source_template_id: item.source_template_id,
                    business_id: item.Shift.business_id,
                    shift_id: item.shift_id,
                    current_status: item.status,
                    order_category_id: item.order_category_id ?? null,
                    instructions: item.instructions ?? null
                },
                supabase
            );
            if (!allowed) return errorResponse(message || 'Incomplete ordering tasks', 400);

            updateData.completed_at = new Date().toISOString();
            updateData.completed_by = authUser.user_id;
        } else if (status === 'pending' && item.status === 'done') {
            updateData.completed_at = null;
            updateData.completed_by = null;
        }

        const { data, error } = await supabase
            .from('ShiftChecklistItem')
            .update(updateData)
            .eq('checklist_item_id', id)
            .select()
            .single();

        if (error) return errorResponse(error.message, 400);
        return successResponse(data, 'Task updated successfully');

    } catch (err) {
        console.error('Update checklist item error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * DELETE /api/checklist-items/[id]
 * 
 * Delete a checklist item
 * Access: Owner, Manager
 */
export async function DELETE(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authUser = await requirePermission('checklists', 'delete', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const supabase = await createClient();

        const { data: removed, error } = await supabase
            .from('ShiftChecklistItem')
            .delete()
            .eq('checklist_item_id', id)
            .eq('business_id', authUser.business_id)
            .select('shift_id, attach_source, source_template_id, source_item_id, order_category_id');

        if (error) return errorResponse(error.message, 400);

        // A template task removed by hand must stay removed when the shift is
        // re-synced later (new day, new person, "Update upcoming shifts").
        await rememberRemovedTasks(supabase, authUser.business_id, removed || [], authUser.user_id);

        return successResponse(null, 'Task deleted successfully');
    } catch (err) {
        console.error('Delete checklist item error:', err);
        return errorResponse('Internal server error', 500);
    }
}
