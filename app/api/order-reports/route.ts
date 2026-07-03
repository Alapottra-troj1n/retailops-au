import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/auth';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { logAudit } from '@/lib/audit';
import { createNotification } from '@/lib/notifications';

/**
 * GET /api/order-reports
 * Retrieves permanent historical order reports for the business.
 * Access: Owner, Manager, Employee
 */
export async function GET(request: NextRequest) {
    try {
        const authUser = await requireRole('owner', 'manager', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const supabase = createAdminClient();
        const { data, error } = await supabase
            .from('AuditLog')
            .select('*')
            .eq('business_id', authUser.business_id)
            .eq('table_name', 'OrderReport')
            .order('changed_at', { ascending: false });

        if (error) return errorResponse(error.message, 400);

        const userIds = [...new Set((data ?? []).map((log: any) => log.changed_by).filter(Boolean))];
        const usersMap: Record<string, { first_name: string; last_name: string; role: string }> = {};
        if (userIds.length > 0) {
            const { data: users } = await supabase
                .from('User')
                .select('user_id, first_name, last_name, role')
                .in('user_id', userIds);

            if (users) {
                users.forEach((u: any) => {
                    usersMap[u.user_id] = {
                        first_name: u.first_name,
                        last_name: u.last_name,
                        role: u.role
                    };
                });
            }
        }

        const reports = (data ?? []).map((log: any) => {
            const payload = log.after_value || {};
            const userInfo = log.changed_by ? usersMap[log.changed_by] : null;
            return {
                id: log.audit_id,
                date: payload.date || log.changed_at.split('T')[0],
                categoryName: log.reason || payload.categoryName || 'Unknown Category',
                totalQuantity: payload.totalQuantity || 0,
                progress: payload.progress || 0,
                items: payload.items || [],
                confirmedAt: log.changed_at,
                confirmedBy: log.changed_by,
                confirmedByUserName: userInfo ? `${userInfo.first_name} ${userInfo.last_name}` : 'System',
                confirmedByUserRole: userInfo ? userInfo.role : ''
            };
        });

        return successResponse(reports);
    } catch (err: any) {
        console.error('[order-reports GET]', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * POST /api/order-reports
 * Saves a category order report and resets the checklist tasks for that category.
 * Access: Owner, Manager, Employee
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requireRole('owner', 'manager', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json().catch(() => ({}));
        const { date, categoryId, categoryName, totalQuantity, progress, items, shiftId } = body;

        if (!date || !categoryId || !categoryName) {
            return errorResponse('Missing required fields (date, categoryId, categoryName)', 400);
        }

        const activeItems = (items || []).filter((item: any) => item.completed);
        if (activeItems.length === 0) {
            return errorResponse('Cannot confirm an order with no selected items.', 400);
        }

        const hasInvalidItem = activeItems.some((item: any) => {
            const q = Number(item.quantity);
            return isNaN(q) || q <= 0;
        });

        if (hasInvalidItem) {
            return errorResponse('Order contains items with invalid or zero quantities.', 400);
        }

        // 1. Save Report in AuditLog (acts as the permanent reports table)
        await logAudit({
            businessId: authUser.business_id,
            tableName: 'OrderReport',
            recordId: categoryId,
            action: 'INSERT',
            changedBy: authUser.user_id,
            afterValue: {
                date,
                categoryName,
                totalQuantity,
                progress,
                items // [{ id, name, quantity, completed }]
            },
            reason: categoryName
        });

        // 2. Reset category daily tasks in DailyOrderTask table
        const supabase = createAdminClient();
        const { error: resetError } = await supabase
            .from('DailyOrderTask')
            .update({
                current_stock_qty: null,
                final_qty: null,
                suggested_qty: null,
                stock_status: 'not_checked',
                order_status: 'pending',
                ordered_by: null,
                ordered_at: null,
                comment_reason: null,
                order_reference: null
            })
            .eq('business_id', authUser.business_id)
            .eq('category_id', categoryId)
            .eq('order_date', date);

        if (resetError) {
            console.error('[order-reports POST] Failed to reset tasks:', resetError);
            return errorResponse(`Failed to reset checklist: ${resetError.message}`, 400);
        }

        // 3. Mark the corresponding shift checklist item as 'done'
        let targetShiftId = shiftId;
        if (!targetShiftId) {
            let shiftQuery = supabase
                .from('Shift')
                .select('shift_id')
                .eq('business_id', authUser.business_id)
                .or(`shift_date.eq.${date},shift_date.eq.${date}T00:00:00`);

            if (authUser.role === 'employee' && authUser.employee_id) {
                shiftQuery = shiftQuery.eq('employee_id', authUser.employee_id);
            }

            const { data: shifts } = await shiftQuery;
            if (shifts && shifts.length > 0) {
                targetShiftId = shifts[0].shift_id;
            }
        }

        if (targetShiftId) {
            const targetTaskText = `Order ${categoryName}`;
            const { data: checklistItem } = await supabase
                .from('ShiftChecklistItem')
                .select('checklist_item_id, status')
                .eq('shift_id', targetShiftId)
                .eq('task_text', targetTaskText)
                .maybeSingle();

            if (checklistItem) {
                await supabase
                    .from('ShiftChecklistItem')
                    .update({
                        status: 'done',
                        completed_by: authUser.user_id,
                        completed_at: new Date().toISOString()
                    })
                    .eq('checklist_item_id', checklistItem.checklist_item_id);
            }
        }

        // 4. Send notification if completed by an employee
        if (authUser.role === 'employee') {
            try {
                const { data: managers } = await supabase
                    .from('User')
                    .select('user_id')
                    .eq('business_id', authUser.business_id)
                    .in('role', ['manager', 'owner']);

                const managerUserIds = (managers ?? []).map((m: any) => m.user_id);
                if (managerUserIds.length > 0) {
                    const employeeName = `${authUser.first_name} ${authUser.last_name}`;
                    const confirmTime = new Date().toLocaleTimeString('en-AU', { hour: '2-digit', minute: '2-digit', hour12: false });
                    
                    await createNotification({
                        business_id: authUser.business_id,
                        user_ids: managerUserIds,
                        actor_id: authUser.user_id,
                        type: 'ORDER_CONFIRMED',
                        title: 'New Order Confirmed',
                        message: `🎉 Great job! ${employeeName} has submitted the ${categoryName} order successfully at ${confirmTime}.`,
                        entity_id: categoryId,
                        entity_type: 'order_category',
                        link_url: '/order-guide/reports'
                    });
                }
            } catch (notifyErr) {
                console.error('[order-reports POST] Failed to send order notification:', notifyErr);
            }
        }

        return successResponse({ saved: true, reset: true }, 'Order report successfully saved and checklist reset');
    } catch (err: any) {
        console.error('[order-reports POST]', err);
        return errorResponse('Internal server error', 500);
    }
}
