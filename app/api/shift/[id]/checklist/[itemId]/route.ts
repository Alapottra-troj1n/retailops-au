import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { createNotification } from '@/lib/notifications';
import { afterResponse } from '@/lib/after-response';
import { getBusinessTimezone } from '@/lib/auth';
import { requireAnyPermission, requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { verifyOrderingTaskCompleteness, rememberRemovedTasks } from '@/lib/checklist-engine';
import { businessNow, hasShiftEnded, hasShiftStarted } from '@/lib/business-time';
import { isTaskWindowOpen } from '@/lib/roster-rules';
import { callerEmployeeId, canManageShiftTasks } from '@/lib/roster-guards';

/*
 * A shift's task list belongs to TASK MANAGEMENT, not to the roster.
 *
 * Rostering someone and deciding what they must do on that shift are two
 * different jobs, and an owner grants them separately: "Roster: Full access"
 * publishes and staffs the roster, and adding tasks to a shift needs Task
 * Management on top. 'shifts' stays alongside it on the PATCH only, because
 * this is also how a person works through the checklist on their OWN shift —
 * and only their own, while it is on (ROSTER_AUDIT.md 1.3, 9.6). Removing a
 * task needs Task Management.
 */
/**
 * PATCH /api/shift/[id]/checklist/[itemId]
 * 
 * Update a shift checklist item status or metadata
 * Access: Owner, Manager, or the Assigned Employee
 */
export async function PATCH(
    request: NextRequest,
    { params }: { params: Promise<{ id: string; itemId: string }> }
) {
    try {
        const authUser = await requireAnyPermission(['checklists', 'shifts'], 'write', 'owner', 'manager', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id, itemId } = await params;
        const body = await request.json();
        const supabase = await createClient();

        // 1. Fetch current item to check status and requirement
        const { data: currentItem, error: fetchError } = await supabase
            .from('ShiftChecklistItem')
            .select('*')
            .eq('checklist_item_id', itemId)
            .eq('shift_id', id)
            .eq('business_id', authUser.business_id)
            .single();

        if (fetchError || !currentItem) return errorResponse('Item not found', 404);

        // Check shift status and times
        const { data: shift, error: shiftError } = await supabase
            .from('Shift')
            .select('shift_status, start_time, end_time, business_id, employee_id')
            .eq('shift_id', id)
            .eq('business_id', authUser.business_id)
            .single();

        if (shiftError || !shift) return errorResponse('Shift not found', 404);

        const tz = await getBusinessTimezone(shift.business_id);
        const nowLocal = businessNow(tz);

        // Staff (and 'My Shifts' roles) tick only THEIR OWN published shift
        // (1.3), and only while it is on: from four hours before the start to
        // sixteen hours after the end, by the business's clock — the same
        // window the My Shifts screen offers (9.6). Anyone
        // could tick a colleague's tasks, or next week's, before.
        if (!canManageShiftTasks(authUser, 'write')) {
            const ownId = await callerEmployeeId(authUser, supabase);
            if (!ownId || shift.employee_id !== ownId || shift.shift_status !== 'published') {
                return errorResponse('Item not found', 404);
            }
            if (!isTaskWindowOpen(shift, nowLocal)) {
                return errorResponse(
                    hasShiftStarted(shift, nowLocal)
                        ? 'This shift has finished — its tasks can no longer be updated.'
                        : 'Tasks can be ticked from four hours before the shift starts.',
                    403
                );
            }
        }

        if (shift.shift_status === 'published') {
            if (hasShiftEnded(shift, nowLocal)) {
                // Check if attempting structural edits (only status/reason are allowed after shift ends)
                if (
                    body.task_text !== undefined ||
                    body.instructions !== undefined ||
                    body.is_required !== undefined ||
                    body.proof_image_required !== undefined ||
                    body.sort_order !== undefined
                ) {
                    return errorResponse('Cannot edit task details on a published shift once it has ended. Only status updates are allowed.', 400);
                }
            }
        }

        // 2. A compliance task is completed by FILLING THE LOG IN, never by
        //    ticking it.
        //
        // The employee's screen routes the Done button into the form, but that
        // is a courtesy of one client. This route is the actual gate, and it was
        // open: a manager on the roster or attendance screen — neither of which
        // knows what a compliance task is — could set status 'done' on an item
        // with no compliance_submission_id behind it. That writes a record
        // asserting a check was carried out with nothing recorded, which is the
        // precise failure this module exists to prevent, and it is unfalsifiable
        // afterwards because the row looks identical to a genuine one.
        //
        // submitComplianceLog() completes the item itself, through the admin
        // client, so a real submission is unaffected. 'not_done' and
        // 'not_applicable' stay open — a fridge out of service is a legitimate
        // answer, and 'not_done' already demands a reason.
        if (
            currentItem.item_type === 'compliance_log' &&
            body.status === 'done' &&
            !currentItem.compliance_submission_id
        ) {
            return errorResponse(
                'This task is a compliance log. Open the compliance form and submit it — it cannot be marked done directly.',
                400
            );
        }

        // 2b. A Sales Entry task is completed only by submitting the docket
        //     figures (PUT …/sales), and it cannot be skipped: no Done, Not
        //     Done or N/A from here, for anyone. The owner removes the task
        //     from the shift if it genuinely does not apply.
        if (currentItem.item_type === 'sales_entry') {
            if (body.status !== undefined && body.status !== currentItem.status) {
                return errorResponse(
                    'This is a Sales Entry task. Upload the end-of-shift docket and submit the figures — it cannot be ticked or skipped.',
                    400
                );
            }
            if (body.is_required === false) {
                return errorResponse('A Sales Entry task is always required.', 400);
            }
        }

        // 3. Authorization & Validation
        const isManager = authUser.role === 'owner' || authUser.role === 'manager';
        const updates: any = { updated_at: new Date().toISOString() };

        if (isManager) {
            // Managers can update everything
            if (body.task_text !== undefined) updates.task_text = body.task_text;
            if (body.instructions !== undefined) updates.instructions = body.instructions;
            if (body.is_required !== undefined) updates.is_required = body.is_required;
            if (body.proof_image_required !== undefined) updates.proof_image_required = body.proof_image_required;
            if (body.sort_order !== undefined) updates.sort_order = body.sort_order;
            if (body.status !== undefined) {
                updates.status = body.status;
                if (body.status !== 'pending') {
                    if (body.status === 'done') {
                        const { allowed, message } = await verifyOrderingTaskCompleteness(
                            {
                                task_text: currentItem.task_text,
                                source_template_id: currentItem.source_template_id,
                                business_id: currentItem.business_id,
                                shift_id: currentItem.shift_id,
                                current_status: currentItem.status,
                                order_category_id: currentItem.order_category_id ?? null,
                                instructions: currentItem.instructions ?? null
                            },
                            supabase
                        );
                        if (!allowed) return errorResponse(message || 'Incomplete ordering tasks', 400);
                    }
                    updates.completed_by = authUser.user_id;
                    updates.completed_at = new Date().toISOString();
                } else {
                    updates.completed_by = null;
                    updates.completed_at = null;
                }
            }
            if (body.reason !== undefined) updates.reason = body.reason;
            if (body.proof_image_url !== undefined) updates.proof_image_url = body.proof_image_url;
            if (body.status !== undefined && body.status !== 'done') {
                updates.proof_image_url = null;
            }
        } else {
            // Employees can only update status and reason
            if (body.status !== undefined) {
                if (body.status === 'done') {
                    const { allowed, message } = await verifyOrderingTaskCompleteness(
                        {
                            task_text: currentItem.task_text,
                            source_template_id: currentItem.source_template_id,
                            business_id: currentItem.business_id,
                            shift_id: currentItem.shift_id,
                            current_status: currentItem.status,
                            order_category_id: currentItem.order_category_id ?? null,
                            instructions: currentItem.instructions ?? null
                        },
                        supabase
                    );
                    if (!allowed) return errorResponse(message || 'Incomplete ordering tasks', 400);
                }
                updates.status = body.status;
                updates.completed_by = authUser.user_id;
                updates.completed_at = new Date().toISOString();

                // Validate reason for required tasks marked 'not_done'
                if (currentItem.is_required && body.status === 'not_done' && !body.reason) {
                    return errorResponse('Reason is required when marking a required task as Not Done', 400);
                }
            }
            if (body.reason !== undefined) updates.reason = body.reason;
            if (body.proof_image_url !== undefined) updates.proof_image_url = body.proof_image_url;
            if (body.status !== undefined && body.status !== 'done') {
                updates.proof_image_url = null;
            }
        }

        const { data: item, error } = await supabase
            .from('ShiftChecklistItem')
            .update(updates)
            .eq('checklist_item_id', itemId)
            .select()
            .single();

        if (error) return errorResponse(error.message, 400);

        // The status enum says 'not_applicable'; this compared 'na', so the
        // N/A alert never fired (5.12).
        //
        // Only on a change of status, so re-saving a reason doesn't re-alert.
        // Looked up and sent with the admin client: staff save their own tasks
        // through their cookie client, which can't be relied on to see the
        // owner's User row. Sent AFTER the response (lib/after-response.ts):
        // the person's tap returns at once, and the platform keeps the
        // function alive until the owners' pushes are out.
        const statusChanged = item.status !== currentItem.status;
        if (statusChanged && (item.status === 'not_done' || item.status === 'not_applicable')) {
            await afterResponse('task status notification', async () => {
                const admin = createAdminClient();
                const [{ data: shiftWithEmployee }, { data: owners }] = await Promise.all([
                    admin
                        .from('Shift')
                        .select('shift_id, Employee:employee_id(first_name, last_name)')
                        .eq('shift_id', id)
                        .single(),
                    admin
                        .from('User')
                        .select('user_id')
                        .eq('business_id', shift.business_id)
                        .eq('role', 'owner'),
                ]);

                const employee = shiftWithEmployee?.Employee;
                const employeeName = employee
                    ? `${(employee as any).first_name} ${(employee as any).last_name}`.trim()
                    : 'An employee';

                // An owner marking a task themselves doesn't need telling.
                const ownerUserIds = (owners || [])
                    .map((o: { user_id: string }) => o.user_id)
                    .filter((uid: string) => uid !== authUser.user_id);

                if (ownerUserIds.length > 0) {
                    const isNa = item.status === 'not_applicable';
                    await createNotification({
                        business_id: shift.business_id,
                        user_ids: ownerUserIds,
                        actor_id: authUser.user_id,
                        type: isNa ? 'CHECKLIST_TASK_NA' : 'CHECKLIST_TASK_NOT_DONE',
                        title: isNa ? 'Task Marked N/A' : 'Task Marked Not Done',
                        message: isNa
                            ? `${employeeName} marked task "${item.task_text}" as N/A. Reason: "${item.reason || 'No reason provided'}"`
                            : `${employeeName} marked task "${item.task_text}" as not done. Reason: "${item.reason || 'No reason provided'}"`,
                        entity_id: `${id}:${itemId}`,
                        entity_type: 'checklist_item',
                        link_url: `/attendance?shift_id=${id}`,
                        supabaseClient: admin,
                    });
                }
            });
        }

        return successResponse(item, 'Task updated successfully');
    } catch (err) {
        console.error('Update shift task error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * DELETE /api/shift/[id]/checklist/[itemId]
 * 
 * Remove an item from a shift's checklist
 * Access: Owner, Manager
 */
export async function DELETE(
    request: NextRequest,
    { params }: { params: Promise<{ id: string; itemId: string }> }
) {
    try {
        const authUser = await requirePermission('checklists', 'delete', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id, itemId } = await params;
        const supabase = await createClient();

        // Check shift status and times
        const { data: shift, error: shiftError } = await supabase
            .from('Shift')
            .select('shift_status, start_time, end_time, business_id')
            .eq('shift_id', id)
            .eq('business_id', authUser.business_id)
            .single();

        if (shiftError || !shift) return errorResponse('Shift not found', 404);

        const tz = await getBusinessTimezone(shift.business_id);
        if (shift.shift_status === 'published' && hasShiftEnded(shift, businessNow(tz))) {
            return errorResponse('Cannot modify checklist after the shift has completed.', 400);
        }

        const { data: removed, error } = await supabase
            .from('ShiftChecklistItem')
            .delete()
            .eq('checklist_item_id', itemId)
            .eq('shift_id', id)
            .select('shift_id, attach_source, source_template_id, source_item_id, order_category_id');

        if (error) return errorResponse(error.message, 400);

        // A template task removed by hand must stay removed when the shift is
        // re-synced later (new day, new person, "Update upcoming shifts").
        await rememberRemovedTasks(supabase, shift.business_id, removed || [], authUser.user_id);

        return successResponse(null, 'Task removed successfully');
    } catch (err) {
        console.error('Remove shift task error:', err);
        return errorResponse('Internal server error', 500);
    }
}
