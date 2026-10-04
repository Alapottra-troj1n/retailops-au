import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { applyOrderCategoryChangesToOngoingShifts, findOngoingShiftIdsForOrderCategory } from '@/lib/checklist-engine';
import { describeShifts } from '@/lib/ongoing-shifts';

/*
 * Shifts in progress that carry an order category's task. A category edit
 * (name, order days, responsible role, switched off or archived) only reaches
 * shifts that have not started; after an edit the manager is asked whether to
 * apply it to these as well (GET to ask, POST to apply).
 */

async function categoryInBusiness(supabase: Awaited<ReturnType<typeof createClient>>, categoryId: string, businessId: string) {
    const { data } = await supabase
        .from('OrderCategory')
        .select('category_id')
        .eq('category_id', categoryId)
        .eq('business_id', businessId)
        .maybeSingle();
    return !!data;
}

/**
 * GET /api/order-categories/[id]/ongoing-shifts
 *
 * Access: Owner, Manager (Order Guide write)
 */
export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authUser = await requirePermission('order_guide', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const supabase = await createClient();
        if (!(await categoryInBusiness(supabase, id, authUser.business_id))) {
            return errorResponse('Category not found', 404);
        }

        const { shiftIds } = await findOngoingShiftIdsForOrderCategory(id, authUser.business_id, supabase);
        const shifts = await describeShifts(authUser.business_id, shiftIds);
        return successResponse({ count: shiftIds.length, shifts });
    } catch (err: any) {
        console.error('Ongoing shifts for order category error:', err);
        return errorResponse(err?.message || 'Internal server error', 500);
    }
}

/**
 * POST /api/order-categories/[id]/ongoing-shifts
 *
 * Apply the category as it is now to the shifts in progress.
 * Access: Owner, Manager (Order Guide write)
 */
export async function POST(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authUser = await requirePermission('order_guide', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const supabase = await createClient();
        if (!(await categoryInBusiness(supabase, id, authUser.business_id))) {
            return errorResponse('Category not found', 404);
        }

        const result = await applyOrderCategoryChangesToOngoingShifts(id, authUser.business_id, supabase);
        return successResponse(result, `Applied to ${result.shifts} shift(s) in progress`);
    } catch (err: any) {
        console.error('Apply order category to ongoing shifts error:', err);
        return errorResponse(err?.message || 'Internal server error', 500);
    }
}
