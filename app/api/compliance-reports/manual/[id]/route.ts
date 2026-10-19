import { errorResponse, successResponse, validateRequiredFields } from '@/lib/api-helpers';
import { createAdminClient } from '@/lib/supabase/admin';
import { updateManualComplianceLog } from '@/lib/compliance-engine';
import { checkManualEntry, manualLogEditProblem } from '@/lib/compliance-manual';
import { authoriseManualLog, businessTimezone } from '@/lib/compliance-manual-auth';
import { NextRequest } from 'next/server';

/**
 * PATCH /api/compliance-reports/manual/[id]
 *
 * Correct a manually entered log: a wrong reading, the wrong time, a reason
 * worth rewording. Same body as POST on the parent route, minus recorded_for —
 * whose reading it is does not change.
 *
 * Who may correct what is manualLogEditProblem: staff their own, on the day
 * they entered it; Owner, Manager and Compliance Full access any manual log.
 * Nobody once a manager has reviewed it. A log submitted from a shift is never
 * editable here, so no shift task can change state behind the clock-out gate.
 *
 * Runs on the admin client: staff may not be able to update or delete these
 * rows under RLS. Every read and write is scoped to the caller's business, and
 * the rule above is checked before anything is written.
 */
export async function PATCH(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const auth = await authoriseManualLog();
        if (!auth) return errorResponse('Unauthorized', 401);
        const { authUser, scope } = auth;

        const { id } = await params;
        const body = await request.json();
        const validationError = validateRequiredFields(body, ['values']);
        if (validationError) return errorResponse(validationError, 400);

        const { values, notes, corrective_action, employee_signature_url } = body;
        if (!Array.isArray(values) || values.length === 0) {
            return errorResponse('Enter at least one reading.', 400);
        }

        const admin = createAdminClient();
        const { data: submission, error: findError } = await admin
            .from('ComplianceSubmission')
            .select('submission_id, template_id, business_id, user_id, status, submitted_at, manual_reason, notes, is_manual, entered_by, entered_at, approvals:Approval(approval_id)')
            .eq('submission_id', id)
            .eq('business_id', authUser.business_id)
            .maybeSingle();

        if (findError) return errorResponse(findError.message, 400);
        if (!submission) return errorResponse('Compliance log not found', 404);

        const timezone = await businessTimezone(authUser.business_id);
        const problem = manualLogEditProblem(submission, authUser.user_id, scope, timezone);
        if (problem) return errorResponse(problem, 403);

        const entry = checkManualEntry(
            { recorded_at: body.recorded_at, reason: body.reason },
            new Date(),
            { todayOnlyIn: scope === 'own' ? timezone : null }
        );
        if (!entry.ok) return errorResponse(entry.error, 400);

        const result = await updateManualComplianceLog({
            submission,
            edited_by: authUser.user_id,
            values,
            notes,
            corrective_action,
            employee_signature_url,
            recorded_at: entry.recordedAt,
            reason: entry.reason,
        }, admin);

        return successResponse(result, 'Manual compliance log updated');
    } catch (err: any) {
        console.error('Update manual compliance log error:', err);
        return errorResponse(err?.message || 'Internal server error', 500);
    }
}
