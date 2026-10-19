import { errorResponse, successResponse, validateRequiredFields } from '@/lib/api-helpers';
import { requireRole } from '@/lib/auth';
import { requireAnyPermission } from '@/lib/permissions';
import { createClient } from '@/lib/supabase/server';
import { countErrorKinds, submitComplianceLog } from '@/lib/compliance-engine';
import { assertAllBelongToBusiness } from '@/lib/tenant';
import { notifyOwnersOfSubmission } from '@/lib/compliance-notify';
import { NextRequest } from 'next/server';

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
                ...countErrorKinds(result.errors),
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
