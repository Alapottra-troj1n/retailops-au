import { NextRequest } from 'next/server';
import { requireRole } from '@/lib/auth';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { validateSalesDecision } from '@/lib/sales-approval';
import { decideSalesEntry } from '@/lib/sales-approval-server';

/**
 * POST /api/shift/[id]/checklist/[itemId]/sales/decision
 *
 * The owner approves or rejects a submitted Sales Entry (migration 054).
 * Body: { decision: 'approve' } or { decision: 'reject', reason: '…' }.
 * Owner only. Approving makes the figures count in the sales totals;
 * rejecting sends the entry back to the employee with the reason.
 */
export async function POST(
    request: NextRequest,
    { params }: { params: Promise<{ id: string; itemId: string }> }
) {
    try {
        const authUser = await requireRole('owner');
        if (!authUser) return errorResponse('Only the owner can approve or reject sales.', 403);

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
