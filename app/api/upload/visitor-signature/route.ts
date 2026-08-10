import { NextRequest } from 'next/server';
import { requireRole } from '@/lib/auth';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { uploadBuffer } from '@/lib/storage';

/**
 * POST /api/upload/visitor-signature
 *
 * Upload a visitor's drawn signature.
 * Access: Owner, Manager, Employee (whoever signs the visitor in)
 *
 * Form Data:
 *   file: File (PNG only, max 2MB)
 *
 * Stored in the existing `compliance-signature` bucket under a
 * `visitor/{business_id}/` prefix rather than a new bucket. Two reasons:
 * reusing the bucket avoids a manual Supabase-dashboard creation step that
 * would otherwise block deployment, and the prefix keeps visitor signatures
 * separately deletable — they are personal data belonging to people who are
 * not employees.
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requireRole('owner', 'manager', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const formData = await request.formData();
        const file = formData.get('file') as File | null;

        if (!file) return errorResponse('Signature image is required', 400);

        if (file.size > 2 * 1024 * 1024) {
            return errorResponse('Signature image must be under 2MB', 400);
        }

        // The canvas always produces PNG; anything else did not come from the pad.
        if (file.type !== 'image/png') {
            return errorResponse('Signature image must be a PNG', 400);
        }

        const buffer = Buffer.from(await file.arrayBuffer());
        const result = await uploadBuffer(
            'compliance-signature',
            buffer,
            'visitor-signature.png',
            'image/png',
            `visitor/${authUser.business_id}`
        );

        return successResponse(
            { url: result.url, path: result.path },
            'Signature uploaded successfully',
            201
        );
    } catch (err: any) {
        console.error('[upload/visitor-signature]', err);
        return errorResponse(err?.message || 'Internal server error', 500);
    }
}
