import { NextRequest } from 'next/server';
import { requireRole, getBusinessTimezone } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { enforceRateLimitAsync, DOCKET_EXTRACT_RULE } from '@/lib/rate-limit';
import { uploadPrivateBuffer } from '@/lib/storage';
import {
    getReceiptExtractor,
    ACCEPTED_MEDIA_TYPES,
    MAX_IMAGE_BYTES,
    isExtractionConfigured,
    type DocketMediaType,
} from '@/lib/receipt-extract';

/**
 * GET /api/sales/dockets/extract
 *
 * Whether a real AI reader is configured, so the Add daily sales form offers
 * the photo button only when a photo will actually be read (never the stub).
 */
export async function GET() {
    const authUser = await requirePermission('sales', 'write', 'owner');
    if (!authUser) return errorResponse('Unauthorized. Owner access required.', 401);
    return successResponse({ configured: isExtractionConfigured() });
}

/**
 * POST /api/sales/dockets/extract
 *
 * Read a photographed end-of-shift docket into a draft for review
 * Access: Owner
 *
 * Body: multipart/form-data with a `file` field (JPEG, PNG or WebP, max 5MB)
 *
 * Returns a DRAFT and writes NO ShiftSale row. The owner confirms the figures
 * in the review form, and POST /api/sales/shifts remains the only save path —
 * an extracted figure nobody looked at is worse than no figure, because it
 * looks like it was checked.
 *
 * The image is stored first and its path returned, so a docket the model could
 * not read is still attached to the shift the owner then keys in by hand.
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requirePermission('sales', 'write', 'owner');
        if (!authUser) return errorResponse('Unauthorized. Owner access required.', 401);

        // Keyed on the business, not the address: this endpoint spends money, so
        // one owner retrying on a flaky connection must not be able to spend
        // without bound, and two owners behind one office IP must not share a
        // budget.
        const limited = await enforceRateLimitAsync(
            request, 'docket-extract', DOCKET_EXTRACT_RULE, authUser.business_id,
        );
        if (limited) return limited;

        const formData = await request.formData();
        const file = formData.get('file');

        if (!file || typeof file === 'string') {
            return errorResponse('No image was uploaded.', 400);
        }

        // Validated BEFORE the provider client is constructed, so a rejected
        // file never costs anything.
        const mediaType = file.type as DocketMediaType;
        if (!ACCEPTED_MEDIA_TYPES.includes(mediaType)) {
            // HEIC is the common case: iPhones shoot it by default, the vision
            // API will not accept it, and there is no decoder in this project.
            // The uploader converts via canvas, so reaching here means something
            // bypassed it.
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
                `That image is ${(file.size / 1024 / 1024).toFixed(1)}MB. The limit is 5MB — try photographing the docket again at a lower resolution.`,
                400,
            );
        }
        if (file.size === 0) {
            return errorResponse('That image is empty.', 400);
        }

        const image = Buffer.from(await file.arrayBuffer());

        // Stored before extraction so the docket is attached to the shift even
        // when the model cannot read it and the owner keys it in by hand.
        const stored = await uploadPrivateBuffer(
            'sales-dockets', image, mediaType, authUser.business_id,
        );

        const timezone = await getBusinessTimezone(authUser.business_id);
        const extraction = await getReceiptExtractor().extract({ image, mediaType, timezone });

        return successResponse(
            {
                ...extraction,
                image_bucket: stored.bucket,
                image_path: stored.path,
            },
            extraction.status === 'unreadable'
                ? 'The docket could not be read — enter the figures by hand.'
                : 'Docket read. Check the figures before saving.',
        );
    } catch (error: any) {
        console.error('Docket extraction error:', error);
        return errorResponse('Internal server error', 500);
    }
}
