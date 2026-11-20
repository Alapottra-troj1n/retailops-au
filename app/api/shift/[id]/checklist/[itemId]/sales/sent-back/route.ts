import { NextRequest } from 'next/server';
import { getAuthUser } from '@/lib/auth';
import { canDecideSales } from '@/lib/sales-entry-server';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { ownerDiscardSentBack, ownerFixAndApprove } from '@/lib/sales-approval-server';

/**
 * The owner's Edit / Delete on a SENT-BACK Sales Entry (2026-11-13).
 * The owner, or anyone with Sales "Full access" (canDecideSales). Only the clerks currently sent back are touched.
 *
 * PUT    { clerks: [{ shift_sale_id, cash_sales, eftpos_sales, notes? }] }
 *        Corrects their figures and approves them in one step: they count in
 *        the totals at once and the employee's task closes (they are told).
 * DELETE Discards them; the task goes back to "not submitted" and the
 *        employee is asked to enter them again.
 */
type Params = { params: Promise<{ id: string; itemId: string }> };

export async function PUT(request: NextRequest, { params }: Params) {
    try {
        const authUser = await getAuthUser();
        if (!authUser) return errorResponse('Unauthorized', 401);
        if (!canDecideSales(authUser)) return errorResponse('Only the owner or someone with Sales full access can correct sent-back sales.', 403);
        const { id, itemId } = await params;
        const body = await request.json().catch(() => null);
        const clerks = Array.isArray(body?.clerks) ? body.clerks : [];
        const result = await ownerFixAndApprove({ authUser, shiftId: id, itemId, clerks });
        if (!result.ok) return errorResponse(result.error, result.status);
        return successResponse({ rows: result.rows }, 'Sales corrected and approved.');
    } catch (err) {
        console.error('Owner fix sent-back sales error:', err);
        return errorResponse('Internal server error', 500);
    }
}

export async function DELETE(_request: NextRequest, { params }: Params) {
    try {
        const authUser = await getAuthUser();
        if (!authUser) return errorResponse('Unauthorized', 401);
        if (!canDecideSales(authUser)) return errorResponse('Only the owner or someone with Sales full access can remove sent-back sales.', 403);
        const { id, itemId } = await params;
        const result = await ownerDiscardSentBack({ authUser, shiftId: id, itemId });
        if (!result.ok) return errorResponse(result.error, result.status);
        return successResponse({ rows: result.rows }, 'Sent-back sales removed. The employee has been asked to enter them again.');
    } catch (err) {
        console.error('Owner discard sent-back sales error:', err);
        return errorResponse('Internal server error', 500);
    }
}
