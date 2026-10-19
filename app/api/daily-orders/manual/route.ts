import { createAdminClient } from '@/lib/supabase/admin';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { callerEmployeeId } from '@/lib/roster-guards';
import {
    canOrderCategory, canPlaceManualOrders, orderCategoryIdsOnShift, ownShiftOnDate,
} from '@/lib/orders/manual-order';

/**
 * GET /api/daily-orders/manual
 *
 * What the "Manual order" picker offers: today's date, the caller's own shift,
 * whether they are clocked in, and every active category they may order —
 * each marked as already on their shift (open it the normal way) or not
 * (a manual order), and with who, if anyone, has confirmed it today already,
 * so two people do not order the same stock twice.
 *
 * Names and times only. No supplier details: those are shown on the ordering
 * screen itself, as for any order.
 *
 * Access: anyone who places orders and is shift-bound (lib/orders/manual-order.ts).
 * Admin client after authorisation: staff cannot list categories or read
 * colleagues' reports under RLS, and everything is scoped to their business.
 */
export async function GET() {
    try {
        const authUser = await requirePermission('orders', 'write', 'owner', 'manager', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);
        if (!canPlaceManualOrders(authUser.role)) {
            return errorResponse('Owners order every category from the Orders page.', 400);
        }

        const admin = createAdminClient();
        const { getBusinessTimezone } = await import('@/lib/auth');
        const { getDateInTimezone } = await import('@/lib/timezone-utils');
        const timezone = (await getBusinessTimezone(authUser.business_id)) || 'Australia/Sydney';
        const today = getDateInTimezone(new Date().toISOString(), timezone);

        const employeeId = await callerEmployeeId(authUser, admin);
        const shift = await ownShiftOnDate(admin, authUser.business_id, employeeId, today, timezone);

        let clockedIn = false;
        if (employeeId) {
            const { data: lastLog } = await admin
                .from('AttendanceLog')
                .select('event_type')
                .eq('business_id', authUser.business_id)
                .eq('employee_id', employeeId)
                .order('timestamp', { ascending: false })
                .limit(1)
                .maybeSingle();
            clockedIn = !!lastLog && (lastLog.event_type === 'CLOCK_IN' || lastLog.event_type === 'BREAK_END');
        }

        const { data: categories, error: catError } = await admin
            .from('OrderCategory')
            .select('category_id, category_name, cutoff_time, responsible_role, sort_order')
            .eq('business_id', authUser.business_id)
            .eq('is_active', true)
            .eq('is_archived', false)
            .order('sort_order', { ascending: true });
        if (catError) return errorResponse(catError.message, 400);

        const allowed = (categories ?? []).filter((c: any) => canOrderCategory(authUser, c));
        const onShift = shift
            ? await orderCategoryIdsOnShift(admin, authUser.business_id, shift.shift_id, allowed)
            : new Set<string>();

        const { data: reports } = allowed.length > 0
            ? await admin
                .from('OrderReport')
                .select('category_id, shift_id, confirmed_by, confirmed_at')
                .eq('business_id', authUser.business_id)
                .eq('order_date', today)
                .in('category_id', allowed.map((c: any) => c.category_id))
                .order('confirmed_at', { ascending: false })
            : { data: [] as any[] };

        const confirmerIds = [...new Set((reports ?? []).map((r: any) => r.confirmed_by).filter(Boolean))];
        const names: Record<string, string> = {};
        if (confirmerIds.length > 0) {
            const [{ data: users }, { data: employees }] = await Promise.all([
                admin.from('User').select('user_id, first_name, last_name').in('user_id', confirmerIds),
                admin.from('Employee').select('user_id, first_name, last_name').eq('business_id', authUser.business_id).in('user_id', confirmerIds),
            ]);
            for (const u of [...(users ?? []), ...(employees ?? [])] as any[]) {
                if (u.user_id) names[u.user_id] = `${u.first_name ?? ''} ${u.last_name ?? ''}`.trim();
            }
        }

        const result = allowed.map((c: any) => {
            // Newest first, so the first match is the latest confirmation.
            const latest = (reports ?? []).find((r: any) => r.category_id === c.category_id);
            const mine = (reports ?? []).find((r: any) => r.category_id === c.category_id && shift && r.shift_id === shift.shift_id);
            return {
                category_id: c.category_id,
                category_name: c.category_name,
                cutoff_time: c.cutoff_time ?? null,
                on_your_shift: onShift.has(c.category_id),
                confirmed_by_you_today: !!mine,
                ordered_today: latest ? {
                    by: latest.confirmed_by === authUser.user_id ? 'you' : (names[latest.confirmed_by] || 'a team member'),
                    at: latest.confirmed_at,
                } : null,
            };
        });

        return successResponse({
            date: today,
            shift_id: shift?.shift_id ?? null,
            clocked_in: clockedIn,
            categories: result,
        });
    } catch (err) {
        console.error('[daily-orders/manual GET]', err);
        return errorResponse('Internal server error', 500);
    }
}
