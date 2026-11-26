import { NextRequest } from 'next/server';
import { getAuthUser } from '@/lib/auth';
import { canDecideSales } from '@/lib/sales-entry-server';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { parseReviewSave } from '@/lib/sales-review';
import { reviewerSaveSales } from '@/lib/sales-review-server';

/**
 * PUT /api/shift/[id]/checklist/[itemId]/sales/review
 *
 * The owner's full edit of a staff Sales Entry (2026-11-26): change, add or
 * remove clerks, photos and notes. Body: { clerks: [...], loaded_ids: [...],
 * image_paths: [...], approve: boolean }. approve false = Save draft (nothing
 * approved); true = Save & approve. The owner, or Sales "Full access".
 */
export async function PUT(
    request: NextRequest,
    { params }: { params: Promise<{ id: string; itemId: string }> }
) {
    try {
        const authUser = await getAuthUser();
        if (!authUser) return errorResponse('Unauthorized', 401);
        if (!canDecideSales(authUser)) return errorResponse('Only the owner or someone with Sales full access can edit staff sales.', 403);

        const { id, itemId } = await params;
        const input = parseReviewSave(await request.json().catch(() => null));
        if (!input) return errorResponse('Send the clerks to save.', 400);

        const result = await reviewerSaveSales({ authUser, shiftId: id, itemId, input });
        if (!result.ok) return errorResponse(result.error, result.status);
        return successResponse(result, result.status === 'approved' ? 'Sales saved and approved.' : 'Draft saved. Nothing is approved yet.');
    } catch (err) {
        console.error('Review sales save error:', err);
        return errorResponse('Internal server error', 500);
    }
}
