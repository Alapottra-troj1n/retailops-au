import { NextRequest } from 'next/server';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { uploadPrivateBuffer } from '@/lib/storage';
import { ACCEPTED_MEDIA_TYPES, MAX_IMAGE_BYTES, type DocketMediaType } from '@/lib/receipt-extract';

/**
 * POST /api/upload/visitor-attachment
 *
 * Store one photo attached to a visitor record (migration 068), on Save.
 * Access: anyone who may record visitors (visitor_log write).
 *
 * Form Data: file (JPEG/PNG/WebP, max 5MB).
 *
 * PRIVATE bucket `visitor-attachments`, under `<business_id>/`: an ID card or
 * an invoice is personal / commercial data. Returns the PATH only; the photo is
 * shown through /api/visitor-logs/[id]/attachment, which signs a short-lived URL.
 * POST /api/visitor-logs accepts only paths in the caller's own folder.
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requirePermission('visitor_log', 'write', 'owner', 'manager', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const form = await request.formData();
        const file = form.get('file');
        if (!file || typeof file !== 'object' || !('arrayBuffer' in file)) return errorResponse('A photo is required', 400);
        const photo = file as File;
        if (!ACCEPTED_MEDIA_TYPES.includes(photo.type as DocketMediaType)) return errorResponse('Photos must be JPEG, PNG or WebP.', 400);
        if (photo.size > MAX_IMAGE_BYTES) return errorResponse('Each photo must be under 5MB.', 400);

        const { path } = await uploadPrivateBuffer(
            'visitor-attachments',
            Buffer.from(await photo.arrayBuffer()),
            photo.type,
            authUser.business_id,
        );
        return successResponse({ path }, 'Photo uploaded', 201);
    } catch (err: unknown) {
        console.error('[upload/visitor-attachment]', err);
        // Before migration 068 the bucket does not exist.
        const missingBucket = /bucket not found/i.test(err instanceof Error ? err.message : '');
        return errorResponse(
            missingBucket
                ? 'Photos on visitor records need database migration 068. Remove the photos to save, or ask the owner to run it.'
                : 'The photo could not be uploaded. Try again.',
            500,
        );
    }
}
