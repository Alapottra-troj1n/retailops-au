import { NextRequest } from 'next/server';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { uploadBuffer } from '@/lib/storage';

/**
 * POST /api/training/media
 *
 * An image for a training guide or note (2026-11-18). The editor uploads it
 * here and puts the returned https URL in the HTML, so the guide stores a
 * link, not the picture itself.
 *
 * Form data: file (JPEG, PNG, WebP or GIF, up to 5 MB).
 * Stored in the public `documents` bucket under training/<business_id>/.
 * Access: whoever can add training (Owner, Manager, or Training: Add & edit).
 */

const MAX_BYTES = 5 * 1024 * 1024;
const TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

export async function POST(request: NextRequest) {
    try {
        const authUser = await requirePermission('training', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const form = await request.formData().catch(() => null);
        const file = form?.get('file');
        if (!(file instanceof File)) return errorResponse('Choose an image to add.', 400);
        if (!TYPES.includes(file.type)) return errorResponse('Images must be JPEG, PNG, WebP or GIF.', 400);
        if (file.size > MAX_BYTES) return errorResponse('Images must be 5 MB or smaller.', 400);

        const result = await uploadBuffer(
            'documents',
            Buffer.from(await file.arrayBuffer()),
            file.name || 'image',
            file.type,
            `training/${authUser.business_id}`
        );
        return successResponse({ url: result.url }, 'Image added', 201);
    } catch (err) {
        console.error('Training image upload error:', err);
        return errorResponse('The image could not be uploaded. Try again.', 500);
    }
}
