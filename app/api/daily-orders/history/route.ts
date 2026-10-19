import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';

/**
 * GET /api/daily-orders/history
 *
 * The orders the CALLER confirmed, newest first — a staff member's own order
 * history. The business-wide archive is GET /api/order-reports, which stays
 * owner/manager only (order_guide).
 *
 * Query params:
 *   limit  — default 50, at most 200
 *
 * Admin client after authorisation, filtered to confirmed_by = the caller
 * within their business, so nobody reads anyone else's orders here.
 */
export async function GET(request: NextRequest) {
    try {
        const authUser = await requirePermission('orders', 'read', 'owner', 'manager', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const requested = Number(new URL(request.url).searchParams.get('limit'));
        const limit = Number.isFinite(requested) && requested > 0 ? Math.min(Math.trunc(requested), 200) : 50;

        const admin = createAdminClient();
        const { data, error } = await admin
            .from('OrderReport')
            .select('report_id, category_id, order_date, shift_id, confirmed_at, order_reference, total_quantity, payload, category:OrderCategory(category_name)')
            .eq('business_id', authUser.business_id)
            .eq('confirmed_by', authUser.user_id)
            .order('confirmed_at', { ascending: false })
            .limit(limit + 1);

        if (error) return errorResponse(error.message, 400);

        const rows = (data ?? []).slice(0, limit).map((r: any) => {
            const payload = r.payload || {};
            const items = (payload.items || []) as any[];
            return {
                id: r.report_id,
                categoryId: r.category_id,
                categoryName: r.category?.category_name || payload.categoryName || 'Unknown Category',
                date: r.order_date,
                shiftId: r.shift_id ?? null,
                confirmedAt: r.confirmed_at,
                orderReference: r.order_reference ?? payload.orderReference ?? null,
                manual: payload.manual === true,
                orderedItems: items
                    .filter((i) => i.completed)
                    .map((i) => ({ name: i.name, quantity: i.quantity, unit: i.unit ?? null })),
            };
        });

        return successResponse({ orders: rows, has_more: (data ?? []).length > limit });
    } catch (err) {
        console.error('[daily-orders/history GET]', err);
        return errorResponse('Internal server error', 500);
    }
}
