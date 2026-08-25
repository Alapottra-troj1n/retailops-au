import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { logAudit } from '@/lib/audit';
import { priceIntervals, rateTypeFor } from '@/lib/timesheet-engine';
import { resolveRateForDate } from '@/lib/rate-history';
import { createBusinessTimestamp, resolveTimezone } from '@/lib/timezone-utils';

interface RouteParams {
    params: Promise<{ id: string }>;
}

/** A stored timesheet row, limited to what repricing reads. */
type TimesheetRow = {
    timesheet_id: string;
    business_id: string;
    employee_id: string;
    date: string;
    actual_start: string | null;
    actual_end: string | null;
    actual_hours: number | null;
    break_hours: number | null;
};

/**
 * Recompute `gross_pay`, `hourly_rate` and `rate_type` for a timesheet whose
 * hours have been corrected.
 *
 * Uses the engine's own `priceIntervals` / `rateTypeFor` and the shared
 * `resolveRateForDate`, so a corrected row is priced exactly as generation would
 * have priced it — day multipliers, evening overlay and midnight splitting
 * included. Reimplementing any of that here would put a second copy of the pay
 * formula in the codebase, which is how these two engines drifted before.
 */
async function repriceTimesheet(
    supabase: Awaited<ReturnType<typeof createClient>>,
    current: TimesheetRow,
    updates: Record<string, unknown>
): Promise<{ values: Record<string, unknown> } | { error: string }> {
    const date = String(current.date).slice(0, 10);

    const pick = <T,>(field: string, fallback: T): T =>
        (field in updates ? updates[field] as T : fallback);

    const startTime = pick<string | null>('actual_start', current.actual_start);
    const endTime = pick<string | null>('actual_end', current.actual_end);
    const breakHours = Number(pick<number | null>('break_hours', current.break_hours) ?? 0);

    // Nothing to price against. A row with no worked window is a $0 record row
    // (Absent / On Leave); leave it alone rather than inventing a figure.
    if (!startTime || !endTime) return { values: {} };

    const { data: employee, error: empError } = await supabase
        .from('Employee')
        .select(`
            employee_id,
            Business:business_id(timezone),
            EmployeeRateHistory(weekday_rate, saturday_multiplier, sunday_multiplier, public_holiday_multiplier, evening_rate, evening_start_time, evening_end_time, effective_from, effective_to)
        `)
        .eq('employee_id', current.employee_id)
        .eq('business_id', current.business_id)
        .single();

    // Repricing must not fail open. Writing the hours while leaving stale pay in
    // place is the exact defect this exists to close, so refuse the edit instead.
    if (empError || !employee) {
        return { error: 'Could not load the employee pay rates needed to reprice this timesheet.' };
    }

    const businessRel = (employee as Record<string, unknown>).Business;
    const business = Array.isArray(businessRel) ? businessRel[0] : businessRel;
    const timezone = resolveTimezone((business as { timezone?: string | null } | undefined)?.timezone);

    const { data: holidayRows } = await supabase
        .from('PublicHoliday')
        .select('date')
        .eq('business_id', current.business_id)
        .gte('date', date)
        .lte('date', getNextDateString(date));

    const publicHolidays = (holidayRows ?? []).map((h: { date: string }) => h.date);

    // Stored as business-local wall-clock "HH:mm:ss" — the same convention
    // processDay writes them in — so they are re-anchored in the business's zone,
    // never the server's.
    const start = new Date(createBusinessTimestamp(date, String(startTime).slice(0, 5), timezone));
    let end = new Date(createBusinessTimestamp(date, String(endTime).slice(0, 5), timezone));

    // An end at or before the start is an overnight shift, not a negative one.
    if (end <= start) end = new Date(createBusinessTimestamp(getNextDateString(date), String(endTime).slice(0, 5), timezone));

    const spanHours = Math.max(0, (end.getTime() - start.getTime()) / 3_600_000);

    // An explicitly supplied `actual_hours` is the manager's correction and wins;
    // otherwise the paid duration is the span less the logged breaks.
    const paidHours = 'actual_hours' in updates
        ? Math.max(0, Number(updates.actual_hours) || 0)
        : Math.max(0, spanHours - breakHours);

    if (!Number.isFinite(paidHours)) {
        return { error: 'actual_hours must be a number.' };
    }

    // Priced from the start instant forward for the paid duration, so the day and
    // evening banding follow where the work actually sat in the clock.
    const paidEnd = new Date(start.getTime() + paidHours * 3_600_000);
    const resolved = resolveRateForDate(
        (employee as { EmployeeRateHistory?: unknown }).EmployeeRateHistory,
        date
    );

    const { grossPay } = priceIntervals(
        paidHours > 0 ? [{ start, end: paidEnd }] : [],
        resolved.rate,
        timezone,
        publicHolidays
    );

    return {
        values: {
            actual_hours: Number(paidHours.toFixed(2)),
            gross_pay: Number(grossPay.toFixed(2)),
            hourly_rate: Number(resolved.rate?.weekday_rate ?? 0),
            rate_type: rateTypeFor(start, timezone, publicHolidays),
        },
    };
}

/** Calendar-label arithmetic, in UTC so it cannot drift on a host behind UTC. */
function getNextDateString(dateStr: string): string {
    const d = new Date(`${dateStr}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().split('T')[0];
}

/**
 * GET /api/timesheets/[id]
 * 
 * Get a single timesheet by ID
 * Access: Owner, Manager
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
    try {
        const authUser = await requirePermission('timesheets', 'read', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const supabase = await createClient();

        const { data: timesheet, error } = await supabase
            .from('TimeSheet')
            .select(`
                *,
                Employee:employee_id(employee_id, first_name, last_name, role_title)
            `)
            .eq('timesheet_id', id)
            .eq('business_id', authUser.business_id)
            .single();

        if (error || !timesheet) return errorResponse('Timesheet not found', 404);

        return successResponse(timesheet);
    } catch (err) {
        console.error('Get timesheet error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * PUT /api/timesheets/[id]
 * 
 * Approve, reject, or manually adjust a timesheet
 * Access: Owner, Manager
 * 
 * Body:
 * {
 *   "status": "approved" | "rejected" | "pending",
 *   "actual_hours": number,
 *   "gross_pay": number,
 *   "notes": "string",
 *   "flags": "string"
 * }
 */
export async function PUT(request: NextRequest, { params }: RouteParams) {
    try {
        const authUser = await requirePermission('timesheets', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const body = await request.json();

        const supabase = await createClient();

        // 1. Fetch current record to check for 'locked' status
        // Note: In our types, 'locked' isn't on the enum yet, but used in the logic reqs.
        // We will assume 'approved' is the final state for this phase, or check a separate flag.
        const { data: current, error: findError } = await supabase
            .from('TimeSheet')
            .select('*')
            .eq('timesheet_id', id)
            .eq('business_id', authUser.business_id)
            .single();

        if (findError || !current) return errorResponse('Timesheet not found', 404);

        // Validate manager self-approval
        if (authUser.role === 'manager' && current.employee_id === authUser.employee_id) {
            if (body.status && body.status !== 'pending' && body.status !== current.status) {
                return errorResponse('Managers cannot approve or reject their own timesheets', 403);
            }
        }

        // 2. Approval locks the record.
        //
        // Regeneration already refuses to overwrite an approved timesheet
        // (app/api/timesheets/generate/route.ts), so allowing a direct PUT to do
        // it would lock the front door and leave the side door open. An approval
        // that can be silently edited afterwards is not an approval — it is an
        // employment record and a payroll input.
        //
        // Un-approving is the deliberate way back: set status to 'pending' first,
        // which is auditable, then edit.
        const isApproved = current.status === 'approved';
        const isUnapproving = body.status === 'pending';

        if (isApproved && !isUnapproving) {
            return errorResponse(
                'This timesheet is approved and cannot be edited. Set it back to pending first if it needs correcting.',
                409
            );
        }

        if (isUnapproving && authUser.role !== 'owner') {
            return errorResponse('Only an owner can return an approved timesheet to pending.', 403);
        }

        // 3. Prepare updates — ALLOWLIST, not a spread of the request body.
        //
        // This was `{ ...body }`, so whatever the client sent was written:
        // `business_id` (moving the record to another tenant), `employee_id`
        // (reassigning someone's hours to a different person), `approved_by`,
        // anything. Correcting a mis-clock is why this route exists; changing who
        // the hours belong to is not.
        const EDITABLE = [
            'actual_start',
            'actual_end',
            'actual_hours',
            'break_hours',
            'overtime_hours',
            'status',
            'notes',
        ] as const;

        const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
        for (const field of EDITABLE) {
            if (field in body) updates[field] = body[field];
        }

        // 3.1 Corrected hours must move the money.
        //
        // `gross_pay` and `hourly_rate` are deliberately NOT client-editable — but
        // nothing recomputed them either, so an edit changed the hours and left the
        // pay behind. A manager fixing a mis-clock from 4h to 8h saw the timesheet
        // update, and `generatePayroll` went on to pay `ts.gross_pay`: the original
        // four hours. The row openly contradicted itself and the employee was
        // short-paid.
        //
        // Repriced server-side with the shared engine helpers, so these figures
        // follow the same day multipliers, evening overlay and midnight splitting
        // that produced them in the first place.
        const HOURS_FIELDS = ['actual_start', 'actual_end', 'actual_hours', 'break_hours'] as const;
        const hoursChanged = HOURS_FIELDS.some(f => f in body);

        if (hoursChanged) {
            const repriced = await repriceTimesheet(supabase, current, updates);
            if ('error' in repriced) return errorResponse(repriced.error, 400);
            Object.assign(updates, repriced.values);
        }

        if (!['pending', 'approved', 'rejected'].includes(updates.status ?? current.status)) {
            return errorResponse('Invalid status. Use "pending", "approved" or "rejected".', 400);
        }

        if (updates.status === 'approved') {
            updates.approved_by = authUser.user_id;
            updates.approved_at = new Date().toISOString();
        }

        // Returning to pending clears the approval rather than leaving a stale
        // approver stamped on an editable record.
        if (isUnapproving) {
            updates.approved_by = null;
            updates.approved_at = null;
        }

        const { data: updated, error: updateError } = await supabase
            .from('TimeSheet')
            .update(updates)
            .eq('timesheet_id', id)
            // Scoped on the write itself, not just the fetch above — that was
            // check-then-act.
            .eq('business_id', authUser.business_id)
            .select()
            .single();

        if (updateError) return errorResponse(updateError.message, 400);

        /**
         * Approving locks hours for pay; reopening unlocks them. Payroll, Leave,
         * Employee and the visitor log all write an audit row for changes of that
         * weight — this route wrote none, so the one question an audit asks about
         * a timesheet ("who approved it, and when?") had no answer beyond a
         * mutable `approved_by` column that a later edit overwrites.
         *
         * `beforeValue` carries the fields this route can actually change, so the
         * entry shows what moved rather than just that something did.
         *
         * Deliberately after the write and not awaited into the response path's
         * success: logAudit swallows its own errors, and a failed audit insert
         * must not turn a completed approval into a 500.
         */
        await logAudit({
            businessId: authUser.business_id,
            tableName: 'TimeSheet',
            recordId: id,
            action: 'UPDATE',
            changedBy: authUser.user_id,
            beforeValue: {
                status: current.status,
                actual_hours: current.actual_hours,
                actual_start: current.actual_start,
                actual_end: current.actual_end,
                break_hours: current.break_hours,
                approved_by: current.approved_by,
            },
            afterValue: {
                status: updated?.status,
                actual_hours: updated?.actual_hours,
                actual_start: updated?.actual_start,
                actual_end: updated?.actual_end,
                break_hours: updated?.break_hours,
                approved_by: updated?.approved_by,
            },
            reason: updates.status && updates.status !== current.status
                ? `Status ${current.status} → ${updates.status}`
                : 'Hours corrected',
        });

        return successResponse(updated, 'Timesheet updated successfully');

    } catch (err) {
        console.error('Update timesheet error:', err);
        return errorResponse('Internal server error', 500);
    }
}
