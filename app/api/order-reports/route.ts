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
        const authUser = await requireRole('owner');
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
        const { date, categoryId, categoryName, totalQuantity, progress, items, shiftId, proofImageUrl } = body;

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

        // Shift linkage.
        //
        // A report only clears the checklist task of the shift it is linked to, so
        // an unattached report from someone working a shift is a trap: they see
        // "confirmed", then get told at clock-out that the order is still pending.
        // The single confirmation screen takes the shift from the URL
        // (app/employee/orders/[categoryId]/page.tsx:38), so a bookmark, a shared
        // link or a deep link that dropped the param produced exactly that.
        //
        // Owners are exempt by design: they do not clock in or out, and the
        // categories they are responsible for never appear on an employee's
        // checklist (checklist-engine.ts:216-225 filters them at creation), so an
        // owner's shift-less order cannot strand anyone.
        if (authUser.role !== 'owner' && !shiftId) {
            return errorResponse(
                'This order must be confirmed against your shift. Please reopen it from your shift checklist.',
                400
            );
        }

        const supabase = createAdminClient();

        const payload = {
            date,
            categoryName,
            totalQuantity,
            progress,
            items, // [{ id, name, quantity, completed }]
            shiftId: shiftId || null,
            proofImageUrl: proofImageUrl || null
        };

        // 1. Save the report. This is the record the clock-out gate reads, so the
        //    write is FATAL — it previously went only to AuditLog through logAudit,
        //    which logs its error and carries on (lib/audit.ts:45). A failed write
        //    therefore reported success to the employee while no record existed, so
        //    the checklist task never completed and they were blocked at clock-out
        //    with nothing to explain why.
        //
        //    Re-confirming the same category/date/shift updates the existing row
        //    rather than erroring on the unique index.
        const { error: reportError } = await supabase
            .from('OrderReport')
            .upsert(
                {
                    business_id: authUser.business_id,
                    category_id: categoryId,
                    order_date: String(date).slice(0, 10),
                    shift_id: shiftId || null,
                    confirmed_by: authUser.user_id,
                    total_quantity: totalQuantity ?? null,
                    proof_image_url: proofImageUrl || null,
                    payload,
                    confirmed_at: new Date().toISOString()
                },
                { onConflict: 'business_id,category_id,order_date,shift_id' }
            );

        if (reportError) {
            console.error('[order-reports POST] Failed to save order report:', reportError.message);
            return errorResponse(
                'Could not save the order confirmation. Nothing has been recorded — please try again.',
                500
            );
        }

        // 2. Audit trail. Best-effort by design: this is now a genuine audit record
        //    rather than the primary store, so losing one must not fail the request.
        await logAudit({
            businessId: authUser.business_id,
            tableName: 'OrderReport',
            recordId: categoryId,
            action: 'INSERT',
            changedBy: authUser.user_id,
            afterValue: payload,
            reason: categoryName
        });

        // 3. Delete temporary category daily tasks in DailyOrderTask table (Clean up drafts)
        let deleteQuery = supabase
            .from('DailyOrderTask')
            .delete()
            .eq('business_id', authUser.business_id)
            .eq('category_id', categoryId)
            .eq('order_date', date);

        if (shiftId) {
            deleteQuery = deleteQuery.eq('shift_id', shiftId);
        } else {
            deleteQuery = deleteQuery.is('shift_id', null);
        }

        const { error: deleteError } = await deleteQuery;

        if (deleteError) {
            console.error('[order-reports POST] Failed to delete tasks:', deleteError);
            return errorResponse(`Failed to clean up checklist: ${deleteError.message}`, 400);
        }

        // 3. Mark the corresponding shift checklist item as 'done'
        let targetShiftId = shiftId;
        if (!targetShiftId && authUser.role !== 'owner') {
            let shiftQuery = supabase
                .from('Shift')
                .select('shift_id')
                .eq('business_id', authUser.business_id)
                .or(`shift_date.eq.${date},shift_date.eq.${date}T00:00:00`);

            if ((authUser.role === 'employee' || authUser.role === 'manager') && authUser.employee_id) {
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
                .select('checklist_item_id, status, proof_image_required, proof_image_url')
                .eq('shift_id', targetShiftId)
                .eq('task_text', targetTaskText)
                .maybeSingle();

            if (checklistItem) {
                if (checklistItem.proof_image_required && !proofImageUrl && !checklistItem.proof_image_url) {
                    return errorResponse('A proof image is required to finalize this category order.', 400);
                }

                await supabase
                    .from('ShiftChecklistItem')
                    .update({
                        status: 'done',
                        completed_by: authUser.user_id,
                        completed_at: new Date().toISOString(),
                        proof_image_url: proofImageUrl || checklistItem.proof_image_url || null
                    })
                    .eq('checklist_item_id', checklistItem.checklist_item_id);
            }
        }

        // 4. Send notification if completed by an employee or manager
        if (authUser.role === 'employee' || authUser.role === 'manager') {
            try {
                const { data: owners } = await supabase
                    .from('User')
                    .select('user_id')
                    .eq('business_id', authUser.business_id)
                    .eq('role', 'owner');

                const ownerUserIds = (owners ?? []).map((o: any) => o.user_id);
                if (ownerUserIds.length > 0) {
                    const actorName = `${authUser.first_name} ${authUser.last_name}`;
                    const confirmTime = new Date().toLocaleTimeString('en-AU', { hour: '2-digit', minute: '2-digit', hour12: false });

                    await createNotification({
                        business_id: authUser.business_id,
                        user_ids: ownerUserIds,
                        actor_id: authUser.user_id,
                        type: 'ORDER_CONFIRMED',
                        title: 'New Order Confirmed',
                        message: `🎉 Great job! ${actorName} has submitted the ${categoryName} order successfully at ${confirmTime}.`,
                        entity_id: categoryId,
                        entity_type: 'order_category',
                        link_url: '/owner/order-guide/reports'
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
