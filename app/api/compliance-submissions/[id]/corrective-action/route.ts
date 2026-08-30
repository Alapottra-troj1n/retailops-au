import { errorResponse, successResponse, validateRequiredFields } from '@/lib/api-helpers';
import { requireRole } from '@/lib/auth';
import { requireAnyPermission } from '@/lib/permissions';
import { createClient } from '@/lib/supabase/server';
import { NextRequest } from 'next/server';

/**
 * POST /api/compliance-submissions/[id]/corrective-action
 * 
 * Log a corrective action taken by an employee for a failed compliance parameter
 * Access: Owner, Manager, Supervisor, Employee (Staff)
 */
export async function POST(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authUser = await requireAnyPermission(['approvals', 'checklists', 'shifts'], 'write', 'owner', 'manager', 'supervisor', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const body = await request.json();
        const validationError = validateRequiredFields(body, ['action_taken']);
        if (validationError) return errorResponse(validationError, 400);

        const { action_taken } = body;

        const supabase = await createClient();

        // 1. Verify submission exists
        const { data: submission, error: subError } = await supabase
            .from('ComplianceSubmission')
            .select('submission_id')
            .eq('submission_id', id)
            .eq('business_id', authUser.business_id)
            .single();

        if (subError || !submission) {
            return errorResponse('Compliance submission not found', 404);
        }

        // 3. Save Corrective Action record
        const { data: action, error } = await supabase
            .from('CorrectiveAction')
            .insert({
                submission_id: id,
                user_id: authUser.user_id,
                action_taken
            })
            .select()
            .single();

        if (error) return errorResponse(error.message, 400);

        return successResponse(action, 'Corrective action logged successfully');
    } catch (err) {
        console.error('Log corrective action error:', err);
        return errorResponse('Internal server error', 500);
    }
}
