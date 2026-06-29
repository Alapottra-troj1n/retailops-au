import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireRole, getBusinessTimezone } from '@/lib/auth';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { getDateInTimezone, getTimeInTimezone } from '@/lib/timezone-utils';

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
        const authUser = await requireRole('owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id, templateId } = await params;
        const supabase = await createClient();

        // Check shift status and times
        const { data: shift, error: shiftError } = await supabase
            .from('Shift')
            .select('shift_status, start_time, end_time, business_id, shift_date')
            .eq('shift_id', id)
            .single();

        if (shiftError || !shift) return errorResponse('Shift not found', 404);

        const tz = await getBusinessTimezone(shift.business_id);
        const nowStr = new Date().toISOString();
        const nowBusinessDate = getDateInTimezone(nowStr, tz);
        const nowBusinessTime = getTimeInTimezone(nowStr, tz);
        const nowBusinessTimestamp = `${nowBusinessDate}T${nowBusinessTime}:00`;

        if (shift.shift_status === 'published') {
            if (nowBusinessTimestamp > shift.end_time) {
                return errorResponse('Cannot modify checklist after the shift has completed.', 400);
            }

            if (nowBusinessTimestamp >= shift.start_time) {
                return errorResponse('Cannot remove template tasks from a published shift once it has started.', 400);
            }
        }

        // Fetch template category before deletion
        const { data: template } = await supabase
            .from('ChecklistTemplate')
            .select('category, selected_categories')
            .eq('template_id', templateId)
            .maybeSingle();

        const { error } = await supabase
            .from('ShiftChecklistItem')
            .delete()
            .eq('source_template_id', templateId)
            .eq('shift_id', id);

        if (error) return errorResponse(error.message, 400);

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
