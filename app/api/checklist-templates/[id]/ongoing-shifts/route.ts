import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { applyTemplateChangesToOngoingShifts, findOngoingShiftIdsForTemplate } from '@/lib/checklist-engine';
import { describeShifts } from '@/lib/ongoing-shifts';

/*
 * Shifts in progress that carry a template. A template edit only reaches
 * shifts that have not started; after an edit the manager is asked whether to
 * apply it to these as well (GET to ask, POST to apply).
 */

async function templateInBusiness(supabase: Awaited<ReturnType<typeof createClient>>, templateId: string, businessId: string) {
    const { data } = await supabase
        .from('ChecklistTemplate')
        .select('template_id')
        .eq('template_id', templateId)
        .eq('business_id', businessId)
        .maybeSingle();
    return !!data;
}

/**
 * GET /api/checklist-templates/[id]/ongoing-shifts
 *
 * The in-progress shifts this template reaches, with who is working them.
 * Access: Owner, Manager (Task Management write)
 */
export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authUser = await requirePermission('checklists', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const supabase = await createClient();
        if (!(await templateInBusiness(supabase, id, authUser.business_id))) {
            return errorResponse('Template not found', 404);
        }

        const shiftIds = await findOngoingShiftIdsForTemplate(id, authUser.business_id, supabase);
        const shifts = await describeShifts(authUser.business_id, shiftIds);
        return successResponse({ count: shiftIds.length, shifts });
    } catch (err: any) {
        console.error('Ongoing shifts for template error:', err);
        return errorResponse(err?.message || 'Internal server error', 500);
    }
}

/**
 * POST /api/checklist-templates/[id]/ongoing-shifts
 *
 * Apply the template as it is now to the shifts in progress that carry it.
 * Access: Owner, Manager (Task Management write)
 */
export async function POST(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authUser = await requirePermission('checklists', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const supabase = await createClient();
        if (!(await templateInBusiness(supabase, id, authUser.business_id))) {
            return errorResponse('Template not found', 404);
        }

        const result = await applyTemplateChangesToOngoingShifts(id, authUser.business_id, supabase);
        return successResponse(result, `Applied to ${result.shifts} shift(s) in progress`);
    } catch (err: any) {
        console.error('Apply template to ongoing shifts error:', err);
        return errorResponse(err?.message || 'Internal server error', 500);
    }
}
