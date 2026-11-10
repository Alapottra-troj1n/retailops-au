import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { toResponse } from '@/lib/action-result';
import { deleteShift, updateShift } from '@/lib/shift-actions';
import { authoriseShiftRead, callerEmployeeId } from '@/lib/roster-guards';

/*
 * The roster's shift surface. Writing needs 'roster' (ROSTER_AUDIT.md 1.2) —
 * "My Shifts" is a person's OWN shifts and no longer edits anyone's. Reading
 * is scoped by authoriseShiftRead: My Shifts may read its own published shift.
 *
 * The write rules live in lib/shift-actions.ts, shared with the owner's
 * WhatsApp assistant.
 */

interface RouteParams {
    params: Promise<{ id: string }>;
}

/**
 * GET /api/shift/[id]
 *
 * Get a specific shift
 * Access: Owner, Manager, Supervisor (read-only), Roster read; Attendance
 * (published only); My Shifts (own published shift only)
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
    try {
        const auth = await authoriseShiftRead();
        if (!auth) return errorResponse('Unauthorized', 401);
        const { authUser, scope } = auth;

        const { id } = await params;
        const supabase = await createClient();

        const { data: shift, error } = await supabase
            .from('Shift')
            .select('*, Employee:employee_id(employee_id, first_name, last_name, role_title), Roster:roster_id(*)')
            .eq('shift_id', id)
            .eq('business_id', authUser.business_id)
            .single();

        if (error || !shift) return errorResponse('Shift not found', 404);

        // Out of scope reads look exactly like a missing shift.
        if (scope !== 'all' && shift.shift_status !== 'published') return errorResponse('Shift not found', 404);
        if (scope === 'own' && shift.employee_id !== (await callerEmployeeId(authUser, supabase))) {
            return errorResponse('Shift not found', 404);
        }

        return successResponse(shift);
    } catch (err) {
        console.error('Get shift error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * PUT /api/shift/[id]
 *
 * Update a shift
 * Access: Owner, Manager, Roster write
 *
 * Body:
 * {
 *   "employee_id": "uuid" | null,   // null unassigns (a reassignment to nobody)
 *   "start_time": "ISO_TIMESTAMP",
 *   "end_time": "ISO_TIMESTAMP",
 *   "shift_type": "morning",
 *   "force": true,                   // optional: save despite an OVERLAP; never overrides leave
 *   "correction": { "reason": "…" }  // required to change a shift that has already happened
 * }
 *
 * A change to the past — a published shift that has ended, or new times that
 * start before now — is a PAST SHIFT CORRECTION. It needs `correction.reason`
 * and passes the rules in lib/past-shift-correction.ts (owner, or a manager
 * the owner allowed; inside the unpaid window; no locked timesheet). It is
 * audited, nobody is told they have been "rostered", and that day's pending
 * timesheets are regenerated.
 *
 * `roster_id` is not taken from the body: the roster follows the shift's date
 * (4.7). `roster_start` / `roster_end` are ignored (9.3).
 */
export async function PUT(request: NextRequest, { params }: RouteParams) {
    try {
        const authUser = await requirePermission('roster', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const body = await request.json();
        const supabase = await createClient();
        return toResponse(await updateShift(supabase, authUser, id, body));
    } catch (err) {
        console.error('Update shift error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * DELETE /api/shift/[id]
 *
 * Delete a shift
 * Access: Owner, Manager, Roster full access
 */
export async function DELETE(request: NextRequest, { params }: RouteParams) {
    try {
        const authUser = await requirePermission('roster', 'delete', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const supabase = await createClient();
        return toResponse(await deleteShift(supabase, authUser, id));
    } catch (err) {
        console.error('Delete shift error:', err);
        return errorResponse('Internal server error', 500);
    }
}
