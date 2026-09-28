import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { requiresOrderShift } from '@/lib/order-guide-engine';
import { successResponse, errorResponse } from '@/lib/api-helpers';

/**
 * POST /api/daily-orders/finalize
 * Finalizes ordering for a category on a specific date.
 * Marks selected tasks as 'ordered', unselected tasks as 'not_required' (preserving 'issue' tasks),
 * and marks the corresponding shift checklist item as 'done'.
 * 
 * Access: Owner, Manager, or Employee (if clocked in and assigned to ordering)
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requirePermission('orders', 'write', 'owner', 'manager', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json().catch(() => ({}));
        const { category_id, date, shift_id, selected_task_ids = [], order_reference } = body;

        if (!category_id || !date) {
            return errorResponse('category_id and date are required', 400);
        }

        const supabase = await createClient();

        // 1. Fetch category to verify it exists and get its name
        const { data: category, error: catError } = await supabase
            .from('OrderCategory')
            .select('category_name')
            .eq('category_id', category_id)
            .eq('business_id', authUser.business_id)
            .maybeSingle();

        if (catError || !category) {
            return errorResponse('Category not found or access denied', 404);
        }

        // 2. Fetch all DailyOrderTask records for this category and date
        let query = supabase
            .from('DailyOrderTask')
            .select(`
                *,
                item:OrderGuideItem(min_stock_qty, max_stock_qty, default_order_qty)
            `)
            .eq('category_id', category_id)
            .eq('order_date', date)
            .eq('business_id', authUser.business_id);

        if (shift_id) {
            query = query.eq('shift_id', shift_id);
        }

        const { data: tasks, error: tasksError } = await query;
        if (tasksError || !tasks || tasks.length === 0) {
            return errorResponse('No ordering tasks found for this category and date', 404);
        }

        // 3. Everyone but the owner must be clocked in (requiresOrderShift)
        if (requiresOrderShift(authUser.role)) {
            if (!authUser.employee_id) {
                return errorResponse('Valid employee profile required', 401);
            }
            const { data: lastLog } = await supabase
                .from('AttendanceLog')
                .select('event_type')
                .eq('employee_id', authUser.employee_id)
                .order('timestamp', { ascending: false })
                .limit(1)
                .maybeSingle();

            const isClockedIn = lastLog && (lastLog.event_type === 'CLOCK_IN' || lastLog.event_type === 'BREAK_END');
            if (!isClockedIn) {
                return errorResponse('Access Denied: You must clock in before finalizing tasks.', 403);
            }
        }

        // 4. Update each daily order task
        const now = new Date().toISOString();
        const selectedSet = new Set(selected_task_ids);

        for (const task of tasks) {
            let nextStatus: 'ordered' | 'not_required' | 'issue' = 'not_required';
            let nextFinalQty: number | null = null;

            if (selectedSet.has(task.order_task_id)) {
                nextStatus = 'ordered';
                // Use final_qty, suggested_qty, default_order_qty, or fallback to 0
                nextFinalQty = task.final_qty !== null && task.final_qty !== undefined
                    ? Number(task.final_qty)
                    : (task.suggested_qty !== null && task.suggested_qty !== undefined
                        ? Number(task.suggested_qty)
                        : (task.item?.default_order_qty !== null && task.item?.default_order_qty !== undefined
                            ? Number(task.item.default_order_qty)
                            : 0));
            } else {
                // If it is already marked as 'issue' and has a reason, preserve it
                if (task.order_status === 'issue' && task.comment_reason?.trim()) {
                    nextStatus = 'issue';
                    nextFinalQty = task.final_qty;
                } else {
                    nextStatus = 'not_required';
                    nextFinalQty = null;
                }
            }

            const { error: updateError } = await supabase
                .from('DailyOrderTask')
                .update({
                    order_status: nextStatus,
                    final_qty: nextFinalQty,
                    ordered_by: authUser.user_id,
                    ordered_at: now,
                    order_reference: order_reference || task.order_reference,
                    comment_reason: nextStatus === 'issue' ? task.comment_reason : null,
                })
                .eq('order_task_id', task.order_task_id);

            if (updateError) {
                return errorResponse(`Failed to update task ${task.order_task_id}: ${updateError.message}`, 400);
            }
        }

        // 5. Update matching ShiftChecklistItem status to 'done'
        const targetTaskText = `Order ${category.category_name}`;
        
        // Find which shift_id we should use (prefer parameter shift_id, fallback to first task's shift_id, or search by date)
        let targetShiftId = shift_id || tasks[0].shift_id;
        
        if (!targetShiftId) {
            // Find shifts for today / this date for the employee / business
            let shiftQuery = supabase
                .from('Shift')
                .select('shift_id')
                .eq('business_id', authUser.business_id)
                .or(`shift_date.eq.${date},shift_date.eq.${date}T00:00:00`);

            if (requiresOrderShift(authUser.role) && authUser.employee_id) {
                shiftQuery = shiftQuery.eq('employee_id', authUser.employee_id);
            }

            const { data: shifts } = await shiftQuery;
            if (shifts && shifts.length > 0) {
                targetShiftId = shifts[0].shift_id;
            }
        }

        if (targetShiftId) {
            // The target may be a colleague's shift, which RLS (migration 044)
            // hides from a staff session; read and tick it with the admin
            // client, always scoped to this business. Match by the category
            // link first, then the legacy "Order <name>" text.
            const admin = createAdminClient();
            const { data: byCategory } = await admin
                .from('ShiftChecklistItem')
                .select('checklist_item_id, status')
                .eq('business_id', authUser.business_id)
                .eq('shift_id', targetShiftId)
                .eq('order_category_id', category_id)
                .maybeSingle();
            const { data: byText, error: checklistErr } = byCategory
                ? { data: byCategory, error: null }
                : await admin
                    .from('ShiftChecklistItem')
                    .select('checklist_item_id, status')
                    .eq('business_id', authUser.business_id)
                    .eq('shift_id', targetShiftId)
                    .eq('task_text', targetTaskText)
                    .maybeSingle();
            const checklistItem = byText;

            if (!checklistErr && checklistItem) {
                const { error: clUpdateErr } = await admin
                    .from('ShiftChecklistItem')
                    .update({
                        status: 'done',
                        completed_by: authUser.user_id,
                        completed_at: now
                    })
                    .eq('checklist_item_id', checklistItem.checklist_item_id);

                if (clUpdateErr) {
                    console.error('[FinalizeRoute] Failed to update ShiftChecklistItem:', clUpdateErr);
                }
            }
        }

        return successResponse({ finalized: true }, 'Order category successfully finalized');
    } catch (err) {
        console.error('[daily-orders/finalize POST]', err);
        return errorResponse('Internal server error', 500);
    }
}
