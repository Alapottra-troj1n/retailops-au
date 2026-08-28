import { errorResponse, successResponse } from '@/lib/api-helpers';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { createClient } from '@/lib/supabase/server';
import { NextRequest } from 'next/server';

/**
 * GET /api/compliance-submissions/[id]
 * 
 * Fetch details of a single compliance submission
 * Access: Owner, Manager, Supervisor, Employee
 */
export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authUser = await requirePermission('approvals', 'read', 'owner', 'manager', 'supervisor', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const supabase = await createClient();

        const { data: submission, error } = await supabase
            .from('ComplianceSubmission')
            .select(`
                *,
                template:ComplianceLogTemplate(*, fields:ComplianceField(*)),
                values:ComplianceSubmissionValue(
                    *,
                    field:ComplianceField(*)
                ),
                corrective_actions:CorrectiveAction(*),
                approvals:Approval(*, manager:User(first_name, last_name)),
                signatures:DigitalSignature(*)
            `)
            .eq('submission_id', id)
            .eq('business_id', authUser.business_id)
            .single();

        if (error || !submission) {
            return errorResponse(error?.message || 'Compliance submission not found', 404);
        }

        // Tenant isolation is enforced by the business_id filter above, so a
        // submission from another business is a 404 rather than a 403.
        // Employees may only read their own submissions; managers/owners/supervisors
        // may read any submission within their own business.
        if (authUser.role === 'employee' && submission.user_id !== authUser.user_id) {
            return errorResponse('Forbidden', 403);
        }

        return successResponse(submission, 'Compliance submission loaded');
    } catch (err: any) {
        console.error('Get compliance submission error:', err);
        return errorResponse(err?.message || 'Internal server error', 500);
    }
}

/**
 * DELETE /api/compliance-submissions/[id]
 * 
 * Permanently delete a compliance submission log and its child details.
 * Also resets any linked checklist items back to 'pending'.
 * Access: Owner, Manager
 */
export async function DELETE(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authUser = await requirePermission('approvals', 'delete', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const supabase = await createClient();

        // 1. Verify existence and ownership
        const { data: submission, error: findError } = await supabase
            .from('ComplianceSubmission')
            .select('submission_id, business_id')
            .eq('submission_id', id)
            .eq('business_id', authUser.business_id)
            .single();

        if (findError || !submission) {
            return errorResponse('Compliance submission not found', 404);
        }

        // 2. Delete values
        await supabase
            .from('ComplianceSubmissionValue')
            .delete()
            .eq('submission_id', id);

        // 3. Delete corrective actions
        await supabase
            .from('CorrectiveAction')
            .delete()
            .eq('submission_id', id);

        // 4. Delete approvals
        await supabase
            .from('Approval')
            .delete()
            .eq('submission_id', id);

        // 5. Delete signatures
        await supabase
            .from('DigitalSignature')
            .delete()
            .eq('submission_id', id);

        // 6. Reset ShiftChecklistItem
        await supabase
            .from('ShiftChecklistItem')
            .update({
                compliance_submission_id: null,
                status: 'pending',
                completed_by: null,
                completed_at: null
            })
            .eq('compliance_submission_id', id);

        // 7. Delete submission header
        const { error: deleteError } = await supabase
            .from('ComplianceSubmission')
            .delete()
            .eq('submission_id', id);

        if (deleteError) {
            return errorResponse(deleteError.message, 400);
        }

        return successResponse(null, 'Compliance submission deleted successfully');
    } catch (err: any) {
        console.error('Delete compliance submission error:', err);
        return errorResponse(err?.message || 'Internal server error', 500);
    }
}
