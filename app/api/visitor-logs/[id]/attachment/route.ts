import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { requirePermission } from '@/lib/permissions';
import { errorResponse } from '@/lib/api-helpers';
import { createSignedUrl } from '@/lib/storage';

interface RouteParams {
    params: Promise<{ id: string }>;
}

/**
 * GET /api/visitor-logs/[id]/attachment?i=<n>
 *
 * Redirect to a 60-second signed URL for the n-th photo attached to a visitor
 * record (migration 068). Without `i`, the first. Same read access as the
 * register itself (visitor_log read), scoped to the caller's business.
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
    try {
        const authUser = await requirePermission('visitor_log', 'read', 'owner', 'manager', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const raw = new URL(request.url).searchParams.get('i');
        const index = raw === null ? 0 : Number(raw);
        if (!Number.isInteger(index) || index < 0) return errorResponse('Invalid photo number', 400);

        const { data, error } = await createAdminClient()
            .from('VisitorLog')
            .select('attachment_paths')
            .eq('visit_id', id)
            .eq('business_id', authUser.business_id)
            .maybeSingle();
        if (error) return errorResponse('Could not load the photo', 400);
        if (!data) return errorResponse('Visitor record not found', 404);

        const path = (Array.isArray(data.attachment_paths) ? data.attachment_paths : [])[index];
        if (typeof path !== 'string' || !path) return errorResponse('This visitor record has no such photo', 404);

        const signed = await createSignedUrl('visitor-attachments', path, 60);
        // 302 so an <img src> can point straight here; no-store because the URL expires.
        return NextResponse.redirect(signed, { status: 302, headers: { 'Cache-Control': 'no-store' } });
    } catch (err) {
        console.error('[visitor-logs attachment GET]', err);
        return errorResponse('Internal server error', 500);
    }
}
