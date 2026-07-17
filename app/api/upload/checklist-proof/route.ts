import { NextRequest } from 'next/server';
import { getAuthUser } from '@/lib/auth';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { uploadBuffer } from '@/lib/storage';

/**
 * POST /api/upload/checklist-proof
 * 
 * Upload a verification proof image for a checklist task
 * Access: Authenticated employees, managers, or owners
 * 
 * Form Data:
 *   file: File (image only, max 5MB)
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await getAuthUser();
        if (!authUser) return errorResponse('Unauthorized', 401);

        const formData = await request.formData();
        const file = formData.get('file') as File | null;

        if (!file) return errorResponse('File is required', 400);

        // Validate file size (max 5MB)
        if (file.size > 5 * 1024 * 1024) {
            return errorResponse('Proof image must be under 5MB', 400);
        }

        // Images only
        const allowedTypes = ['image/jpeg', 'image/png', 'image/webp'];
        if (!allowedTypes.includes(file.type)) {
            return errorResponse('Proof image must be JPEG, PNG, or WebP', 400);
        }

        const buffer = Buffer.from(await file.arrayBuffer());
        const result = await uploadBuffer(
            'checklist_proofs',
            buffer,
            file.name,
            file.type,
            authUser.user_id
        );

        return successResponse({
            url: result.url,
            path: result.path,
        }, 'Proof image uploaded successfully', 201);
    } catch (err: any) {
        console.error('Checklist proof upload error:', err);
        return errorResponse(err.message, 500);
    }
}
