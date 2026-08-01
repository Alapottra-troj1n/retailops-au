import { NextRequest } from 'next/server';
import { getAuthUser } from '@/lib/auth';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { uploadBuffer } from '@/lib/storage';

/**
 * POST /api/upload/compliance-signature
 * 
 * Upload a drawn signature image file
 * Access: Authenticated employees, managers, or owners
 * 
 * Form Data:
 *   file: File (image only, max 2MB)
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await getAuthUser();
        if (!authUser) return errorResponse('Unauthorized', 401);

        const formData = await request.formData();
        const file = formData.get('file') as File | null;

        if (!file) return errorResponse('File is required', 400);

        // Validate file size (max 2MB)
        if (file.size > 2 * 1024 * 1024) {
            return errorResponse('Signature image must be under 2MB', 400);
        }

        // Images only
        const allowedTypes = ['image/png', 'image/jpeg'];
        if (!allowedTypes.includes(file.type)) {
            return errorResponse('Signature image must be PNG or JPEG', 400);
        }

        const buffer = Buffer.from(await file.arrayBuffer());
        const result = await uploadBuffer(
            'compliance-signature',
            buffer,
            file.name,
            file.type,
            authUser.user_id
        );

        return successResponse({
            url: result.url,
            path: result.path,
        }, 'Signature image uploaded successfully', 201);
    } catch (err: any) {
        console.error('Signature upload error:', err);
        return errorResponse(err.message, 500);
    }
}
