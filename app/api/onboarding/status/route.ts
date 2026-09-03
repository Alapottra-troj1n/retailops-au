import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { successResponse, errorResponse } from '@/lib/api-helpers';

/**
 * GET /api/onboarding/status
 * 
 * Check the onboarding status of the currently authenticated user.
 * Used by the frontend to determine if the user needs to complete onboarding.
 * Access: Authenticated user
 * 
 * Returns:
 * {
 *   "needs_onboarding": true/false,
 *   "employee": { employee details },
 *   "business_name": "Acme Corp"
 * }
 */
export async function GET(request: NextRequest) {
    try {
        const supabase = await createClient();

        const { data: { user }, error: authError } = await supabase.auth.getUser();
        if (authError || !user) {
            return errorResponse('Not authenticated', 401);
        }

        // Look up the employee records
        const { data: employees, error: empError } = await supabase
            .from('Employee')
            .select('employee_id, first_name, last_name, email, status, business_id, role_title, phone, employment_type')
            .eq('user_id', user.id);

        let employee = null;
        if (employees && employees.length > 0) {
            // If they belong to multiple businesses, prioritize the one needing onboarding
            employee = employees.find((e: any) => e.status === 'invited') || employees[0];
        }

        if (!employee) {
            // No employee record. An owner (created via /register) has a User
            // row and belongs on their dashboard. An account with NEITHER row is
            // the debris of a registration that failed half-way: this used to
            // report it as an owner too, and the page then bounced it to
            // /owner/dashboard, where every request failed. Say what it is.
            const { data: userRow } = await supabase
                .from('User')
                .select('user_id')
                .eq('user_id', user.id)
                .maybeSingle();

            if (!userRow?.user_id) {
                return errorResponse(
                    'No invitation was found for this account. Please ask your manager to invite you.',
                    404
                );
            }

            return successResponse({
                needs_onboarding: false,
                is_owner: true,
            });
        }

        // Fetch business name for the onboarding welcome screen
        const { data: business } = await supabase
            .from('Business')
            .select('business_name')
            .eq('business_id', employee.business_id)
            .single();

        return successResponse({
            needs_onboarding: employee.status === 'invited',
            is_existing_user: employees && employees.length > 1,
            employee: {
                employee_id: employee.employee_id,
                first_name: employee.first_name,
                last_name: employee.last_name,
                email: employee.email,
                role_title: employee.role_title,
                status: employee.status,
                phone: employee.phone,
                employment_type: employee.employment_type,
            },
            business_name: business?.business_name || 'Your Business',
        });
    } catch (error: any) {
        console.error('Onboarding status error:', error);
        return errorResponse(error.message || 'Internal server error', 500);
    }
}
