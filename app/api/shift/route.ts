import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { toResponse } from '@/lib/action-result';
import { createShift } from '@/lib/shift-actions';
import { authoriseShiftRead, callerEmployeeId } from '@/lib/roster-guards';

/*
 * The roster's shift surface. Creating, editing, deleting, copying and
 * publishing shifts is ROSTER work and needs 'roster' (ROSTER_AUDIT.md 1.2):
 * "My Shifts" used to be accepted here too, which let a role meant for a
 * person's own shifts create, reassign and publish anyone's.
 *
 * Reads are scoped by what the caller holds — see authoriseShiftRead: the
 * roster sees every shift, Attendance sees published ones, and My Shifts sees
 * only the caller's own published shifts.
 */

/**
 * GET /api/shift
 *
 * List shifts based on filters
 * Access: Owner, Manager, Supervisor (read-only), Roster read; Attendance
 * (published only); My Shifts (own published only)
 */
export async function GET(request: NextRequest) {
    try {
        const auth = await authoriseShiftRead();
        if (!auth) return errorResponse('Unauthorized', 401);
        const { authUser, scope } = auth;

        const { searchParams } = new URL(request.url);
        const employee_id = searchParams.get('employee_id');
        const roster_id = searchParams.get('roster_id');
        const from_date = searchParams.get('from');
        const to_date = searchParams.get('to');

        const supabase = await createClient();

        let query = supabase
            .from('Shift')
            .select('*, Employee:employee_id(employee_id, first_name, last_name, role_title), Roster:roster_id(*), ShiftChecklistItem(status)')
            .eq('business_id', authUser.business_id)
            .order('shift_date', { ascending: false });

        if (scope !== 'all') query = query.eq('shift_status', 'published');
        if (scope === 'own') {
            const ownId = await callerEmployeeId(authUser, supabase);
            if (!ownId) return successResponse([], 'Found 0 shift(s)');
            query = query.eq('employee_id', ownId);
        }

        if (employee_id) query = query.eq('employee_id', employee_id);
        if (roster_id) query = query.eq('roster_id', roster_id);
        if (from_date) query = query.gte('shift_date', from_date);
        if (to_date) query = query.lte('shift_date', to_date);

        const { data: shifts, error } = await query;

        if (error) return errorResponse(error.message, 400);

        return successResponse(shifts, `Found ${shifts.length} shift(s)`);
    } catch (err) {
        console.error('List shifts error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * POST /api/shift
 *
 * Create a new shift
 * Access: Owner, Manager, Roster write
 *
 * Body:
 * {
 *   "employee_id": "uuid" (optional),
 *   "roster_id": "uuid" (optional),
 *   "shift_date": "2026-03-10",
 *   "start_time": "ISO_TIMESTAMP",
 *   "end_time": "ISO_TIMESTAMP",
 *   "shift_type": "morning" | "afternoon" | etc,
 *   "force": true,  // optional: create despite an OVERLAP. Never overrides approved leave.
 *   "correction": { "reason": "…" }  // required to add a shift that has already happened
 * }
 *
 * A shift that starts before now can only be added as a PAST SHIFT CORRECTION
 * (lib/past-shift-correction.ts): someone covered a shift nobody rostered.
 * It must be assigned to someone, is saved published (it happened), is
 * audited, sends no "you are rostered" notice, and refreshes that day's
 * pending timesheets.
 *
 * `roster_start` / `roster_end` are accepted and ignored: the roster a shift
 * belongs to is decided from its own date (9.3 — the screen's period used to
 * stretch a roster to the whole view).
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requirePermission('roster', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json();
        const supabase = await createClient();
        return toResponse(await createShift(supabase, authUser, body));
    } catch (err) {
        console.error('Create shift error:', err);
        return errorResponse('Internal server error', 500);
    }
}
