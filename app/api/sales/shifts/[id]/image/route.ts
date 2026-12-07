import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { errorResponse } from '@/lib/api-helpers';
import { createSignedUrl, type StorageBucket } from '@/lib/storage';

interface RouteParams {
    params: Promise<{ id: string }>;
}

/**
 * GET /api/sales/shifts/[id]/image
 *
 * Redirect to a short-lived signed URL for the shift's docket photograph
 * Access: Owner, and anyone with Sales read
 *
 * ?i=<n> picks the n-th photo of the entry (image_paths, migration 052; a
 * staff entry can carry up to 4). Without it, the first photo, as before.
 * Before, only image_path (the first photo) could ever be shown, so an
 * approved entry's other receipts had no way to be seen on the Sales page.
 *
 * The `sales-dockets` bucket is private, so there is no durable URL to store —
 * a docket photo carries a store's full daily takings. The path lives on the
 * ShiftSale row and a 60-second URL is minted per view, behind the same
 * business scoping as every other read.
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
    try {
        const authUser = await requirePermission('sales', 'read', 'owner');
        if (!authUser) return errorResponse('Unauthorized. Owner access required.', 401);

        const { id } = await params;
        const supabase = await createClient();

        const { data, error } = await supabase
            .from('ShiftSale')
            .select('image_bucket, image_path, image_paths')
            .eq('shift_sale_id', id)
            .eq('business_id', authUser.business_id)
            .maybeSingle();

        if (error) return errorResponse(error.message);
        if (!data) return errorResponse('Shift not found', 404);
        const paths: string[] = Array.isArray(data.image_paths) && data.image_paths.length > 0
            ? data.image_paths.filter((p: unknown): p is string => typeof p === 'string' && p.length > 0)
            : data.image_path ? [data.image_path] : [];
        const raw = new URL(request.url).searchParams.get('i');
        const index = raw === null ? 0 : Number(raw);
        if (!Number.isInteger(index) || index < 0) return errorResponse('Invalid photo number', 400);
        const path = paths[index];
        if (!path) return errorResponse('This shift has no docket image', 404);

        const signed = await createSignedUrl(
            (data.image_bucket ?? 'sales-dockets') as StorageBucket,
            path,
            60,
        );

        // 302 rather than returning the URL as JSON, so an <img src> can point
        // straight here and the browser follows it. no-store because the URL it
        // resolves to expires in a minute.
        return NextResponse.redirect(signed, {
            status: 302,
            headers: { 'Cache-Control': 'no-store' },
        });
    } catch (error: any) {
        console.error('Docket image error:', error);
        return errorResponse('Internal server error', 500);
    }
}
