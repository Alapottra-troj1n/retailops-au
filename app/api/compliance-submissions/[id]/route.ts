import { errorResponse, successResponse } from '@/lib/api-helpers';
import { requireRole } from '@/lib/auth';
import { hasApiAccess, requireAnyPermission, requirePermission } from '@/lib/permissions';
import { createClient } from '@/lib/supabase/server';
import { NextRequest } from 'next/server';
import { pushCopiesToShopTasks } from '@/lib/shop-task-server';

/**
 * GET /api/compliance-submissions/[id]
 * 
 * Fetch details of a single compliance submission
 * Access: Owner, Manager, Supervisor, Employee
 *
 * 'checklists'/'shifts' are accepted alongside 'approvals' so the person who
 * FILLED the log can read it back from their own shift task. That widening is
 * paired with the ownership check below: reading somebody else's submission
 * still needs the approvals queue.
 */
export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authUser = await requireAnyPermission(['approvals', 'checklists', 'shifts'], 'read', 'owner', 'manager', 'supervisor', 'employee');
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
        // may read any submission within their own business. A custom role reads
        // anyone's only if it actually holds the approvals queue — reaching this
        // route on a 'shifts'/'checklists' grant buys your own log and no more.
        const canReadOthers =
            authUser.role === 'owner' ||
            authUser.role === 'manager' ||
            authUser.role === 'supervisor' ||
            (authUser.role === 'custom' && hasApiAccess(authUser.permissions, 'approvals', 'read'));

        if (!canReadOthers && submission.user_id !== authUser.user_id) {
            return errorResponse('Forbidden', 403);
        }

        // Who logged it, as the reports list already names them. The detail view
        // shows "Staff member" from this; without it a log opened from a shift
        // read "Unknown" while the same log in Reports carried the name.
        let submitted_by_name = 'Unknown';
        if (submission.user_id) {
            const [userRes, employeeRes] = await Promise.all([
                supabase.from('User').select('first_name, last_name').eq('user_id', submission.user_id).maybeSingle(),
                supabase.from('Employee').select('first_name, last_name').eq('user_id', submission.user_id).maybeSingle(),
            ]);
            const profile = employeeRes.data ?? userRes.data;
            if (profile) submitted_by_name = `${profile.first_name ?? ''} ${profile.last_name ?? ''}`.trim() || 'Unknown';
        }

        // A manual log (migration 047) also names who typed it in.
        let entered_by_name: string | null = null;
        if (submission.entered_by) {
            const { data: enterer } = await supabase
                .from('User').select('first_name, last_name').eq('user_id', submission.entered_by).maybeSingle();
            if (enterer) entered_by_name = `${enterer.first_name ?? ''} ${enterer.last_name ?? ''}`.trim() || null;
        }

        return successResponse({ ...submission, submitted_by_name, entered_by_name }, 'Compliance submission loaded');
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
        const { data: resetCopies } = await supabase
            .from('ShiftChecklistItem')
            .update({
                compliance_submission_id: null,
                status: 'pending',
                completed_by: null,
                completed_at: null
            })
            .eq('compliance_submission_id', id)
            .select('checklist_item_id');
        // A shared check (migration 069) goes back to pending for the whole shop.
        await pushCopiesToShopTasks((resetCopies || []).map((r: { checklist_item_id: string }) => r.checklist_item_id));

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
