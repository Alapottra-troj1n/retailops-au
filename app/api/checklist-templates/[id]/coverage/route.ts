import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getBusinessTimezone } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { addDaysToDate, businessToday } from '@/lib/business-time';
import { templateRunsOnDate } from '@/lib/checklist-engine';
import { coverageGaps, parseDueTimes, type ShiftSpan } from '@/lib/scheduled-tasks';

const DAYS = 7;

/**
 * GET /api/checklist-templates/[id]/coverage
 *
 * The owner's warning (Task_Scheduling_Plan.md): "No one is rostered at
 * 12:00 pm on Sun 21 Dec, so the fridge check can't be done." For each timed
 * task in the template, the next 7 days on which the shop has shifts of the
 * template's shift types but none working at a due time.
 * Access: Task Management, view.
 */
export async function GET(
    _request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authUser = await requirePermission('checklists', 'read', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);
        const { id } = await params;
        const supabase = await createClient();

        const { data: template } = await supabase
            .from('ChecklistTemplate')
            .select('*')
            .eq('template_id', id)
            .eq('business_id', authUser.business_id)
            .maybeSingle();
        if (!template) return errorResponse('Template not found', 404);

        const { data: items } = await supabase
            .from('ChecklistTemplateItem')
            .select('*')
            .eq('template_id', id)
            .eq('is_active', true);
        const timed = (items || []).filter((i: { due_times?: unknown }) => parseDueTimes(i.due_times).length > 0);
        if (timed.length === 0 || template.is_active === false) return successResponse({ days: DAYS, gaps: [] });

        const { data: mappings } = await supabase
            .from('ShiftTypeTemplateDefault')
            .select('shift_type')
            .eq('business_id', authUser.business_id)
            .eq('template_id', id);
        const types = new Set((mappings || []).map((m: { shift_type: string }) => String(m.shift_type).toLowerCase()));
        if (types.size === 0) return successResponse({ days: DAYS, gaps: [] });

        const today = businessToday(await getBusinessTimezone(authUser.business_id));
        const dates = Array.from({ length: DAYS }, (_, i) => addDaysToDate(today, i)).filter((d) => templateRunsOnDate(template, d));
        if (dates.length === 0) return successResponse({ days: DAYS, gaps: [] });

        // The day before too: an overnight shift covers an early-morning check.
        const { data: shifts, error } = await supabase
            .from('Shift')
            .select('shift_id, shift_type, shift_date, start_time, end_time')
            .eq('business_id', authUser.business_id)
            .in('shift_date', [addDaysToDate(today, -1), ...dates]);
        if (error) return errorResponse(error.message, 400);
        const ofTypes = ((shifts || []) as (ShiftSpan & { shift_type: string | null })[])
            .filter((s) => types.has(String(s.shift_type || '').toLowerCase()));

        const gaps = timed.flatMap((item: { task_text: string; due_times?: unknown }) =>
            coverageGaps(parseDueTimes(item.due_times), dates, ofTypes).map((g) => ({ ...g, task_text: item.task_text })));
        gaps.sort((a: { date: string; time: string }, b: { date: string; time: string }) => (a.date + a.time).localeCompare(b.date + b.time));

        return successResponse({ days: DAYS, gaps });
    } catch (err) {
        console.error('Template coverage error:', err);
        return errorResponse('Internal server error', 500);
    }
}
