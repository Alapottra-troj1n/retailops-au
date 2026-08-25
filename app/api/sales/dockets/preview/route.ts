import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { errorResponse } from '@/lib/api-helpers';
import { createSignedUrl, type StorageBucket } from '@/lib/storage';

const PREVIEWABLE_BUCKETS: StorageBucket[] = ['sales-dockets'];

/**
 * GET /api/sales/dockets/preview?bucket=&path=
 *
 * Redirect to a short-lived signed URL for a just-uploaded docket
 * Access: Owner
 *
 * Sits alongside /api/sales/shifts/[id]/image, which serves the same thing for
 * a docket already attached to a saved shift. This one exists for the gap
 * between upload and save: the reviewer needs the photograph on screen beside
 * the form while checking the figures, and at that moment there is no shift row
 * to hang it off.
 *
 * TENANCY
 *   The path is caller-supplied, so it cannot be trusted. `uploadPrivateBuffer`
 *   writes every docket under `{business_id}/`, and this route serves a path
 *   ONLY when that prefix matches the caller's own business. Without that check
 *   an owner could read any other store's takings by guessing a path — and the
 *   bucket is private precisely because those images are worth guessing at.
 */
export async function GET(request: NextRequest) {
    try {
        const authUser = await requirePermission('sales', 'read', 'owner');
        if (!authUser) return errorResponse('Unauthorized. Owner access required.', 401);

        const { searchParams } = new URL(request.url);
        const bucket = searchParams.get('bucket') as StorageBucket | null;
        const path = searchParams.get('path');

        if (!bucket || !PREVIEWABLE_BUCKETS.includes(bucket)) {
            return errorResponse('Unknown bucket.', 400);
        }
        if (!path) return errorResponse('No path supplied.', 400);

        // Defeats both a cross-tenant path and a traversal attempt.
        if (path.includes('..') || !path.startsWith(`${authUser.business_id}/`)) {
            return errorResponse('Not found', 404);
        }

        const signed = await createSignedUrl(bucket, path, 60);

        return NextResponse.redirect(signed, {
            status: 302,
            headers: { 'Cache-Control': 'no-store' },
        });
    } catch (error: any) {
        console.error('Docket preview error:', error);
        return errorResponse('Internal server error', 500);
    }
}
