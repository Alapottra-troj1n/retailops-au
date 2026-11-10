import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { attachEmployeeNames } from '@/lib/employee-names';
import { requireRole, getAuthUser } from '@/lib/auth';
import { hasAccess, getScopedAuthUser } from '@/lib/permissions';
import { addDaysToDate, localDateOf } from '@/lib/business-time';
import {
    successResponse,
    errorResponse,
} from '@/lib/api-helpers';
import { LeaveRequest } from '@/types/database';
import {
    attachShiftConflicts,
    conflictLookupBounds,
    type ShiftConflict,
} from '@/lib/leave-logic';
import { toResponse } from '@/lib/action-result';
import { createLeaveRequest } from '@/lib/leave-actions';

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
        const supabase = await createClient();
        return toResponse(await createLeaveRequest(supabase, authUser, body));
    } catch (err: any) {
        return errorResponse(err.message, 500);
    }
}
