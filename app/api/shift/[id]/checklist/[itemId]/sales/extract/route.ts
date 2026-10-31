import { NextRequest } from 'next/server';
import { getBusinessTimezone } from '@/lib/auth';
import { requireAnyPermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { enforceRateLimitAsync, DOCKET_EXTRACT_RULE } from '@/lib/rate-limit';
import { uploadPrivateBuffer } from '@/lib/storage';
import {
    getReceiptExtractor,
    ACCEPTED_MEDIA_TYPES,
    MAX_IMAGE_BYTES,
    type DocketMediaType,
} from '@/lib/receipt-extract';
import { loadSalesTaskContext } from '@/lib/sales-entry-server';

/**
 * POST /api/shift/[id]/checklist/[itemId]/sales/extract
 *
 * The person on the shift uploads a photo of the end-of-shift docket (and the
 * safe-drop slip beside it); the AI reads it into a DRAFT.
 * Access: the person rostered on the shift, until they clock out.
 *
 * Body: multipart/form-data with a `file` field (JPEG, PNG or WebP, max 5MB)
 *
 * Writes nothing to ShiftSale — the person checks the figures and submits via
 * PUT …/sales. The photo is stored first so a docket the AI cannot read is
 * still attached when the figures are typed in by hand.
 */
export async function POST(
    request: NextRequest,
    { params }: { params: Promise<{ id: string; itemId: string }> }
) {
    try {
        const authUser = await requireAnyPermission(['checklists', 'shifts'], 'write', 'owner', 'manager', 'supervisor', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id, itemId } = await params;
        const ctx = await loadSalesTaskContext(authUser, id, itemId);
        if (!ctx) return errorResponse('Task not found', 404);
        if (!ctx.canWrite) return errorResponse(ctx.readOnlyReason || 'This sales entry cannot be changed.', 403);

        // This spends money: one budget per business, as the owner's docket upload has.
        const limited = await enforceRateLimitAsync(request, 'docket-extract', DOCKET_EXTRACT_RULE, authUser.business_id);
        if (limited) return limited;

        const formData = await request.formData();
        const file = formData.get('file');
        if (!file || typeof file === 'string') return errorResponse('No image was uploaded.', 400);

        const mediaType = file.type as DocketMediaType;
        if (!ACCEPTED_MEDIA_TYPES.includes(mediaType)) {
            const isHeic = /heic|heif/i.test(file.type) || /\.hei[cf]$/i.test((file as File).name ?? '');
            return errorResponse(
                isHeic
                    ? 'HEIC photos are not supported. Set your camera to "Most Compatible", or take a screenshot of the photo and upload that.'
                    : 'Upload a JPEG, PNG or WebP image.',
                400,
            );
        }
        if (file.size > MAX_IMAGE_BYTES) {
            return errorResponse(
                `That image is ${(file.size / 1024 / 1024).toFixed(1)}MB. The limit is 5MB — take the photo again at a lower resolution.`,
                400,
            );
        }
        if (file.size === 0) return errorResponse('That image is empty.', 400);

        const image = Buffer.from(await file.arrayBuffer());
        const stored = await uploadPrivateBuffer(
            'sales-dockets', image, mediaType, `${authUser.business_id}/sales-task`,
        );

        const timezone = await getBusinessTimezone(authUser.business_id);
        const extraction = await getReceiptExtractor().extract({ image, mediaType, timezone });

        return successResponse(
            { ...extraction, image_bucket: stored.bucket, image_path: stored.path },
            extraction.status === 'unreadable'
                ? 'The docket could not be read — type the figures in.'
                : 'Docket read. Check the figures, then submit.',
        );
    } catch (error) {
        console.error('Sales task extraction error:', error);
        return errorResponse('Internal server error', 500);
    }
}
