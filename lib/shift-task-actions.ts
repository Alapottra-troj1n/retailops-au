import type { SupabaseClient } from '@supabase/supabase-js';
import type { AuthUser } from '@/lib/auth';
import { getBusinessTimezone } from '@/lib/auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { createNotification } from '@/lib/notifications';
import { afterResponse } from '@/lib/after-response';
import { verifyOrderingTaskCompleteness, rememberRemovedTasks } from '@/lib/checklist-engine';
import { businessNow, hasShiftEnded, hasShiftStarted } from '@/lib/business-time';
import { isTaskWindowOpen } from '@/lib/roster-rules';
import { callerEmployeeId, canManageShiftTasks } from '@/lib/roster-guards';
import { actionFail, actionOk, type ActionResult } from '@/lib/action-result';
import { applySharedTaskStatus } from '@/lib/shop-task-server';
import { formatInTimezone } from '@/lib/timezone-utils';

/**
 * Updating and removing a task on a shift — the rules, outside the route.
 *
 * Moved from app/api/shift/[id]/checklist/[itemId]/route.ts so the owner's
 * WhatsApp assistant ticks and removes tasks through exactly the same checks
 * (compliance logs need a submission, Sales Entry cannot be ticked, ordering
 * tasks need their orders done, ...). See lib/action-result.ts. Every query
 * is scoped to the actor's business: the route passes the session client,
 * the assistant the admin client.
 */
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

export interface ShiftTaskUpdate {
    status?: 'pending' | 'done' | 'not_done' | 'not_applicable' | string;
    reason?: string | null;
    proof_image_url?: string | null;
    /** Shared timed task answered more than an hour after it was due (migration 069). */
    late_reason?: string | null;
    task_text?: string;
    instructions?: string | null;
    is_required?: boolean;
    proof_image_required?: boolean;
    sort_order?: number;
}

/** Caller has already been authorised (Task Management or My Shifts, write). */
export async function updateShiftTask(
    supabase: SupabaseClient,
    authUser: AuthUser,
    id: string,
    itemId: string,
    body: ShiftTaskUpdate
): Promise<ActionResult> {
    // 1. Fetch current item to check status and requirement
    const { data: currentItem, error: fetchError } = await supabase
        .from('ShiftChecklistItem')
        .select('*')
        .eq('checklist_item_id', itemId)
        .eq('shift_id', id)
        .eq('business_id', authUser.business_id)
        .single();

    if (fetchError || !currentItem) return actionFail(404, 'Item not found');

    // Check shift status and times
    const { data: shift, error: shiftError } = await supabase
        .from('Shift')
        .select('shift_status, start_time, end_time, business_id, employee_id')
        .eq('shift_id', id)
        .eq('business_id', authUser.business_id)
        .single();

    if (shiftError || !shift) return actionFail(404, 'Shift not found');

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
            return actionFail(404, 'Item not found');
        }
        if (!isTaskWindowOpen(shift, nowLocal)) {
            return actionFail(403, hasShiftStarted(shift, nowLocal)
                    ? 'This shift has finished — its tasks can no longer be updated.'
                    : 'Tasks can be ticked from four hours before the shift starts.');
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
                return actionFail(400, 'Cannot edit task details on a published shift once it has ended. Only status updates are allowed.');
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
        return actionFail(400, 'This task is a compliance log. Open the compliance form and submit it — it cannot be marked done directly.');
    }

    // 2b. A Sales Entry task is completed only by submitting the docket
    //     figures (PUT …/sales), and it cannot be skipped: no Done, Not
    //     Done or N/A from here, for anyone. The owner removes the task
    //     from the shift if it genuinely does not apply.
    if (currentItem.item_type === 'sales_entry') {
        if (body.status !== undefined && body.status !== currentItem.status) {
            return actionFail(400, 'This is a Sales Entry task. Upload the end-of-shift docket and submit the figures — it cannot be ticked or skipped.');
        }
        if (body.is_required === false) {
            return actionFail(400, 'A Sales Entry task is always required.');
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
                    if (!allowed) return actionFail(400, message || 'Incomplete ordering tasks');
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
                if (!allowed) return actionFail(400, message || 'Incomplete ordering tasks');
            }
            updates.status = body.status;
            updates.completed_by = authUser.user_id;
            updates.completed_at = new Date().toISOString();

            // Validate reason for required tasks marked 'not_done'
            if (currentItem.is_required && body.status === 'not_done' && !body.reason) {
                return actionFail(400, 'Reason is required when marking a required task as Not Done');
            }
        }
        if (body.reason !== undefined) updates.reason = body.reason;
        if (body.proof_image_url !== undefined) updates.proof_image_url = body.proof_image_url;
        if (body.status !== undefined && body.status !== 'done') {
            updates.proof_image_url = null;
        }
    }

    // 4. A shared task (a timed check or monthly task, migration 069) is
    //    answered once for the shop: its own rules, then the shared task and
    //    every shift's copy in one statement. Only non-status edits are left
    //    for this copy below.
    if (currentItem.shop_task_id && body.status !== undefined) {
        const shared = await applySharedTaskStatus({
            businessId: authUser.business_id,
            userId: authUser.user_id,
            shopTaskId: currentItem.shop_task_id,
            status: body.status,
            reason: body.reason ?? null,
            lateReason: body.late_reason ?? null,
            proofImageUrl: body.proof_image_url,
            nowLocal,
            timeOf: (iso) => formatInTimezone(iso, { hour: 'numeric', minute: '2-digit', hour12: true }, tz).toLowerCase(),
        });
        if (!shared.ok) return shared;
        for (const k of ['status', 'completed_by', 'completed_at', 'reason', 'proof_image_url']) delete updates[k];
    }

    const { data: item, error } = await supabase
        .from('ShiftChecklistItem')
        .update(updates)
        .eq('checklist_item_id', itemId)
        .eq('business_id', authUser.business_id)
        .select()
        .single();

    if (error) return actionFail(400, error.message);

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
                    .eq('business_id', shift.business_id)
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

    return actionOk(item, 'Task updated successfully');
}

/** Caller has already been authorised (Task Management, delete). */
export async function removeShiftTask(
    supabase: SupabaseClient,
    authUser: AuthUser,
    id: string,
    itemId: string
): Promise<ActionResult<null>> {
    // Check shift status and times
    const { data: shift, error: shiftError } = await supabase
        .from('Shift')
        .select('shift_status, start_time, end_time, business_id')
        .eq('shift_id', id)
        .eq('business_id', authUser.business_id)
        .single();

    if (shiftError || !shift) return actionFail(404, 'Shift not found');

    const tz = await getBusinessTimezone(shift.business_id);
    if (shift.shift_status === 'published' && hasShiftEnded(shift, businessNow(tz))) {
        return actionFail(400, 'Cannot modify checklist after the shift has completed.');
    }

    const { data: removed, error } = await supabase
        .from('ShiftChecklistItem')
        .delete()
        .eq('checklist_item_id', itemId)
        .eq('shift_id', id)
        .eq('business_id', authUser.business_id)
        .select('shift_id, attach_source, source_template_id, source_item_id, order_category_id');

    if (error) return actionFail(400, error.message);

    // A template task removed by hand must stay removed when the shift is
    // re-synced later (new day, new person, "Update upcoming shifts").
    await rememberRemovedTasks(supabase, shift.business_id, removed || [], authUser.user_id);

    return actionOk(null, 'Task removed successfully');
}
