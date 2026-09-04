import { errorResponse, successResponse, validateRequiredFields } from '@/lib/api-helpers';
import { requireRole } from '@/lib/auth';
import { requireAnyPermission } from '@/lib/permissions';
import { createClient } from '@/lib/supabase/server';
import { submitComplianceLog } from '@/lib/compliance-engine';
import { assertAllBelongToBusiness } from '@/lib/tenant';
import { createAdminClient } from '@/lib/supabase/admin';
import { createNotification } from '@/lib/notifications';
import { NextRequest } from 'next/server';

/**
 * Notify every owner of the business that a compliance log was submitted.
 *
 * Owners only, by request: managers already live in the approvals queue for
 * logs that need sign-off. The submitter is left out when they are an owner
 * themselves. Recipients can still switch the type off in their notification
 * preferences (createNotification honours that).
 */
async function notifyOwnersOfSubmission(args: {
    supabase: any;
    businessId: string;
    actorUserId: string;
    actorName: string;
    templateId: string;
    submissionId: string;
    readings: number;
    outOfRange: number;
    correctiveAction: boolean;
}): Promise<void> {
    const admin = createAdminClient();

    const [{ data: owners }, { data: template }] = await Promise.all([
        admin.from('User').select('user_id').eq('business_id', args.businessId).eq('role', 'owner'),
        admin.from('ComplianceLogTemplate').select('name').eq('template_id', args.templateId).maybeSingle(),
    ]);

    const recipients = (owners ?? [])
        .map((o: { user_id: string }) => o.user_id)
        .filter((id: string) => id !== args.actorUserId);

    if (recipients.length === 0) return;

    const logName = template?.name || 'a compliance log';
    const readingWord = args.readings === 1 ? 'reading' : 'readings';

    const detail = args.outOfRange > 0
        ? `${args.outOfRange} of ${args.readings} ${readingWord} out of range${args.correctiveAction ? ', corrective action recorded' : ', no corrective action recorded'}.`
        : `${args.readings} ${readingWord}, all within range.`;

    await createNotification({
        business_id: args.businessId,
        user_ids: recipients,
        actor_id: args.actorUserId,
        type: 'COMPLIANCE_SUBMITTED',
        title: args.outOfRange > 0 ? `Compliance log needs a look: ${logName}` : `Compliance log submitted: ${logName}`,
        message: `${args.actorName} submitted ${logName}. ${detail}`,
        entity_id: args.submissionId,
        entity_type: 'compliance_submission',
        link_url: '/owner/compliance?tab=reports',
        supabaseClient: args.supabase,
    });
}

/**
 * POST /api/compliance-submissions
 * 
 * Submit compliance log values from employee checklist
 * Access: Owner, Manager, Supervisor, Employee (Staff)
 *
 * Filling in your OWN shift's compliance log is not an approvals action — it is
 * working through the shift's task list. Gating it on 'approvals' write meant a
 * custom role could only submit a log if it was also allowed to APPROVE other
 * people's, which is the privilege it least ought to need. 'checklists' and
 * 'shifts' are accepted for that reason; 'approvals' stays so nobody who could
 * submit before loses the ability.
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requireAnyPermission(['approvals', 'checklists', 'shifts'], 'write', 'owner', 'manager', 'supervisor', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json();
        const validationError = validateRequiredFields(body, ['template_id', 'values']);
        if (validationError) return errorResponse(validationError, 400);

        const { template_id, shift_id, checklist_item_id, values, notes, gps_coordinates, corrective_action, employee_signature_url } = body;

        const supabase = await createClient();

        // Tenant isolation: template_id and shift_id arrive from the request body and
        // are used downstream by an admin (service-role) client, so they must be proven
        // to belong to this business before the engine touches them.
        const invalidField = await assertAllBelongToBusiness(supabase, authUser.business_id, [
            { field: 'template_id', table: 'ComplianceLogTemplate', pkColumn: 'template_id', id: template_id },
            { field: 'shift_id', table: 'Shift', pkColumn: 'shift_id', id: shift_id },
            { field: 'checklist_item_id', table: 'ShiftChecklistItem', pkColumn: 'checklist_item_id', id: checklist_item_id },
        ]);
        if (invalidField) {
            return errorResponse(`Invalid ${invalidField} for this business.`, 403);
        }

        const result = await submitComplianceLog({
            template_id,
            shift_id: shift_id || null,
            checklist_item_id: checklist_item_id || null,
            user_id: authUser.user_id,
            business_id: authUser.business_id,
            values,
            notes,
            gps_coordinates,
            corrective_action,
            employee_signature_url
        }, supabase);

        // Tell the owners. A submitted log — especially one with an out-of-range
        // reading — was only discoverable by opening the reports tab; nothing
        // told anyone it had happened. Best-effort: the submission is saved
        // already, so a notification failure is logged, never surfaced as a
        // failed submission.
        try {
            await notifyOwnersOfSubmission({
                supabase,
                businessId: authUser.business_id,
                actorUserId: authUser.user_id,
                actorName: `${authUser.first_name || ''} ${authUser.last_name || ''}`.trim() || 'A team member',
                templateId: template_id,
                submissionId: result.submission_id,
                readings: Array.isArray(values) ? values.length : 0,
                outOfRange: result.errors?.length ?? 0,
                correctiveAction: Boolean(corrective_action),
            });
        } catch (notifyErr) {
            console.error('[compliance-submissions] Owner notification failed:', notifyErr);
        }

        return successResponse(result, 'Compliance log submitted successfully', 201);
    } catch (err: any) {
        console.error('Submit compliance log error:', err);
        return errorResponse(err?.message || 'Internal server error', 500);
    }
}
