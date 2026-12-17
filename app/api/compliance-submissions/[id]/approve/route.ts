import { errorResponse, successResponse, validateRequiredFields } from '@/lib/api-helpers';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { createClient } from '@/lib/supabase/server';
import { createNotification } from '@/lib/notifications';
import { NextRequest } from 'next/server';
import { pushCopiesToShopTasks } from '@/lib/shop-task-server';

/**
 * POST /api/compliance-submissions/[id]/approve
 * 
 * Approve or reject a compliance submission (manager sign-off)
 * Access: Owner, Manager, Supervisor
 */
export async function POST(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authUser = await requirePermission('approvals', 'write', 'owner', 'manager', 'supervisor');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const body = await request.json();
        const validationError = validateRequiredFields(body, ['status']);
        if (validationError) return errorResponse(validationError, 400);

        const { status, notes, manager_signature_url } = body;
        
        if (status !== 'approved' && status !== 'rejected') {
            return errorResponse('Invalid approval status. Must be "approved" or "rejected".', 400);
        }

        const supabase = await createClient();

        // 1. Fetch submission details and ensure it belongs to the business
        const { data: submission, error: subError } = await supabase
            .from('ComplianceSubmission')
            .select('submission_id, template_id, status, user_id, ComplianceLogTemplate(name, manager_signature_required)')
            .eq('submission_id', id)
            .eq('business_id', authUser.business_id)
            .single();

        if (subError || !submission) {
            return errorResponse('Compliance submission not found', 404);
        }

        // 1.5 One decision per submission. Without this, two managers opening
        // the queue together both sign off — writing two Approval rows and
        // leaving whichever landed last as the record — and a re-approval of a
        // rejected log silently left the employee's task sitting at 'pending'.
        if (submission.status === 'approved' || submission.status === 'rejected') {
            return errorResponse(
                `This compliance log has already been ${submission.status}.`,
                409
            );
        }

        // 1.6 A template that demands a manager signature does not get signed
        // off without one. This was checked in the approvals panel only, so the
        // endpoint accepted an unsigned approval — and the approval is the part
        // an auditor reads as the manager's attestation.
        //
        // Required on approval, not on rejection: refusing a log is not an
        // attestation that it was checked and sound.
        const templateMeta = submission.ComplianceLogTemplate as any;
        if (status === 'approved' && templateMeta?.manager_signature_required && !manager_signature_url) {
            return errorResponse('This template requires your signature to approve a submission.', 400);
        }

        // 2. Insert into Approval table
        const { data: approval, error: approvalError } = await supabase
            .from('Approval')
            .insert({
                submission_id: id,
                manager_id: authUser.user_id,
                status,
                notes: notes || null
            })
            .select()
            .single();

        if (approvalError) {
            return errorResponse(approvalError.message, 400);
        }

        // 3. Update Submission Status
        const { error: updateError } = await supabase
            .from('ComplianceSubmission')
            .update({
                status: status === 'approved' ? 'approved' : 'rejected',
                updated_at: new Date().toISOString()
            })
            .eq('submission_id', id);

        if (updateError) {
            return errorResponse(updateError.message, 400);
        }

        // 3.5 If rejected, reset the corresponding checklist task to pending so the employee can re-submit
        if (status === 'rejected') {
            const { data: resetCopies, error: resetError } = await supabase
                .from('ShiftChecklistItem')
                .update({
                    status: 'pending',
                    compliance_submission_id: null,
                    completed_by: null,
                    completed_at: null
                })
                .eq('compliance_submission_id', id)
                .select('checklist_item_id');

            if (resetError) {
                console.error('[Approve] Error resetting checklist item:', resetError);
            }
            // A shared check (migration 069) goes back to pending for the whole shop.
            await pushCopiesToShopTasks((resetCopies || []).map((r: { checklist_item_id: string }) => r.checklist_item_id));
        }

        // 4. Save Manager signature if provided
        if (manager_signature_url) {
            await supabase
                .from('DigitalSignature')
                .insert({
                    submission_id: id,
                    user_id: authUser.user_id,
                    signer_role: 'manager',
                    signature_url: manager_signature_url
                });
        }

        // 5. Notify the employee who completed the checklist log
        if (submission.user_id) {
            const title = status === 'approved' 
                ? `✅ Compliance Approved: ${(submission.ComplianceLogTemplate as any)?.name}`
                : `❌ Compliance Rejected: ${(submission.ComplianceLogTemplate as any)?.name}`;
            const message = status === 'approved'
                ? `Your compliance log check was approved by the manager.`
                : `Your compliance log check was rejected: ${notes || 'No notes provided'}`;

            await createNotification({
                business_id: authUser.business_id,
                user_ids: [submission.user_id],
                actor_id: authUser.user_id,
                type: 'CHECKLIST_REMINDER',
                title,
                message,
                entity_id: id,
                entity_type: 'compliance_submission',
                link_url: `/employee/shifts`,
                supabaseClient: supabase
            });
        }

        return successResponse(approval, `Compliance submission marked as ${status}`);
    } catch (err) {
        console.error('Approve compliance submission error:', err);
        return errorResponse('Internal server error', 500);
    }
}
