import { NextRequest } from 'next/server';
import { requireRole } from '@/lib/auth';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { uploadPrivateBuffer, createSignedUrl } from '@/lib/storage';
import { PHOTO_MAX_BYTES, PHOTO_TYPES } from '@/lib/staff-messages-rules';
import { ANNOUNCEMENT_PHOTO_BUCKET, PHOTO_MIGRATION_MESSAGE } from '@/lib/announcement-photos';

/**
 * POST /api/messages/photos
 *
 * One photo for an announcement (2026-11-20, migration 066). The composer
 * uploads each photo as it is picked, shows it, and sends the returned paths
 * with the announcement (photo_paths), which is what attaches them.
 *
 * Form data: file (JPEG, PNG or WebP, up to 10 MB).
 * Stored in the PRIVATE announcement-photos bucket under <business_id>/.
 * Returns { path, url }, where url is a short-lived preview.
 * Access: Owner, Manager (the people who send announcements).
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requireRole('owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const form = await request.formData().catch(() => null);
        const file = form?.get('file');
        if (!(file instanceof File)) return errorResponse('Choose a photo to add.', 400);
        if (!(PHOTO_TYPES as readonly string[]).includes(file.type)) return errorResponse('Photos must be JPEG, PNG or WebP.', 400);
        if (file.size > PHOTO_MAX_BYTES) return errorResponse('Photos must be 10 MB or smaller.', 400);

        let stored: { path: string };
        try {
            stored = await uploadPrivateBuffer(
                ANNOUNCEMENT_PHOTO_BUCKET,
                Buffer.from(await file.arrayBuffer()),
                file.type,
                authUser.business_id
            );
        } catch (err) {
            console.error('Announcement photo upload error:', err);
            const missingBucket = /bucket/i.test(String((err as Error)?.message ?? ''));
            return errorResponse(
                missingBucket ? PHOTO_MIGRATION_MESSAGE : 'The photo could not be uploaded. Try again.',
                missingBucket ? 409 : 500
            );
        }

        const url = await createSignedUrl(ANNOUNCEMENT_PHOTO_BUCKET, stored.path, 60 * 60).catch(() => null);
        return successResponse({ path: stored.path, url }, 'Photo added', 201);
    } catch (err) {
        console.error('Announcement photo upload error:', err);
        return errorResponse('The photo could not be uploaded. Try again.', 500);
    }
}
