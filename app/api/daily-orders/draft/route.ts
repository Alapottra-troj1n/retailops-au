import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/auth';
import { successResponse, errorResponse } from '@/lib/api-helpers';

/**
 * POST /api/daily-orders/draft
 * Bulk save draft order items.
 * Access: Owner, Manager, Employee (Employee must be clocked in and editing today's date)
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requireRole('owner', 'manager', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json().catch(() => ({}));
        const { date, category_id, items } = body;

        if (!date || !category_id || !Array.isArray(items)) {
            return errorResponse('Missing required fields: date, category_id, items', 400);
        }

        const supabase = await createClient();

        // Employee checks
        if (authUser.role === 'employee' || authUser.role === 'manager') {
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

        // Prepare records to upsert
        const timestamp = new Date().toISOString();
        const recordsToUpsert = items.map((item: any) => ({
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
            shift_id: null, // Shared across business shifts for that date
        }));

        if (recordsToUpsert.length > 0) {
            // Perform bulk upsert (based on business_id + order_date + item_id unique constraint)
            const { error: upsertError } = await supabase
                .from('DailyOrderTask')
                .upsert(recordsToUpsert, {
                    onConflict: 'business_id,order_date,item_id'
                });

            if (upsertError) {
                console.error('[daily-orders/draft POST] Upsert error:', upsertError);
                return errorResponse(upsertError.message, 400);
            }
        }

        // Clean up any other DailyOrderTask records for this category/date that are NOT in the active draft anymore
        const itemIdsInDraft = items.map((item: any) => item.item_id);
        
        let deleteQuery = supabase
            .from('DailyOrderTask')
            .delete()
            .eq('business_id', authUser.business_id)
            .eq('order_date', date)
            .eq('category_id', category_id);

        if (itemIdsInDraft.length > 0) {
            deleteQuery = deleteQuery.not('item_id', 'in', `(${itemIdsInDraft.map(id => `'${id}'`).join(',')})`);
        }

        const { error: deleteError } = await deleteQuery;
        if (deleteError) {
            console.error('[daily-orders/draft POST] Cleanup error:', deleteError);
            // Non-blocking, return success anyway
        }

        // Auto-complete the corresponding shift checklist item if all tasks are complete
        const { data: shifts } = await supabase
            .from('Shift')
            .select('shift_id')
            .eq('business_id', authUser.business_id)
            .or(`shift_date.eq.${date},shift_date.eq.${date}T00:00:00`);

        if (shifts && shifts.length > 0) {
            const { autoUpdateChecklistStatus } = await import('@/lib/checklist-engine');
            for (const s of shifts) {
                await autoUpdateChecklistStatus(s.shift_id, category_id, supabase);
            }
        }

        return successResponse(null, 'Draft saved successfully');
    } catch (err) {
        console.error('[daily-orders/draft POST]', err);
        return errorResponse('Internal server error', 500);
    }
}
