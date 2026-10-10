import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { attachEmployeeNames } from '@/lib/employee-names';
import { requireRole, getAuthUser } from '@/lib/auth';
import { hasAccess, getScopedAuthUser } from '@/lib/permissions';
import { addDaysToDate, localDateOf } from '@/lib/business-time';
import {
    successResponse,
    errorResponse,
    validateRequiredFields
} from '@/lib/api-helpers';
import { LeaveRequest, LeaveRequestInsert } from '@/types/database';
import {
    checkLeaveConflicts,
    attachShiftConflicts,
    conflictLookupBounds,
    formatLeaveRange,
    describeConflictDates,
    LeaveConflictCheckError,
    ROSTER_CHECK_FAILED_MESSAGE,
    type ShiftConflict,
} from '@/lib/leave-logic';
import { storagePathFromReference } from '@/lib/storage';
import { createNotification } from '@/lib/notifications';
import { calendarDays, maxLeaveHours } from '@/lib/leave-dates';

/**
 * GET /api/leave
 * 
 * List leave requests
 * Access: Owner, Manager, Employee (own)
 */
export async function GET(request: NextRequest) {
    try {
        // Scoped, so Staff holding a Leave add-on get the team list on
        // /manager/leave and still only their own on /employee/leave.
        const authUser = await getScopedAuthUser('leave', 'read');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { searchParams } = new URL(request.url);
        const employeeId = searchParams.get('employee_id');
        const status = searchParams.get('status');
        const scope = searchParams.get('scope');

        const supabase = await createClient();

        // Roster leave markers (ROSTER_AUDIT.md 7.7). Anyone who may read the
        // roster — a supervisor, or a custom/add-on role granted Roster — sees
        // colleagues' APPROVED leave on the grid, as who/which type/which days
        // only: no reason, no document, no hours, nothing pending or rejected.
        // Owners and managers fall through to the full list below as before.
        const isRosterReader =
            authUser.role === 'supervisor' || hasAccess(authUser.permissions, 'roster', 'read');
        if (
            scope === 'roster' &&
            status === 'approved' &&
            authUser.role !== 'owner' &&
            authUser.role !== 'manager' &&
            isRosterReader
        ) {
            let rosterQuery = supabase
                .from('LeaveRequest')
                .select('request_id, employee_id, start_date, end_date, status, LeaveType(name), Employee(first_name, last_name)')
                .eq('business_id', authUser.business_id)
                .eq('status', 'approved');
            if (employeeId) rosterQuery = rosterQuery.eq('employee_id', employeeId);
            const { data: rosterLeave, error: rosterErr } = await rosterQuery.order('start_date', { ascending: true });
            if (rosterErr) return errorResponse(rosterErr.message);
            // The Employee read policy hides colleagues from a custom session.
            return successResponse(await attachEmployeeNames(rosterLeave ?? [], authUser.business_id));
        }
        let query = supabase
            .from('LeaveRequest')
            .select('*, LeaveType(*), Employee(first_name, last_name)')
            .eq('business_id', authUser.business_id);

        // Security: Employees can only see their own leave. A custom role (or
        // an add-on) granted Leave reviews everyone's — PUT /api/leave/[id]
        // already lets it decide them, and the page cannot decide what it
        // cannot list.
        const canSeeAll =
            authUser.role === 'owner' ||
            authUser.role === 'manager' ||
            (authUser.role === 'custom' && hasAccess(authUser.permissions, 'leave', 'read'));
        if (!canSeeAll) {
            query = query.eq('employee_id', authUser.employee_id);
        } else if (employeeId) {
            query = query.eq('employee_id', employeeId);
        }

        if (status) {
            query = query.eq('status', status);
        }

        const { data, error } = await query.order('created_at', { ascending: false });

        if (error) return errorResponse(error.message);

        // Reviewers see each PENDING request with the shifts it sits on top
        // of, so the roster impact is visible before Approve — not after.
        // One batched Shift read for all pending rows, not one per card.
        // A LeaveRequest plus the embedded LeaveType/Employee the select joins in.
        type LeaveListRow = LeaveRequest & Record<string, unknown>;
        let rows: LeaveListRow[] = (data ?? []) as LeaveListRow[];
        // Anyone who can decide leave gets the conflicts — a custom role or
        // add-on at Add & edit or above included.
        const canDecideLeave =
            authUser.role === 'owner' ||
            authUser.role === 'manager' ||
            (authUser.role === 'custom' && hasAccess(authUser.permissions, 'leave', 'write'));
        if (canDecideLeave) {
            const pending = rows.filter(r => r.status === 'pending');
            const bounds = conflictLookupBounds(pending);
            if (bounds) {
                // One day earlier than the leave: an overnight shift that
                // STARTS the evening before and ends on a leave day overlaps
                // it too (ROSTER_AUDIT.md §6), and filtering on shift_date
                // alone missed it.
                const { data: shifts, error: shiftErr } = await supabase
                    .from('Shift')
                    .select('shift_id, employee_id, shift_date, start_time, end_time, shift_status')
                    .eq('business_id', authUser.business_id)
                    .in('employee_id', bounds.employeeIds)
                    .gte('shift_date', addDaysToDate(localDateOf(bounds.start), -1))
                    .lte('shift_date', bounds.end);

                if (shiftErr) {
                    // The list still loads; the card says the roster could not
                    // be checked rather than pretending it was clear. The
                    // approval route re-checks and refuses on failure anyway.
                    console.error('[leave] Roster lookup for pending requests failed:', shiftErr.message);
                }

                const withConflicts = attachShiftConflicts(pending, (shifts ?? []) as unknown as ShiftConflict[]);
                const byId = new Map(withConflicts.map(r => [r.request_id, r.conflicting_shifts]));
                rows = rows.map(r => r.status === 'pending'
                    ? { ...r, conflicting_shifts: byId.get(r.request_id) ?? [], roster_checked: !shiftErr }
                    : r
                );
            }
        }

        // A custom reviewer's session cannot read colleagues' Employee rows,
        // so their names come back empty — fill in just the names.
        if (canSeeAll && authUser.role === 'custom') {
            rows = await attachEmployeeNames(rows, authUser.business_id);
        }

        return successResponse(rows);
    } catch (err: any) {
        return errorResponse(err.message, 500);
    }
}

/**
 * POST /api/leave
 * 
 * Create a new leave request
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
export async function POST(request: NextRequest) {
    try {
        const authUser = await getAuthUser();
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json();
        const validationError = validateRequiredFields(body, ['leave_type_id', 'start_date', 'end_date', 'total_hours']);
        if (validationError) return errorResponse(validationError, 400);

        const { leave_type_id, start_date, end_date, total_hours, reason, employee_id, document_url } = body;

        // Security: Only owners/managers can request leave for others
        const targetEmployeeId = (authUser.role === 'owner' || authUser.role === 'manager')
            ? (employee_id || authUser.employee_id)
            : authUser.employee_id;

        // An owner has no Employee row of their own, so without employee_id
        // this used to reach the insert with a null employee and fail on the
        // constraint — an opaque database error for "who is this leave for?".
        if (!targetEmployeeId) {
            return errorResponse('employee_id is required', 400);
        }

        // The form checks these; the API did not, and it is the API that is
        // called from more than one form.
        const isDateKey = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
        if (!isDateKey(start_date) || !isDateKey(end_date)) {
            return errorResponse('Dates must be in YYYY-MM-DD format', 400);
        }
        if (end_date < start_date) {
            return errorResponse('End date cannot be before start date', 400);
        }
        const hours = Number(total_hours);
        if (!Number.isFinite(hours) || hours <= 0) {
            return errorResponse('Total hours must be greater than zero', 400);
        }
        // Only `> 0` was enforced, so a single day could carry any figure at
        // all — and payroll pays what is stored. Cap at every hour of every
        // day in the range; the precise figure stays the requester's.
        const maxHours = maxLeaveHours(start_date, end_date);
        if (hours > maxHours) {
            const days = calendarDays(start_date, end_date);
            return errorResponse(
                `Total hours cannot exceed ${maxHours} for ${days === 1 ? 'a single day' : `${days} days`} of leave`,
                400
            );
        }

        const supabase = await createClient();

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
            return errorResponse('Could not verify the leave type. Please try again.', 500);
        }
        if (!leaveType) {
            return errorResponse('Leave type not found', 400);
        }

        // Only a file uploaded through /api/upload/document is accepted. The
        // stored value is shown to a reviewer as "the document"; an arbitrary
        // URL there would be a link the reviewer is invited to click.
        let documentRef: string | null = null;
        if (document_url) {
            if (!storagePathFromReference('documents', String(document_url))) {
                return errorResponse('The supporting document must be uploaded through this app', 400);
            }
            documentRef = String(document_url);
        }
        if (leaveType.requires_doc && !documentRef) {
            return errorResponse('A supporting document is required for this leave type', 400);
        }

        // Rostered shifts in the range no longer refuse the request (that
        // used to be a 409 here, for drafts too). They are returned with it
        // and shown to the reviewer, who owns the roster and can act on them.
        // The check itself must succeed, though — "could not read the roster"
        // is not "no conflict".
        let conflicts: ShiftConflict[];
        try {
            conflicts = await checkLeaveConflicts(authUser.business_id, targetEmployeeId, start_date, end_date);
        } catch (checkErr) {
            if (checkErr instanceof LeaveConflictCheckError) return errorResponse(ROSTER_CHECK_FAILED_MESSAGE, 503);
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

        if (error) return errorResponse(error.message);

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

        return successResponse({ ...data, conflicting_shifts: conflicts }, message, 201);
    } catch (err: any) {
        return errorResponse(err.message, 500);
    }
}
