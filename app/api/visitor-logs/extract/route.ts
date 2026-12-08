import { NextRequest } from 'next/server';
import { getBusinessTimezone } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { ACCEPTED_MEDIA_TYPES, MAX_IMAGE_BYTES, type DocketMediaType } from '@/lib/receipt-extract';
import { getVisitorExtractor, isVisitorExtractionConfigured, MAX_VISITOR_PHOTOS } from '@/lib/visitor-extract';

/**
 * GET /api/visitor-logs/extract
 *   { configured } — whether photos can be read, so the form only offers
 *   "fill from photo" when a real reader is set up.
 *
 * POST /api/visitor-logs/extract
 *   Read up to 4 photos (multipart, field `files`) and return the visitor
 *   details found, to fill the Record a visitor form. Nothing is saved and the
 *   photos are not stored here: they are uploaded on Save
 *   (/api/upload/visitor-attachment), so a cancelled form leaves no files.
 *
 * Access: anyone who may record visitors (visitor_log write).
 */
export async function GET() {
    const authUser = await requirePermission('visitor_log', 'write', 'owner', 'manager', 'employee');
    if (!authUser) return errorResponse('Unauthorized', 401);
    return successResponse({ configured: isVisitorExtractionConfigured() });
}

export async function POST(request: NextRequest) {
    try {
        const authUser = await requirePermission('visitor_log', 'write', 'owner', 'manager', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const form = await request.formData();
        const files = form.getAll('files').filter((f): f is File => typeof f === 'object' && f !== null && 'arrayBuffer' in f);
        if (files.length === 0) return errorResponse('Add a photo to read.', 400);
        if (files.length > MAX_VISITOR_PHOTOS) return errorResponse(`Read up to ${MAX_VISITOR_PHOTOS} photos at a time.`, 400);

        const photos: Array<{ image: Buffer; mediaType: DocketMediaType }> = [];
        for (const file of files) {
            if (!ACCEPTED_MEDIA_TYPES.includes(file.type as DocketMediaType)) {
                return errorResponse('Photos must be JPEG, PNG or WebP.', 400);
            }
            if (file.size > MAX_IMAGE_BYTES) return errorResponse('Each photo must be under 5MB.', 400);
            photos.push({ image: Buffer.from(await file.arrayBuffer()), mediaType: file.type as DocketMediaType });
        }

        const timezone = (await getBusinessTimezone(authUser.business_id)) || 'Australia/Sydney';
        const result = await getVisitorExtractor().extract({ photos, timezone });

        return successResponse({
            status: result.status,
            document_kind: result.document_kind,
            visitors: result.visitors,
            warnings: result.warnings,
            read_count: photos.length,
        });
    } catch (err) {
        console.error('[visitor-logs/extract POST]', err);
        return errorResponse('The photos could not be read. Fill in the form by hand.', 500);
    }
}
