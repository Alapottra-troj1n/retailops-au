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
 * PATCH /api/daily-orders/[id]
 * Update a single DailyOrderTask — current stock, final qty, order status.
 * Handles both existing and virtual IDs (via upsert).
 * Access: Owner, Manager, Clocked-in Employee (editing today's date)
 */
export async function PATCH(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authUser = await requirePermission('orders', 'write', 'owner', 'manager', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const body = await request.json();
        const supabase = await createClient();

        // 1. Resolve date and timezone constraints
        const { getBusinessTimezone } = await import('@/lib/auth');
        const { getDateInTimezone } = await import('@/lib/timezone-utils');

        const timezone = await getBusinessTimezone(authUser.business_id);
        const todayStr = getDateInTimezone(new Date().toISOString(), timezone);

        const orderDate = body.order_date || todayStr;
        const categoryId = body.category_id;
        const itemId = body.item_id || id;

        // 2. Employee checks (must be clocked in and editing today's date)
        if (requiresOrderShift(authUser.role)) {
            if (!authUser.employee_id) {
                return errorResponse('Valid employee profile required.', 401);
            }

            // Clock-in check
            const { data: lastLog } = await supabase
                .from('AttendanceLog')
                .select('event_type')
                .eq('employee_id', authUser.employee_id)
                .order('timestamp', { ascending: false })
                .limit(1)
                .maybeSingle();

            const isClockedIn = lastLog && (lastLog.event_type === 'CLOCK_IN' || lastLog.event_type === 'BREAK_END');
            if (!isClockedIn) {
                return errorResponse('Access Denied: You must clock in for your shift before you can update stock counts or complete tasks.', 403);
            }

            // Date mismatch check
            if (orderDate !== todayStr) {
                return errorResponse('Access Denied: You can only edit ordering checklists for today\'s date.', 403);
            }
        }

        // 3. Try to fetch the existing task by order_task_id OR by (item_id + order_date)
        let { data: task } = await supabase
            .from('DailyOrderTask')
            .select(`
                *,
                item:OrderGuideItem(min_stock_qty, max_stock_qty, default_order_qty)
            `)
            .eq('order_task_id', id)
            .eq('business_id', authUser.business_id)
            .maybeSingle();

        if (!task) {
            // Try fetching by item_id and order_date
            const { data: taskByItem } = await supabase
                .from('DailyOrderTask')
                .select(`
                    *,
                    item:OrderGuideItem(min_stock_qty, max_stock_qty, default_order_qty)
                `)
                .eq('item_id', itemId)
                .eq('order_date', orderDate)
                .eq('business_id', authUser.business_id)
                .maybeSingle();
            
            task = taskByItem;
        }

        // Fetch original item details if no task row exists yet
        let itemInfo = task?.item;
        if (!itemInfo) {
            const { data: item } = await supabase
                .from('OrderGuideItem')
                .select('min_stock_qty, max_stock_qty, default_order_qty')
                .eq('item_id', itemId)
                .eq('business_id', authUser.business_id)
                .maybeSingle();
            
            itemInfo = item;
        }

        if (!itemInfo) {
            return errorResponse('Product item not found in order guide', 404);
        }

        // 4. Validate: Issue requires a reason
        const orderStatus = body.order_status || (task ? task.order_status : 'pending');
        if (orderStatus === 'issue' && !body.comment_reason?.trim() && !(task && task.comment_reason?.trim())) {
            return errorResponse('A reason is required when marking an order as Issue', 400);
        }

        // 5. Calculate suggested quantities
        let suggested_qty = task ? task.suggested_qty : null;
        let stock_status  = task ? task.stock_status : 'not_checked';
        let current_stock_qty = task ? task.current_stock_qty : null;

        if (body.current_stock_qty !== undefined) {
            if (body.current_stock_qty === null || body.current_stock_qty === '') {
                current_stock_qty = null;
                suggested_qty = null;
                stock_status = 'not_checked';
            } else {
                current_stock_qty = Number(body.current_stock_qty);
                const { calculateSuggestedQty } = await import('@/lib/order-guide-utils');
                const calc = calculateSuggestedQty(
                    itemInfo as any,
                    current_stock_qty
                );
                suggested_qty = calc.suggestedQty;
                stock_status  = calc.stockStatus;
            }
        }

        let final_qty = task ? task.final_qty : null;
        if (body.final_qty !== undefined) {
            final_qty = (body.final_qty === null || body.final_qty === '') ? null : Number(body.final_qty);
        }

        const isBeingActioned = body.order_status && body.order_status !== 'pending';

        const updateData = {
            business_id: authUser.business_id,
            order_date: orderDate,
            category_id: categoryId || task?.category_id,
            item_id: itemId,
            supplier_id: body.supplier_id || task?.supplier_id || null,
            current_stock_qty,
            final_qty,
            suggested_qty,
            stock_status,
            order_status: orderStatus,
            comment_reason: body.comment_reason !== undefined ? body.comment_reason : (task ? task.comment_reason : null),
            order_reference: body.order_reference !== undefined ? body.order_reference : (task ? task.order_reference : null),
            ordered_by: isBeingActioned ? authUser.user_id : (task ? task.ordered_by : null),
            ordered_at: isBeingActioned ? new Date().toISOString() : (task ? task.ordered_at : null),
            shift_id: null
        };

        // 6. Perform UPSERT based on unique conflict business_id + order_date + item_id
        const { data: updated, error: updateError } = await supabase
            .from('DailyOrderTask')
            .upsert(
                task ? { ...updateData, order_task_id: task.order_task_id } : updateData,
                { onConflict: 'business_id,order_date,item_id' }
            )
            .select()
            .single();

        if (updateError) return errorResponse(updateError.message, 400);

        // 7. Auto-complete corresponding shift checklist items if all complete
        const { data: shifts } = await supabase
            .from('Shift')
            .select('shift_id')
            .eq('business_id', authUser.business_id)
            .or(`shift_date.eq.${orderDate},shift_date.eq.${orderDate}T00:00:00`);

        if (shifts && shifts.length > 0) {
            const { autoUpdateChecklistStatus } = await import('@/lib/checklist-engine');
            for (const s of shifts) {
                const sync = await autoUpdateChecklistStatus(s.shift_id, updated.category_id, createAdminClient());
                if (!sync.ok) {
                    console.error(`[daily-orders/:id PATCH] Checklist sync failed for shift ${s.shift_id}:`, sync.error);
                }
            }
        }

        return successResponse(updated, 'Order task updated');
    } catch (err) {
        console.error('[daily-orders/:id PATCH]', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * DELETE /api/daily-orders/[id]
 * Delete a single DailyOrderTask.
 * Access: Owner, Manager
 */
export async function DELETE(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authUser = await requirePermission('orders', 'delete', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const supabase = await createClient();

        // 1. Fetch details before deleting
        const { data: task, error: fetchError } = await supabase
            .from('DailyOrderTask')
            .select(`
                category_id,
                order_date,
                category:OrderCategory(category_name)
            `)
            .eq('order_task_id', id)
            .eq('business_id', authUser.business_id)
            .maybeSingle();

        if (fetchError) return errorResponse(fetchError.message, 400);
        if (!task) return errorResponse('Order task not found', 404);

        // 2. Delete the record
        const { error: deleteError } = await supabase
            .from('DailyOrderTask')
            .delete()
            .eq('order_task_id', id)
            .eq('business_id', authUser.business_id);

        if (deleteError) return errorResponse(deleteError.message, 400);

        // 3. Update status on dependent shift checklists
        const { count, error: countError } = await supabase
            .from('DailyOrderTask')
            .select('*', { count: 'exact', head: true })
            .eq('category_id', task.category_id)
            .eq('order_date', task.order_date)
            .eq('business_id', authUser.business_id);

        if (!countError && (count === 0 || count === null)) {
            // The day's list for this category is now empty, so its order
            // task goes too — but only where nothing has happened yet: pending
            // tasks with no proof or form, on shifts that have not started by
            // the business clock. Matched on order_category_id first.
            const categoryName = (task.category as any)?.category_name;
            if (categoryName && task.category_id) {
                const { removePendingOrderTasksOnDay } = await import('@/lib/checklist-engine');
                try {
                    await removePendingOrderTasksOnDay(
                        [{ category_id: task.category_id, category_name: categoryName }],
                        String(task.order_date).slice(0, 10),
                        authUser.business_id,
                        supabase
                    );
                } catch (removeErr) {
                    console.error('[daily-orders/:id DELETE] Failed to remove pending order tasks:', removeErr);
                }
            }
        } else {
            // Auto update checklist status because tasks count is > 0 but some items might have changed
            const { data: shifts } = await supabase
                .from('Shift')
                .select('shift_id')
                .eq('business_id', authUser.business_id)
                .or(`shift_date.eq.${task.order_date},shift_date.eq.${task.order_date}T00:00:00`);

            if (shifts && shifts.length > 0) {
                const { autoUpdateChecklistStatus } = await import('@/lib/checklist-engine');
                for (const s of shifts) {
                    const sync = await autoUpdateChecklistStatus(s.shift_id, task.category_id, createAdminClient());
                    if (!sync.ok) {
                        console.error(`[daily-orders/:id DELETE] Checklist sync failed for shift ${s.shift_id}:`, sync.error);
                    }
                }
            }
        }

        return successResponse(null, 'Order task deleted successfully');
    } catch (err) {
        console.error('[daily-orders/:id DELETE]', err);
        return errorResponse('Internal server error', 500);
    }
}
