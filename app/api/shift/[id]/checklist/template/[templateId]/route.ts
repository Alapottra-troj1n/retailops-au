import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getBusinessTimezone } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { businessNow, hasShiftEnded } from '@/lib/business-time';
import { rememberRemovedTasks, forgetAttachedTemplate } from '@/lib/checklist-engine';

/*
 * A shift's task list belongs to TASK MANAGEMENT, not to the roster.
 *
 * Rostering someone and deciding what they must do on that shift are two
 * different jobs, and an owner grants them separately: "Roster: Full access"
 * publishes and staffs the roster, and adding tasks to a shift needs Task
 * Management on top. Removing a template's tasks is management, so 'My
 * Shifts' is not accepted here (ROSTER_AUDIT.md 1.2).
 */
/**
 * DELETE /api/shift/[id]/checklist/template/[templateId]
 * 
 * Remove all tasks associated with a specific template from a shift
 * Access: Owner, Manager
 */
export async function DELETE(
    request: NextRequest,
    { params }: { params: Promise<{ id: string; templateId: string }> }
) {
    try {
        const authUser = await requirePermission('checklists', 'delete', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id, templateId } = await params;
        const supabase = await createClient();

        // Check shift status and times
        const { data: shift, error: shiftError } = await supabase
            .from('Shift')
            .select('shift_status, start_time, end_time, business_id, shift_date')
            .eq('shift_id', id)
            .eq('business_id', authUser.business_id)
            .single();

        if (shiftError || !shift) return errorResponse('Shift not found', 404);

        const tz = await getBusinessTimezone(shift.business_id);
        if (shift.shift_status === 'published' && hasShiftEnded(shift, businessNow(tz))) {
            return errorResponse('Cannot modify checklist after the shift has completed.', 400);
        }

        // Fetch template category before deletion
        const { data: template } = await supabase
            .from('ChecklistTemplate')
            .select('category, selected_categories')
            .eq('template_id', templateId)
            .maybeSingle();

        const { data: removed, error } = await supabase
            .from('ShiftChecklistItem')
            .delete()
            .eq('source_template_id', templateId)
            .eq('shift_id', id)
            .select('shift_id, attach_source, source_template_id, source_item_id, order_category_id');

        if (error) return errorResponse(error.message, 400);

        // Removed by hand: a later re-sync must neither re-add a default
        // template's tasks nor keep a hand-attached template attached.
        await rememberRemovedTasks(supabase, shift.business_id, removed || [], authUser.user_id);
        await forgetAttachedTemplate(supabase, shift.business_id, id, templateId);

        if (template?.category === 'ordering') {
            const cleanDate = shift.shift_date.includes('T') ? shift.shift_date.split('T')[0] : shift.shift_date;
            console.log('[API Shift Checklist DELETE] Ordering template removed. Unlinking daily order tasks for date:', cleanDate);
            let unlinkQuery = supabase
                .from('DailyOrderTask')
                .update({ shift_id: null })
                .eq('shift_id', id)
                .eq('order_date', cleanDate)
                .eq('business_id', shift.business_id);

            if (template.selected_categories && template.selected_categories.length > 0) {
                unlinkQuery = unlinkQuery.in('category_id', template.selected_categories);
            }

            const { error: unlinkError } = await unlinkQuery;
            
            if (unlinkError) {
                console.error('[API Shift Checklist DELETE] Failed to unlink daily order tasks:', unlinkError.message);
            }
        }

        return successResponse(null, 'Template tasks removed successfully');
    } catch (err) {
        console.error('Remove template tasks error:', err);
        return errorResponse('Internal server error', 500);
    }
}
