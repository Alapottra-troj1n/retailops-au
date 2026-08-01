import { errorResponse, successResponse, validateRequiredFields } from '@/lib/api-helpers';
import { requireRole } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { submitComplianceLog } from '@/lib/compliance-engine';
import { NextRequest } from 'next/server';

/**
 * POST /api/compliance-submissions
 * 
 * Submit compliance log values from employee checklist
 * Access: Owner, Manager, Supervisor, Employee (Staff)
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requireRole('owner', 'manager', 'supervisor', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json();
        const validationError = validateRequiredFields(body, ['template_id', 'values']);
        if (validationError) return errorResponse(validationError, 400);

        const { template_id, shift_id, values, notes, gps_coordinates, corrective_action, employee_signature_url } = body;

        const supabase = await createClient();

        const result = await submitComplianceLog({
            template_id,
            shift_id: shift_id || null,
            user_id: authUser.user_id,
            business_id: authUser.business_id,
            values,
            notes,
            gps_coordinates,
            corrective_action,
            employee_signature_url
        }, supabase);

        return successResponse(result, 'Compliance log submitted successfully', 201);
    } catch (err: any) {
        console.error('Submit compliance log error:', err);
        return errorResponse(err?.message || 'Internal server error', 500);
    }
}
