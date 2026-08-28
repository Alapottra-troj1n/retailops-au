import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { logAudit } from '@/lib/audit';

/**
 * GET /api/payroll/[id]
 * 
 * Get payroll details and lines
 * Access: Owner, Manager
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    try {
        const { id } = await params;
        const authUser = await requirePermission('payroll', 'read', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const supabase = await createClient();

        // Run both queries in parallel
        const [payrollResult, linesResult] = await Promise.all([
            supabase
                .from('Payroll')
                .select('*')
                .eq('payroll_id', id)
                .eq('business_id', authUser.business_id)
                .single(),
            supabase
                .from('PayrollLine')
                .select('*, Employee:employee_id(employee_id, first_name, last_name)')
                .eq('payroll_id', id)
        ]);

        const { data: payroll, error: payrollError } = payrollResult;
        const { data: lines, error: linesError } = linesResult;

        if (payrollError || !payroll) return errorResponse('Payroll record not found', 404);

        if (linesError) {
            console.error('Error fetching payroll lines:', linesError);
        }

        return successResponse({
            ...payroll,
            lines: lines || []
        });
    } catch (err: any) {
        return errorResponse(err.message, 500);
    }
}

/**
 * PUT /api/payroll/[id]
 * 
 * Approve or mark payroll as paid
 * Access: Owner
 * 
 * Body:
 * {
 *   "status": "approved" | "paid"
 * }
 */
export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    try {
        const { id } = await params;
        const authUser = await requirePermission('payroll', 'write', 'owner');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json();
        const { status } = body; // expect 'approved' or 'paid'

        if (!['approved', 'paid'].includes(status)) {
            return errorResponse('Invalid status transition. Use "approved" or "paid".', 400);
        }

        const supabase = await createClient();

        // 1. Fetch current status
        const { data: current, error: fetchErr } = await supabase
            .from('Payroll')
            .select('status')
            .eq('payroll_id', id)
            .eq('business_id', authUser.business_id)
            .single();

        if (fetchErr || !current) return errorResponse('Payroll not found', 404);

        const updateData: any = {
            updated_at: new Date().toISOString()
        };

        if (status === 'approved') {
            if (current.status !== 'draft') return errorResponse('Only drafts can be approved.', 400);
            updateData.status = 'approved';
            updateData.approved_by = authUser.user_id;
            updateData.approved_at = new Date().toISOString();
        } else if (status === 'paid') {
            // Marks that payment was made OUTSIDE this system. PAYG withholding
            // and superannuation are deliberately out of scope here, so the
            // figures this module carries are GROSS — tax and super are handled by
            // whoever runs the actual pay run.
            if (current.status !== 'approved') return errorResponse('Payroll must be approved before marking as paid.', 400);
            updateData.status = 'paid';
        }

        const { data, error } = await supabase
            .from('Payroll')
            .update(updateData)
            .eq('payroll_id', id)
            .eq('business_id', authUser.business_id)
            .select()
            .single();

        if (error) return errorResponse(error.message);

        await logAudit({
            businessId: authUser.business_id,
            tableName: 'Payroll',
            recordId: id,
            action: 'UPDATE',
            changedBy: authUser.user_id,
            beforeValue: current,
            afterValue: data,
            reason: `Payroll marked as ${status}`
        });

        // 2. If marking as paid, also update all lines
        if (status === 'paid') {
            const { error: linesErr } = await supabase
                .from('PayrollLine')
                .update({
                    payment_status: 'paid',
                    payment_date: new Date().toISOString()
                })
                .eq('payroll_id', id);

            if (linesErr) console.error('Error updating lines to paid:', linesErr);
        }

        return successResponse(data, `Payroll marked as ${status}`);
    } catch (err: any) {
        return errorResponse(err.message, 500);
    }
}

/** A leave entry in a PayrollLine's `hours_breakdown` JSON. */
type LeaveBreakdown = {
    type?: string;
    hours?: number;
    date?: string;
    leave_request_id?: string;
};

/**
 * Give back the `taken_hours` a payroll run consumed.
 *
 * The breakdown records `leave_request_id`, the hours actually paid and the leave
 * date — traceability added for exactly this purpose — so the reversal returns
 * precisely what was taken rather than re-deriving it from the requests, which
 * `ON DELETE SET NULL` is about to unlink.
 *
 * Returns an error message when the balances could not be restored, so the caller
 * can refuse the delete rather than leave entitlements short.
 */
async function reverseLeaveDeductions(
    supabase: Awaited<ReturnType<typeof createClient>>,
    businessId: string,
    lines: Array<{ employee_id: string; hours_breakdown: unknown }>
): Promise<string | null> {
    /** employee|request -> hours, so one leave is only ever given back once. */
    const byRequest = new Map<string, { employeeId: string; requestId: string; hours: number }>();

    for (const line of lines) {
        const breakdown = Array.isArray(line.hours_breakdown)
            ? line.hours_breakdown as LeaveBreakdown[]
            : [];

        for (const entry of breakdown) {
            if (entry?.type !== 'leave') continue;
            const hours = Number(entry.hours) || 0;
            if (hours <= 0 || !entry.leave_request_id) continue;

            const key = `${line.employee_id}|${entry.leave_request_id}`;
            const prior = byRequest.get(key);
            byRequest.set(key, {
                employeeId: line.employee_id,
                requestId: entry.leave_request_id,
                hours: (prior?.hours ?? 0) + hours,
            });
        }
    }

    if (byRequest.size === 0) return null;

    // The requests carry leave_type_id and start_date; the breakdown does not.
    const { data: requests, error: requestError } = await supabase
        .from('LeaveRequest')
        .select('request_id, leave_type_id, start_date')
        .in('request_id', [...byRequest.values()].map(r => r.requestId));

    if (requestError) return `Could not read the leave requests to reverse: ${requestError.message}`;

    const requestById = new Map(
        (requests ?? []).map((r: { request_id: string }) => [r.request_id, r])
    );

    /** balance row -> hours to hand back. */
    const restore = new Map<string, number>();

    for (const { employeeId, requestId, hours } of byRequest.values()) {
        const req = requestById.get(requestId) as { leave_type_id: string; start_date: string } | undefined;
        if (!req) continue;
        // Sliced, not `new Date(...)` — a 1 January date resolves to the previous
        // year on a host behind UTC, which is a different balance row.
        const year = Number(String(req.start_date).slice(0, 4));
        const key = `${employeeId}|${req.leave_type_id}|${year}`;
        restore.set(key, (restore.get(key) ?? 0) + hours);
    }

    if (restore.size === 0) return null;

    const { data: balances, error: balanceError } = await supabase
        .from('LeaveBalance')
        .select('balance_id, employee_id, leave_type_id, year, taken_hours')
        .eq('business_id', businessId)
        .in('employee_id', [...new Set([...byRequest.values()].map(r => r.employeeId))]);

    if (balanceError) return `Could not read the leave balances to reverse: ${balanceError.message}`;

    for (const balance of (balances ?? []) as Array<{
        balance_id: string; employee_id: string; leave_type_id: string; year: number; taken_hours: number;
    }>) {
        const hours = restore.get(`${balance.employee_id}|${balance.leave_type_id}|${balance.year}`);
        if (!hours) continue;

        const restored = Number(Math.max(0, Number(balance.taken_hours || 0) - hours).toFixed(2));

        const { error: updateError } = await supabase
            .from('LeaveBalance')
            .update({ taken_hours: restored, updated_at: new Date().toISOString() })
            .eq('balance_id', balance.balance_id);

        if (updateError) {
            return `Could not restore leave balance ${balance.balance_id}: ${updateError.message}`;
        }
    }

    return null;
}

/**
 * DELETE /api/payroll/[id]
 *
 * Rollback/Delete a payroll draft
 * Access: Owner
 */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    try {
        const { id } = await params;
        const authUser = await requirePermission('payroll', 'delete', 'owner');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const supabase = await createClient();

        // 1. Check if it's still a draft
        const { data: payroll, error: fetchErr } = await supabase
            .from('Payroll')
            .select('status')
            .eq('payroll_id', id)
            .eq('business_id', authUser.business_id)
            .single();

        if (fetchErr || !payroll) return errorResponse('Payroll not found', 404);
        if (payroll.status !== 'draft') return errorResponse('Cannot delete an approved payroll', 400);

        // 2. Reverse what this run applied to leave balances — BEFORE anything is
        //    deleted, while the link from line to leave still exists.
        //
        //    `LeaveRequest.paid_in_payroll_id` and `TimeSheet.paid_in_payroll_id`
        //    are ON DELETE SET NULL, so deleting a payroll correctly releases its
        //    leave and hours for repayment. `LeaveBalance.taken_hours` was NOT
        //    released, so delete-then-regenerate deducted the same absence twice
        //    and quietly halved the employee's remaining entitlement.
        const { data: lines, error: linesReadErr } = await supabase
            .from('PayrollLine')
            .select('employee_id, hours_breakdown')
            .eq('payroll_id', id);

        // Deleting on top of an unreadable breakdown would strand the balances
        // with no record left of what to give back.
        if (linesReadErr) {
            return errorResponse(
                `Could not read the payroll lines needed to reverse leave balances: ${linesReadErr.message}`,
                500
            );
        }

        const reversalError = await reverseLeaveDeductions(supabase, authUser.business_id, lines ?? []);
        if (reversalError) return errorResponse(reversalError, 500);

        // 3. Delete lines first (Supabase usually handles this via FK but good to be explicit or if no cascade)
        await supabase
            .from('PayrollLine')
            .delete()
            .eq('payroll_id', id);

        // 4. Delete parent
        const { error } = await supabase
            .from('Payroll')
            .delete()
            .eq('payroll_id', id);

        if (error) return errorResponse(error.message);

        await logAudit({
            businessId: authUser.business_id,
            tableName: 'Payroll',
            recordId: id,
            action: 'DELETE',
            changedBy: authUser.user_id,
            beforeValue: payroll,
            reason: 'Deleted payroll draft'
        });

        return successResponse(null, 'Payroll draft deleted successfully');
    } catch (err: any) {
        return errorResponse(err.message, 500);
    }
}
