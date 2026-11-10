import type { SupabaseClient } from '@supabase/supabase-js';
import type { AuthUser } from '@/lib/auth';
import { getBusinessTimezone } from '@/lib/auth';
import { hasAccess } from '@/lib/permissions/modules';
import { createAdminClient } from '@/lib/supabase/admin';
import { logAudit } from '@/lib/audit';
import { deleteFile, storagePathFromReference } from '@/lib/storage';
import { createNotification } from '@/lib/notifications';
import { resyncShiftTasksSafely } from '@/lib/checklist-engine';
import { businessNow } from '@/lib/business-time';
import { futureShiftsOnly, notifyShiftsReleased, screenReleasableShifts, cancelPendingSwaps } from '@/lib/roster-release';
import {
    checkLeaveConflicts,
    formatLeaveRange,
    describeConflictDates,
    LeaveConflictCheckError,
    ROSTER_CHECK_FAILED_MESSAGE,
    type ShiftConflict,
} from '@/lib/leave-logic';
import { actionFail, actionOk, type ActionResult } from '@/lib/action-result';
import { validateRequiredFields } from '@/lib/api-helpers';
import { calendarDays, maxLeaveHours } from '@/lib/leave-dates';
import type { LeaveRequestInsert } from '@/types/database';

/**
 * Creating, deciding and deleting a leave request — the rules, outside the routes.
 *
 * Moved verbatim from app/api/leave/route.ts (POST) and app/api/leave/[id]/route.ts so the owner's WhatsApp
 * assistant runs exactly the same checks and side effects as the app (see
 * lib/action-result.ts). Every read and write is scoped to the actor's
 * business explicitly: the route passes the session client (RLS also
 * applies), the assistant passes the admin client (RLS does not), and the
 * business filter is what keeps tenants apart in the second case.
 */

/**
 * Move a request's hours into (`direction` 1) or out of (-1) PENDING on the
 * employee's balance for the year the leave falls in.
 *
 * Calendar year of the leave itself, sliced off the string. Via
 * `new Date(...).getFullYear()` a 1 January date resolves to the PREVIOUS
 * year on a host behind UTC, so approval and payroll read different balance
 * rows. Matches lib/payroll-engine.ts.
 *
 * Best-effort and loud: the status change it accompanies has already been
 * written, so a failure here is logged rather than thrown.
 */
async function movePendingHours(
    supabase: any,
    businessId: string,
    leave: { request_id: string; employee_id: string; leave_type_id: string; start_date: string; total_hours: number | string | null },
    direction: 1 | -1,
    context: string
): Promise<void> {
    const year = Number(String(leave.start_date).slice(0, 4));
    const hours = Number(leave.total_hours) || 0;
    const tag = `[leave/${leave.request_id}]`;

    const { data: balance, error: balanceError } = await supabase
        .from('LeaveBalance')
        .select('*')
        .eq('business_id', businessId)
        .eq('employee_id', leave.employee_id)
        .eq('leave_type_id', leave.leave_type_id)
        .eq('year', year)
        .maybeSingle();

    if (balanceError) {
        console.error(`${tag} ${context} but the balance could not be read: ${balanceError.message}`);
        return;
    }
    if (!balance) {
        // Silence here used to mean an approval that reserved nothing.
        console.error(
            `${tag} ${context} but employee ${leave.employee_id} has no ${year} balance for leave type ${leave.leave_type_id} — pending hours not tracked.`
        );
        return;
    }

    const { error: pendingError } = await supabase
        .from('LeaveBalance')
        .update({
            pending_hours: Number(Math.max(0, Number(balance.pending_hours || 0) + direction * hours).toFixed(2)),
            updated_at: new Date().toISOString()
        })
        .eq('balance_id', balance.balance_id);

    if (pendingError) {
        console.error(`${tag} Failed to update pending_hours: ${pendingError.message}`);
    }
}

export type LeaveDecisionStatus = 'approved' | 'rejected' | 'pending' | 'cancelled';

export interface LeaveDecisionInput {
    status: LeaveDecisionStatus;
    rejection_reason?: string | null;
    manager_note?: string | null;
    acknowledge_shift_conflicts?: boolean;
}

/**
 * The shifts approving `requestId` would take off the person's roster, after
 * the same screening decideLeave applies. For the WhatsApp assistant to show
 * the impact in its confirmation BEFORE the owner says YES — the app shows it
 * in the approval dialog. Throws LeaveConflictCheckError if it cannot tell.
 */
export async function previewLeaveRelease(
    db: SupabaseClient,
    businessId: string,
    leave: { employee_id: string; start_date: string; end_date: string }
): Promise<ShiftConflict[]> {
    const conflicts = await checkLeaveConflicts(businessId, leave.employee_id, leave.start_date, leave.end_date, db);
    const tz = await getBusinessTimezone(businessId);
    const nowLocal = businessNow(tz);
    const screened = await screenReleasableShifts(db, businessId, futureShiftsOnly(conflicts, nowLocal), nowLocal, tz);
    return screened.releasable;
}

/**
 * Approve, reject, cancel or re-open a leave request.
 * Caller has already been authorised for Leave write (route: requirePermission).
 */
export async function decideLeave(
    supabase: SupabaseClient,
    authUser: AuthUser,
    id: string,
    input: LeaveDecisionInput
): Promise<ActionResult> {
    const { status, rejection_reason, manager_note } = input;

    if (!['approved', 'rejected', 'pending', 'cancelled'].includes(status)) {
        return actionFail(400, 'Invalid status');
    }

    // 1. Fetch current leave request
    const { data: current, error: fetchError } = await supabase
        .from('LeaveRequest')
        .select('*')
        .eq('request_id', id)
        .eq('business_id', authUser.business_id)
        .single();

    if (fetchError || !current) {
        console.error('LeaveRequest fetch error:', fetchError);
        return actionFail(404, 'Leave request not found');
    }

    const targetEmployeeId = current.employee_id;
    let targetUserRole = 'employee';

    // Fetch target user's role to apply approval rules
    const { data: empData } = await supabase
        .from('Employee')
        .select('user_id')
        .eq('employee_id', targetEmployeeId)
        .eq('business_id', authUser.business_id)
        .single();

    if (empData?.user_id) {
        const { data: userData } = await supabase
            .from('User')
            .select('role')
            .eq('user_id', empData.user_id)
            .single();
        if (userData) {
            targetUserRole = userData.role;
        }
    }

    // 2. Validate approval logic
    // Rule: Managers/Owners cannot approve THEIR OWN leave
    if (authUser.employee_id === targetEmployeeId) {
        return actionFail(403, 'You cannot approve your own leave requests.');
    }

    // Rule: If the target is a manager (or owner), only owners can approve/reject
    if ((targetUserRole === 'manager' || targetUserRole === 'owner') && authUser.role !== 'owner') {
        return actionFail(403, 'Leave requests for Managers/Owners must be approved by an Owner.');
    }

    // Re-sending the status the request already holds is a no-op, not a
    // second application of it. Without this, approving an already-approved
    // request incremented the balance again every time the button was pressed.
    if (current.status === status) {
        return actionOk(current, `Leave request already ${status}`);
    }

    // 2b. Approving over rostered shifts — the roster impact is decided
    //     HERE, with the shifts in view, never silently.
    //
    //     Before this, approval never looked at the roster at all: leave
    //     asked for on Monday, a shift published on Tuesday, approval on
    //     Wednesday, and the person was both "on leave" and "rostered"
    //     with nothing flagging it (LEAVE_REPORT.md §2c).
    //
    //     Now: the shifts are fetched; if any exist the caller must have
    //     acknowledged them (the UI shows them and asks first; a caller
    //     that did not gets a 409 carrying the list); on approval those
    //     shifts are released back to the roster as unassigned BEFORE the
    //     leave is marked approved, so a failure part-way leaves a pending
    //     request with freed shifts — visible and retryable — rather than
    //     an approved absence with the person still on the roster.
    let conflicts: ShiftConflict[] = [];
    const releasedShiftIds: string[] = [];
    if (status === 'approved') {
        try {
            conflicts = await checkLeaveConflicts(authUser.business_id, targetEmployeeId, current.start_date, current.end_date, supabase);
        } catch (checkErr) {
            if (checkErr instanceof LeaveConflictCheckError) return actionFail(503, ROSTER_CHECK_FAILED_MESSAGE);
            throw checkErr;
        }

        // Only shifts that have NOT STARTED are released (policy B). Leave
        // approved after the fact must not rewrite the roster's history: a
        // past shift stays with the person it was rostered to, as the record
        // their timesheet and attendance are read against.
        const businessTz = await getBusinessTimezone(authUser.business_id);
        const nowLocal = businessNow(businessTz);
        conflicts = futureShiftsOnly(conflicts, nowLocal);
        // Nor a shift the person is already working: clocked in early or
        // ticked its tasks. Taking it off them would orphan the clock-in.
        try {
            const screened = await screenReleasableShifts(supabase, authUser.business_id, conflicts, nowLocal, businessTz);
            conflicts = screened.releasable;
        } catch (screenErr) {
            console.error(`[leave/${id}] Could not check whether rostered shifts are being worked:`, screenErr);
            return actionFail(503, ROSTER_CHECK_FAILED_MESSAGE);
        }

        if (conflicts.length > 0 && input.acknowledge_shift_conflicts !== true) {
            return actionFail(
                409,
                `Approving will leave ${conflicts.length} rostered shift${conflicts.length === 1 ? '' : 's'} uncovered on ${describeConflictDates(conflicts)}. Confirm to approve and release ${conflicts.length === 1 ? 'that shift' : 'those shifts'}.`,
                { conflicting_shifts: conflicts, requires_acknowledgement: true }
            );
        }

        if (conflicts.length > 0) {
            const shiftIds = conflicts.map(c => c.shift_id);
            const { error: releaseErr } = await supabase
                .from('Shift')
                .update({ employee_id: null, updated_at: new Date().toISOString() })
                .in('shift_id', shiftIds)
                .eq('business_id', authUser.business_id)
                // Still theirs: a shift reassigned meanwhile is left alone.
                .eq('employee_id', targetEmployeeId);

            if (releaseErr) {
                console.error(`[leave/${id}] Could not release rostered shifts before approving:`, releaseErr.message);
                return actionFail(500, 'Could not release the rostered shifts, so the leave was not approved. Please try again.');
            }
            releasedShiftIds.push(...shiftIds);
            // A swap offered on a released shift can no longer happen.
            await cancelPendingSwaps(supabase, authUser.business_id, null, shiftIds)
                .catch(err => console.error(`[leave/${id}] Could not cancel swaps on released shifts:`, err));
            // Now unassigned: drop role-restricted pending tasks, as for any reassignment.
            await resyncShiftTasksSafely(shiftIds, authUser.business_id, supabase);

            for (const c of conflicts) {
                await logAudit({
                    businessId: authUser.business_id,
                    tableName: 'Shift',
                    recordId: c.shift_id,
                    action: 'UPDATE',
                    changedBy: authUser.user_id,
                    beforeValue: { employee_id: c.employee_id, shift_date: c.shift_date, shift_status: c.shift_status },
                    afterValue: { employee_id: null },
                    reason: `Released from roster: leave request ${id} approved`,
                });
            }
        }
    }

    // 3. Update status and manager info
    const updateData: any = {
        status,
        reviewed_by: authUser.user_id,
        reviewed_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
    };

    if (status === 'rejected' && rejection_reason) {
        updateData.rejection_reason = rejection_reason;
    }

    // Optionally append a manager note to the reason field
    if (manager_note) {
        updateData.reason = current.reason ? `${current.reason}\n\nManager Note: ${manager_note}` : `Manager Note: ${manager_note}`;
    }

    const { data, error } = await supabase
        .from('LeaveRequest')
        .update(updateData)
        .eq('request_id', id)
        .eq('business_id', authUser.business_id)
        .select()
        .single();

    if (error) return actionFail(400, error.message);

    await logAudit({
        businessId: authUser.business_id,
        tableName: 'LeaveRequest',
        recordId: id,
        action: 'UPDATE',
        changedBy: authUser.user_id,
        beforeValue: current,
        afterValue: releasedShiftIds.length > 0 ? { ...data, released_shift_ids: releasedShiftIds } : data,
        reason: `Leave request ${status}`
    });

    // Tell the employee. Approved, rejected, or cancelled on their behalf
    // by someone else; nothing when they withdraw it themselves, and
    // nothing when there is no login to deliver to.
    if (empData?.user_id && empData.user_id !== authUser.user_id &&
        (status === 'approved' || status === 'rejected' || status === 'cancelled')) {
        try {
            const { data: leaveType } = await supabase
                .from('LeaveType')
                .select('name')
                .eq('leave_type_id', current.leave_type_id)
                .maybeSingle();
            const typeName = leaveType?.name ?? 'leave';
            const range = formatLeaveRange(current.start_date, current.end_date);

            let title: string;
            let message: string;
            if (status === 'approved') {
                title = 'Leave approved';
                const released = releasedShiftIds.length > 0
                    ? ` ${releasedShiftIds.length} rostered shift${releasedShiftIds.length === 1 ? '' : 's'} on ${describeConflictDates(conflicts)} ${releasedShiftIds.length === 1 ? 'was' : 'were'} taken off your roster.`
                    : '';
                message = `Your ${typeName} for ${range} was approved.${released}`;
            } else if (status === 'rejected') {
                title = 'Leave not approved';
                message = `Your ${typeName} for ${range} was not approved.${rejection_reason ? ` Reason: ${rejection_reason}` : ''}`;
            } else {
                title = 'Leave request cancelled';
                message = `Your ${typeName} for ${range} was cancelled by ${authUser.first_name || 'a manager'}.`;
            }

            await createNotification({
                business_id: authUser.business_id,
                user_ids: [empData.user_id],
                actor_id: authUser.user_id,
                type: status === 'approved' ? 'LEAVE_APPROVED' : 'LEAVE_REJECTED',
                title,
                message,
                entity_id: id,
                entity_type: 'leave_request',
                supabaseClient: supabase,
            });
        } catch (notifyErr) {
            console.error(`[leave/${id}] Failed to notify the employee of the outcome:`, notifyErr);
        }
    }

    // 4. Move the hours in or out of PENDING on the balance.
    //
    // ⚠️ THIS MUST NOT TOUCH `taken_hours`. It used to add the full
    // requested hours there on approval, and the payroll engine added them
    // AGAIN when it paid the leave — the same absence subtracted twice.
    //
    // The worse half was the underpayment. The engine pays
    // `min(requested, accrued - taken)`, so once approval had already
    // subtracted, the request's own hours were missing from its own balance:
    // 38 hours approved against a 40-hour balance paid TWO, recorded 36 as
    // unpaid, and said nothing. `taken_hours` is now moved in exactly one
    // place — the payroll run, for the hours it actually paid.
    //
    // `pending_hours` is the right column for "approved, not yet paid". It
    // existed, was written as 0 in four places and never incremented; the
    // payroll engine clears it as it settles each request.
    //
    // Leave a payroll has already settled is left alone: the engine cleared
    // its pending hours when it paid, so reversing here would subtract them
    // twice — the very shape of bug this change exists to remove.
    const alreadyPaid = Boolean(current.paid_in_payroll_id);
    const isBalanceMove = !alreadyPaid && (
        status === 'approved' ||
        (current.status === 'approved' && (status === 'rejected' || status === 'cancelled' || status === 'pending'))
    );

    if (isBalanceMove) {
        await movePendingHours(supabase, authUser.business_id, current, status === 'approved' ? 1 : -1, `Status set to ${status}`);
    }

    // The released shifts are now open: tell whoever builds the roster, so
    // they can be reassigned rather than discovered on the day.
    if (releasedShiftIds.length > 0) {
        const { data: who } = await supabase
            .from('Employee')
            .select('first_name, last_name')
            .eq('employee_id', targetEmployeeId)
            .eq('business_id', authUser.business_id)
            .maybeSingle();
        const name = [who?.first_name, who?.last_name].filter(Boolean).join(' ') || 'An employee';
        await notifyShiftsReleased(supabase, {
            businessId: authUser.business_id,
            shifts: conflicts,
            employeeName: name,
            why: `leave approved for ${formatLeaveRange(current.start_date, current.end_date)}`,
            actorUserId: authUser.user_id,
        });
    }

    const releasedNote = releasedShiftIds.length > 0
        ? ` — ${releasedShiftIds.length} shift${releasedShiftIds.length === 1 ? '' : 's'} released from the roster`
        : '';
    return actionOk(
        { ...data, released_shift_ids: releasedShiftIds },
        `Leave request ${status}${releasedNote}`
    );
}

/**
 * Delete a leave request.
 * Employees may delete their own PENDING request; owners, managers and Leave
 * "Full access" roles may delete anyone's (an owner's or manager's only by an owner).
 */
export async function deleteLeave(
    supabase: SupabaseClient,
    authUser: AuthUser,
    id: string
): Promise<ActionResult<null>> {
    // 1. Fetch to check permissions
    const { data: current, error: fetchError } = await supabase
        .from('LeaveRequest')
        .select('*')
        .eq('request_id', id)
        .eq('business_id', authUser.business_id)
        .single();

    if (fetchError || !current) return actionFail(404, 'Leave request not found');

    // Every caller is scoped to their own business, whatever their role.
    if (current.business_id !== authUser.business_id) return actionFail(404, 'Leave request not found');

    // Security: Employees can only delete their own PENDING requests.
    // A custom role or add-on at Leave "Full access" deletes like a
    // manager; View only and Add & edit cannot delete anyone else's.
    const isAdmin = authUser.role === 'owner' || authUser.role === 'manager';
    const canDeleteAny = isAdmin || hasAccess(authUser.permissions, 'leave', 'delete');
    if (!canDeleteAny) {
        if (current.employee_id !== authUser.employee_id) return actionFail(403, 'Forbidden');
        if (current.status !== 'pending') return actionFail(400, 'Cannot delete a processed leave request');
    }

    // Leave a payroll run has already paid is part of that run's record.
    // Deleting the row would leave the payslip pointing at nothing.
    if (current.paid_in_payroll_id) {
        return actionFail(400, 'This leave has been paid in a payroll run and cannot be deleted.');
    }

    // Deleting someone else's leave through a role grant: the same rule as
    // approving it — a manager's or owner's leave is the owner's to touch.
    const viaRoleGrant = !isAdmin && current.employee_id !== authUser.employee_id;
    if (viaRoleGrant) {
        const admin = createAdminClient();
        const { data: targetEmp } = await admin
            .from('Employee')
            .select('user_id')
            .eq('employee_id', current.employee_id)
            .maybeSingle();
        if (targetEmp?.user_id) {
            const { data: targetUser } = await admin
                .from('User')
                .select('role')
                .eq('user_id', targetEmp.user_id)
                .maybeSingle();
            if (targetUser?.role === 'manager' || targetUser?.role === 'owner') {
                return actionFail(403, 'Leave requests for Managers/Owners can only be deleted by an Owner.');
            }
        }
    }

    // The database's delete policy predates Leave grants and would match
    // no row here, reporting success for a delete that never happened. The
    // caller is authorised above and the row is checked to be in their
    // business, so the role-grant path deletes through the admin client.
    const deleteClient = viaRoleGrant ? createAdminClient() : supabase;
    const { data: deleted, error } = await deleteClient
        .from('LeaveRequest')
        .delete()
        .eq('request_id', id)
        .eq('business_id', authUser.business_id)
        .select('request_id');

    if (error) return actionFail(400, error.message);
    if (!deleted || deleted.length === 0) return actionFail(403, 'Forbidden');

    // An APPROVED request holds its hours in pending on the balance (see
    // decideLeave). Deleting it used to leave them there for good — the
    // employee's available balance stayed short by a leave that no longer existed.
    if (current.status === 'approved') {
        await movePendingHours(supabase, authUser.business_id, current, -1, 'Approved request deleted');
    }

    // The certificate has nothing to belong to any more. Best-effort: a
    // stray file is a smaller problem than a failed delete.
    if (current.document_url) {
        const path = storagePathFromReference('documents', String(current.document_url));
        if (path) {
            try {
                await deleteFile('documents', path);
            } catch (cleanupErr: any) {
                console.error(`[leave/${id}] Request deleted but its document was not removed: ${cleanupErr?.message ?? cleanupErr}`);
            }
        }
    }

    await logAudit({
        businessId: authUser.business_id,
        tableName: 'LeaveRequest',
        recordId: id,
        action: 'DELETE',
        changedBy: authUser.user_id,
        beforeValue: current,
        reason: 'Leave request deleted'
    });

    return actionOk(null, 'Leave request cancelled successfully');
}

/**
 * Create a new leave request (always pending; a reviewer decides it).
 * Access: Owner, Manager, Employee
 * 
 * Body:
 * {
 *   "leave_type_id": "uuid",
 *   "start_date": "2026-12-01",
 *   "end_date": "2026-12-05",
 *   "total_hours": 38,
 *   "reason": "Family trip",
 *   "employee_id": "uuid" (optional, for admin use),
 *   "document_url": "url" (optional)
 * }
 */
export async function createLeaveRequest(
    supabase: SupabaseClient,
    authUser: AuthUser,
    body: Record<string, any>
): Promise<ActionResult> {
    const validationError = validateRequiredFields(body, ['leave_type_id', 'start_date', 'end_date', 'total_hours']);
    if (validationError) return actionFail(400, validationError);

    const { leave_type_id, start_date, end_date, total_hours, reason, employee_id, document_url } = body;

    // Security: Only owners/managers can request leave for others
    const targetEmployeeId = (authUser.role === 'owner' || authUser.role === 'manager')
        ? (employee_id || authUser.employee_id)
        : authUser.employee_id;

    // An owner has no Employee row of their own, so without employee_id
    // this used to reach the insert with a null employee and fail on the
    // constraint — an opaque database error for "who is this leave for?".
    if (!targetEmployeeId) {
        return actionFail(400, 'employee_id is required');
    }

    // The form checks these; the API did not, and it is the API that is
    // called from more than one form.
    const isDateKey = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
    if (!isDateKey(start_date) || !isDateKey(end_date)) {
        return actionFail(400, 'Dates must be in YYYY-MM-DD format');
    }
    if (end_date < start_date) {
        return actionFail(400, 'End date cannot be before start date');
    }
    const hours = Number(total_hours);
    if (!Number.isFinite(hours) || hours <= 0) {
        return actionFail(400, 'Total hours must be greater than zero');
    }
    // Only `> 0` was enforced, so a single day could carry any figure at
    // all — and payroll pays what is stored. Cap at every hour of every
    // day in the range; the precise figure stays the requester's.
    const maxHours = maxLeaveHours(start_date, end_date);
    if (hours > maxHours) {
        const days = calendarDays(start_date, end_date);
        return actionFail(400, `Total hours cannot exceed ${maxHours} for ${days === 1 ? 'a single day' : `${days} days`} of leave`);
    }


    // The leave type must be one of THIS business's, and if it requires a
    // document the request must carry one. That rule lived only in the
    // two request forms, so a request created any other way — or with a
    // type switched after the file was cleared — landed in the queue with
    // nothing to review and the reviewer had no way to tell.
    const { data: leaveType, error: typeError } = await supabase
        .from('LeaveType')
        .select('leave_type_id, name, requires_doc')
        .eq('leave_type_id', leave_type_id)
        .eq('business_id', authUser.business_id)
        .maybeSingle();

    if (typeError) {
        console.error('[leave] LeaveType lookup failed:', typeError.message);
        return actionFail(500, 'Could not verify the leave type. Please try again.');
    }
    if (!leaveType) {
        return actionFail(400, 'Leave type not found');
    }

    // Only a file uploaded through /api/upload/document is accepted. The
    // stored value is shown to a reviewer as "the document"; an arbitrary
    // URL there would be a link the reviewer is invited to click.
    let documentRef: string | null = null;
    if (document_url) {
        if (!storagePathFromReference('documents', String(document_url))) {
            return actionFail(400, 'The supporting document must be uploaded through this app');
        }
        documentRef = String(document_url);
    }
    if (leaveType.requires_doc && !documentRef) {
        return actionFail(400, 'A supporting document is required for this leave type');
    }

    // Rostered shifts in the range no longer refuse the request (that
    // used to be a 409 here, for drafts too). They are returned with it
    // and shown to the reviewer, who owns the roster and can act on them.
    // The check itself must succeed, though — "could not read the roster"
    // is not "no conflict".
    let conflicts: ShiftConflict[];
    try {
        conflicts = await checkLeaveConflicts(authUser.business_id, targetEmployeeId, start_date, end_date, supabase);
    } catch (checkErr) {
        if (checkErr instanceof LeaveConflictCheckError) return actionFail(503, ROSTER_CHECK_FAILED_MESSAGE);
        throw checkErr;
    }

    const leaveData: LeaveRequestInsert = {
        business_id: authUser.business_id,
        employee_id: targetEmployeeId,
        leave_type_id,
        start_date,
        end_date,
        total_hours: hours,
        status: 'pending',
        reason: reason || null,
        reviewed_by: null,
        reviewed_at: null,
        rejection_reason: null,
        document_url: documentRef
    };

    const { data, error } = await supabase
        .from('LeaveRequest')
        .insert(leaveData)
        .select()
        .single();

    if (error) return actionFail(400, error.message);

    // Tell the people who decide it. Owners always; managers subject to
    // the business's "Notify Managers on Leave Requests" toggle, which
    // createNotification applies. A manager's (or owner's) own leave can
    // only be approved by an owner, so only owners hear about it — a
    // notification nobody can act on is noise.
    try {
        const { data: target } = await supabase
            .from('Employee')
            .select('first_name, last_name, user_id')
            .eq('employee_id', targetEmployeeId)
            .eq('business_id', authUser.business_id)
            .maybeSingle();

        let targetRole = 'employee';
        if (target?.user_id) {
            const { data: targetUser } = await supabase
                .from('User')
                .select('role')
                .eq('user_id', target.user_id)
                .maybeSingle();
            if (targetUser?.role) targetRole = targetUser.role;
        }
        const ownerOnly = targetRole === 'manager' || targetRole === 'owner';

        const { data: reviewers } = await supabase
            .from('User')
            .select('user_id')
            .eq('business_id', authUser.business_id)
            .in('role', ownerOnly ? ['owner'] : ['manager', 'owner']);

        const recipientIds = ((reviewers || []) as Array<{ user_id: string }>)
            .map(u => u.user_id)
            .filter((uid: string) => uid && uid !== authUser.user_id);

        if (recipientIds.length > 0) {
            const who = target ? `${target.first_name} ${target.last_name}`.trim() : 'An employee';
            const range = formatLeaveRange(start_date, end_date);
            const rostered = conflicts.length > 0
                ? ` They are rostered on ${describeConflictDates(conflicts)}.`
                : '';
            await createNotification({
                business_id: authUser.business_id,
                user_ids: recipientIds,
                actor_id: authUser.user_id,
                type: 'LEAVE_REQUESTED',
                title: 'Leave request',
                message: `${who} has requested ${leaveType.name ?? 'leave'} for ${range} (${hours}h).${rostered}`,
                entity_id: data.request_id,
                entity_type: 'leave_request',
                supabaseClient: supabase,
            });
        }
    } catch (notifyErr) {
        console.error('[leave] Failed to notify reviewers of a new request:', notifyErr);
    }

    const isSelf = targetEmployeeId === authUser.employee_id;
    const message = conflicts.length > 0
        ? `Leave request submitted. ${isSelf ? 'You are' : 'This employee is'} rostered on ${describeConflictDates(conflicts)} — the reviewer will see this before deciding.`
        : 'Leave request submitted successfully';

    return actionOk({ ...data, conflicting_shifts: conflicts }, message, 201);
}
