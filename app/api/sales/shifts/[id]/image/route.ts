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
 * Access: Owner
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
            .select('image_bucket, image_path')
            .eq('shift_sale_id', id)
            .eq('business_id', authUser.business_id)
            .maybeSingle();

        if (error) return errorResponse(error.message);
        if (!data) return errorResponse('Shift not found', 404);
        if (!data.image_path) return errorResponse('This shift has no docket image', 404);

        const signed = await createSignedUrl(
            (data.image_bucket ?? 'sales-dockets') as StorageBucket,
            data.image_path,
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
