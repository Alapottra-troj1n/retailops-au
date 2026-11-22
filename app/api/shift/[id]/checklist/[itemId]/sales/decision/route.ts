import { NextRequest } from 'next/server';
import { getAuthUser } from '@/lib/auth';
import { canDecideSales } from '@/lib/sales-entry-server';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { validateSalesDecision } from '@/lib/sales-approval';
import { decideSalesEntry, ownerFixAndApprove } from '@/lib/sales-approval-server';

/**
 * POST /api/shift/[id]/checklist/[itemId]/sales/decision
 *
 * The owner approves or rejects a submitted Sales Entry (migration 054).
 * Body: { decision: 'approve' } or { decision: 'reject', reason: '…' }.
 * The owner, or anyone with Sales "Full access" (canDecideSales). Approving makes the figures count in the sales totals;
 * rejecting sends the entry back to the employee with the reason.
 */
export async function POST(
    request: NextRequest,
    { params }: { params: Promise<{ id: string; itemId: string }> }
) {
    try {
        const authUser = await getAuthUser();
        if (!authUser) return errorResponse('Unauthorized', 401);
        if (!canDecideSales(authUser)) return errorResponse('Only the owner or someone with Sales full access can approve or reject sales.', 403);

        const { id, itemId } = await params;
        const parsed = validateSalesDecision(await request.json().catch(() => null));
        if ('error' in parsed) return errorResponse(parsed.error, 400);

        const result = await decideSalesEntry({ authUser, shiftId: id, itemId, decision: parsed.decision, reason: parsed.reason });
        if (!result.ok) return errorResponse(result.error, result.status);

        return successResponse(
            { status: result.status },
            result.status === 'approved' ? 'Sales approved.' : 'Sales rejected. The employee has been told why.',
        );
    } catch (err) {
        console.error('Sales decision error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * PUT /api/shift/[id]/checklist/[itemId]/sales/decision
 *
 * Edit before approving (2026-11-22): correct the WAITING clerks' figures and
 * approve them in one step. Body: { clerks: [{ shift_sale_id, cash_sales,
 * eftpos_sales, notes? }] }. Only clerks still waiting are changed; a figure
 * that changed is recorded as a correction, with the employee's originals.
 * Same access as approving: the owner, or Sales "Full access".
 */
export async function PUT(
    request: NextRequest,
    { params }: { params: Promise<{ id: string; itemId: string }> }
) {
    try {
        const authUser = await getAuthUser();
        if (!authUser) return errorResponse('Unauthorized', 401);
        if (!canDecideSales(authUser)) return errorResponse('Only the owner or someone with Sales full access can approve sales.', 403);

        const { id, itemId } = await params;
        const body = await request.json().catch(() => null);
        const clerks = Array.isArray(body?.clerks) ? body.clerks : [];
        const result = await ownerFixAndApprove({ authUser, shiftId: id, itemId, clerks, from: 'pending' });
        if (!result.ok) return errorResponse(result.error, result.status);
        return successResponse({ rows: result.rows, status: 'approved' }, 'Sales approved.');
    } catch (err) {
        console.error('Edit and approve sales error:', err);
        return errorResponse('Internal server error', 500);
    }
}
