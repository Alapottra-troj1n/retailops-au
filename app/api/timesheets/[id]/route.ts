import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { logAudit } from '@/lib/audit';
import { repriceTimesheet } from '@/lib/timesheet-reprice';

interface RouteParams {
    params: Promise<{ id: string }>;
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
