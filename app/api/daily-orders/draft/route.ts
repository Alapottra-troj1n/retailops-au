import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
// Order-task sync ticks the task on every shift of that day, including
// colleagues' — which RLS (migration 044) hides from a staff session.
// It runs after this route's own authorisation, scoped by shift ids read
// for the caller's business.
import { createAdminClient } from '@/lib/supabase/admin';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { requiresOrderShift } from '@/lib/order-guide-engine';
import { successResponse, errorResponse } from '@/lib/api-helpers';

/**
 * POST /api/daily-orders/draft
 * Bulk save draft order items.
 * Access: Owner, Manager, Employee (Employee must be clocked in and editing today's date)
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requirePermission('orders', 'write', 'owner', 'manager', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json().catch(() => ({}));
        const { date, category_id, items, shift_id } = body;

        if (!date || !category_id || !Array.isArray(items)) {
            return errorResponse('Missing required fields: date, category_id, items', 400);
        }

        // `item_id` values reach a PostgREST filter further down. Validate their shape
        // here so nothing caller-controlled can widen or escape that filter.
        const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        const malformed = items.find((it: any) => typeof it?.item_id !== 'string' || !UUID_RE.test(it.item_id));
        if (malformed) {
            return errorResponse('Invalid item_id: expected a UUID.', 400);
        }

        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
            return errorResponse('Invalid date: expected YYYY-MM-DD.', 400);
        }

        const supabase = await createClient();

        // Employee checks
        if (requiresOrderShift(authUser.role)) {
            if (!authUser.employee_id) {
                return errorResponse('Valid employee profile required.', 401);
            }

            // 1. Clock-in check
            const { data: lastLog } = await supabase
                .from('AttendanceLog')
                .select('event_type')
                .eq('employee_id', authUser.employee_id)
                .order('timestamp', { ascending: false })
                .limit(1)
                .maybeSingle();

            const isClockedIn = lastLog && (lastLog.event_type === 'CLOCK_IN' || lastLog.event_type === 'BREAK_END');
            if (!isClockedIn) {
                return errorResponse('Access Denied: You must clock in for your shift before you can save drafts.', 403);
            }

            // 2. Date mismatch check (Employee can only edit today's checklist)
            const { getBusinessTimezone } = await import('@/lib/auth');
            const { getDateInTimezone } = await import('@/lib/timezone-utils');
            const timezone = await getBusinessTimezone(authUser.business_id);
            const todayStr = getDateInTimezone(new Date().toISOString(), timezone);

            if (date !== todayStr) {
                return errorResponse('Access Denied: You can only save drafts for today\'s date.', 403);
            }
        }

        // 1. Fetch existing drafts for this business, date, category and shift
        let fetchQuery = supabase
            .from('DailyOrderTask')
            .select('order_task_id, item_id')
            .eq('business_id', authUser.business_id)
            .eq('order_date', date)
            .eq('category_id', category_id);

        if (shift_id) {
            fetchQuery = fetchQuery.eq('shift_id', shift_id);
        } else {
            fetchQuery = fetchQuery.is('shift_id', null);
        }

        const { data: existingDrafts, error: fetchError } = await fetchQuery;
        if (fetchError) {
            console.error('[daily-orders/draft POST] Fetch error:', fetchError);
            return errorResponse(fetchError.message, 400);
        }

        const existingMap = new Map();
        existingDrafts?.forEach((d: any) => {
            existingMap.set(d.item_id, d.order_task_id);
        });

        const toInsert: any[] = [];
        const toUpdate: any[] = [];
        const timestamp = new Date().toISOString();

        items.forEach((item: any) => {
            const taskId = existingMap.get(item.item_id);
            const record = {
                business_id: authUser.business_id,
                order_date: date,
                category_id,
                item_id: item.item_id,
                supplier_id: item.supplier_id || null,
                suggested_qty: item.suggested_qty !== undefined ? item.suggested_qty : null,
                current_stock_qty: item.current_stock_qty !== undefined ? item.current_stock_qty : null,
                final_qty: item.final_qty !== undefined ? item.final_qty : null,
                stock_status: item.stock_status || 'not_checked',
                order_status: item.order_status || 'pending',
                comment_reason: item.comment_reason || null,
                order_reference: item.order_reference || null,
                ordered_by: authUser.user_id,
                ordered_at: timestamp,
                shift_id: shift_id || null,
            };

            if (taskId) {
                toUpdate.push({ order_task_id: taskId, ...record });
            } else {
                toInsert.push(record);
            }
        });

        if (toInsert.length > 0) {
            const { error: insertError } = await supabase
                .from('DailyOrderTask')
                .insert(toInsert);
            if (insertError) {
                console.error('[daily-orders/draft POST] Insert error:', insertError);
                return errorResponse(insertError.message, 400);
            }
        }

        if (toUpdate.length > 0) {
            const { error: updateError } = await supabase
                .from('DailyOrderTask')
                .upsert(toUpdate, { onConflict: 'order_task_id' });
            if (updateError) {
                console.error('[daily-orders/draft POST] Update error:', updateError);
                return errorResponse(updateError.message, 400);
            }
        }

        // Clean up any other DailyOrderTask records for this category/date/shift that are NOT in the active draft anymore
        const itemIdsInDraft = items.map((item: any) => item.item_id);
        
        let deleteQuery = supabase
            .from('DailyOrderTask')
            .delete()
            .eq('business_id', authUser.business_id)
            .eq('order_date', date)
            .eq('category_id', category_id);

        if (shift_id) {
            deleteQuery = deleteQuery.eq('shift_id', shift_id);
        } else {
            deleteQuery = deleteQuery.is('shift_id', null);
        }

        if (itemIdsInDraft.length > 0) {
            // Pass the array through, rather than hand-building a filter string.
            // The previous form interpolated caller-supplied ids straight into the
            // PostgREST filter of a DELETE. The ids are UUID-validated above as well,
            // so this is belt and braces.
            deleteQuery = deleteQuery.not('item_id', 'in', `(${itemIdsInDraft.join(',')})`);
        }

        const { error: deleteError } = await deleteQuery;
        if (deleteError) {
            console.error('[daily-orders/draft POST] Cleanup error:', deleteError);
            // Non-blocking, return success anyway
        }

        let syncWarning: string | null = null;
        if (shift_id) {
            const admin = createAdminClient();
            // shift_id comes from the request body: confirm it is this
            // business's shift before touching its tasks with the admin client.
            const { data: ownShift } = await admin
                .from('Shift')
                .select('shift_id')
                .eq('shift_id', shift_id)
                .eq('business_id', authUser.business_id)
                .maybeSingle();
            if (!ownShift) return errorResponse('Shift not found', 404);
            const { autoUpdateChecklistStatus } = await import('@/lib/checklist-engine');
            const sync = await autoUpdateChecklistStatus(shift_id, category_id, admin);
            if (!sync.ok) {
                syncWarning = 'Draft saved, but the shift checklist could not be updated. Refresh before clocking out.';
            }
        }

        return successResponse(null, syncWarning ?? 'Draft saved successfully');
    } catch (err) {
        console.error('[daily-orders/draft POST]', err);
        return errorResponse('Internal server error', 500);
    }
}
