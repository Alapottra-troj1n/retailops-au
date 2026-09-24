import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getBusinessTimezone } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { getDateInTimezone, getTimeInTimezone } from '@/lib/timezone-utils';
import { buildEmployeeRoster, validateRange } from '@/lib/employee-roster';

interface RouteParams {
    params: Promise<{ id: string }>;
}

/** YYYY-MM-DD plus or minus whole days. */
function shiftDate(date: string, days: number): string {
    return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/**
 * GET /api/employees/[id]/roster?from=YYYY-MM-DD&to=YYYY-MM-DD
 *
 * One employee's shifts for a date range, each matched to what they actually
 * clocked, plus a summary of the range. The employee profile's Roster tab asks
 * for exactly the week, fortnight or month on screen.
 *
 * WHY A RANGE AND NOT THE WHOLE HISTORY
 *   The tab used to call /api/shift?employee_id=… with no dates: every shift
 *   the person had ever worked, each joined to its full Roster row, all in one
 *   response — slow for a long-serving employee, and silently capped at
 *   PostgREST's 1000 rows. A range is the pagination: one period per request,
 *   at most MAX_RANGE_DAYS, and only the columns the tab draws.
 *
 * Access: Owner, Manager, or a custom role with Roster read.
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
    try {
        const authUser = await requirePermission('roster', 'read', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const { searchParams } = new URL(request.url);
        const from = searchParams.get('from');
        const to = searchParams.get('to');

        const rangeError = validateRange(from, to);
        if (rangeError) return errorResponse(rangeError, 400);

        const supabase = await createClient();

        // Everything in ONE round of parallel reads — the tenant check, the
        // timezone, the shifts and the clock events do not depend on each
        // other. Run one after another they made this slower than the
        // all-history call it replaced, despite returning a seventh of the data.
        //
        // The attendance window is in UTC and deliberately wide — two days
        // before to two days after — so it needs no timezone up front and still
        // covers every Australian offset, a shift that crosses midnight, and an
        // early clock-in the evening before. Anything outside the range simply
        // matches no shift and falls outside every day, so it is never shown.
        const [employeeRes, timezone, shiftsRes, logsRes] = await Promise.all([
            // The employee must be in the caller's business — the tenant guard.
            supabase
                .from('Employee')
                .select('employee_id')
                .eq('employee_id', id)
                .eq('business_id', authUser.business_id)
                .maybeSingle(),
            getBusinessTimezone(authUser.business_id),
            supabase
                .from('Shift')
                .select('shift_id, shift_date, start_time, end_time, shift_type, shift_status, ShiftChecklistItem(status)')
                .eq('business_id', authUser.business_id)
                .eq('employee_id', id)
                .gte('shift_date', from!)
                .lt('shift_date', shiftDate(to!, 1))
                .order('start_time', { ascending: true }),
            supabase
                .from('AttendanceLog')
                .select('event_type, timestamp')
                .eq('business_id', authUser.business_id)
                .eq('employee_id', id)
                .in('event_type', ['CLOCK_IN', 'CLOCK_OUT'])
                .gte('timestamp', `${shiftDate(from!, -2)}T00:00:00Z`)
                .lt('timestamp', `${shiftDate(to!, 3)}T00:00:00Z`)
                .order('timestamp', { ascending: true }),
        ]);

        // Checked before anything is built from the rest, so another business's
        // employee id returns nothing — not an empty roster that implies it exists.
        if (!employeeRes.data) return errorResponse('Employee not found', 404);
        if (shiftsRes.error) return errorResponse(shiftsRes.error.message, 400);
        if (logsRes.error) return errorResponse(logsRes.error.message, 400);

        const nowIso = new Date().toISOString();
        const roster = buildEmployeeRoster({
            from: from!,
            to: to!,
            shifts: shiftsRes.data ?? [],
            logs: logsRes.data ?? [],
            timezone,
            nowLocal: `${getDateInTimezone(nowIso, timezone)}T${getTimeInTimezone(nowIso, timezone).slice(0, 5)}`,
        });

        return successResponse({ ...roster, timezone });
    } catch (err) {
        console.error('Employee roster error:', err);
        return errorResponse('Internal server error', 500);
    }
}
