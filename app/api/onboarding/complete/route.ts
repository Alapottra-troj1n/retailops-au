import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { successResponse, errorResponse, } from '@/lib/api-helpers';
import { logAudit } from '@/lib/audit';

/**
 * POST /api/onboarding/complete
 * 
 * Complete the self-onboarding process after accepting an invitation.
 * The user must be authenticated (via the invite magic link which auto-signs them in).
 * Access: Authenticated user with 'invited' employee status
 * 
 * Body:
 * {
 *   "password": "newsecurepassword",
 *   "phone": "0412345678",
 *   "dob": "1995-06-15",
 *   "bank_details": "BSB: 062000, Acc: 12345678",
 *   "emergency_contact_name": "Sarah Johnson",
 *   "emergency_contact_phone": "0498765432",
 *   "kiosk_pin": "1234"
 * }
 */
export async function POST(request: NextRequest) {
    try {
        const supabase = await createClient();

        // 1. Get the currently authenticated user (signed in via invite link)
        const { data: { user }, error: authError } = await supabase.auth.getUser();
        if (authError || !user) {
            return errorResponse('Not authenticated. Please use the invitation link from your email.', 401);
        }

        const body = await request.json();

        const {
            password,
            phone,
            dob,
            bank_account_name,
            bank_bsb,
            bank_account_number,
            abn,
            tfn,
            emergency_contact_name,
            emergency_contact_phone,
        } = body;

        // If password is provided, validate it
        if (password && password.length < 6) {
            return errorResponse('Password must be at least 6 characters', 400);
        }

        // 2. Find the employee records linked to this auth user
        const { data: employees, error: empError } = await supabase
            .from('Employee')
            .select('*')
            .eq('user_id', user.id);

        if (empError || !employees || employees.length === 0) {
            return errorResponse('No associated employee record found for this account', 404);
        }

        let employee = employees.find((e: any) => e.status === 'invited');

        if (!employee) {
            return errorResponse('This account has already been onboarded or has no pending invitations', 400);
        }

        // 3. Update the user's password (if provided)
        if (password) {
            const adminClient = createAdminClient();
            const { error: passwordError } = await adminClient.auth.admin.updateUserById(user.id, {
                password,
                email_confirm: true, // Mark email as confirmed now
            });

            if (passwordError) {
                return errorResponse(`Failed to set password: ${passwordError.message}`, 500);
            }
        }

        // 4. Update the Employee record with self-service data
        const updatePayload: any = {
            status: 'active',
            updated_at: new Date().toISOString(),
        };
        if (phone) updatePayload.phone = phone;
        if (dob) updatePayload.dob = dob;
        if (bank_account_name) updatePayload.bank_account_name = bank_account_name;
        if (bank_bsb) updatePayload.bank_bsb = bank_bsb;
        if (bank_account_number) updatePayload.bank_account_number = bank_account_number;
        if (abn) updatePayload.abn = abn;
        if (tfn) updatePayload.tfn = tfn;
        if (emergency_contact_name) updatePayload.emergency_contact_name = emergency_contact_name;
        if (emergency_contact_phone) updatePayload.emergency_contact_phone = emergency_contact_phone;


        const { data: updatedEmployee, error: updateError } = await supabase
            .from('Employee')
            .update(updatePayload)
            .eq('employee_id', employee.employee_id)
            .select()
            .single();

        if (updateError) {
            return errorResponse(`Failed to complete onboarding: ${updateError.message}`, 500);
        }

        // 6. If user doesn't already have a User record (employee role), create one
        const { data: existingUser } = await supabase
            .from('User')
            .select('user_id')
            .eq('user_id', user.id)
            .maybeSingle();

        if (!existingUser) {
            // This is a regular employee (not a manager — managers get their User record at invite time)
            // Employees don't need a User record since they use the Employee table directly
            // But if your auth system requires it, uncomment below:
            // await supabase.from('User').insert({
            //     user_id: user.id,
            //     business_id: employee.business_id,
            //     role: 'employee', // Would need to add 'employee' to UserRole type
            //     first_name: employee.first_name,
            //     last_name: employee.last_name,
            // });
        }

        // 7. Initialize Leave Balances
        const { data: leaveTypes } = await supabase
            .from('LeaveType')
            .select('leave_type_id')
            .eq('business_id', employee.business_id);

        if (leaveTypes && leaveTypes.length > 0) {
            const currentYear = new Date().getFullYear();
            const balanceData = leaveTypes.map((lt: any) => ({
                employee_id: employee.employee_id,
                leave_type_id: lt.leave_type_id,
                business_id: employee.business_id,
                accrued_hours: 0,
                taken_hours: 0,
                pending_hours: 0,
                year: currentYear,
                updated_at: new Date().toISOString()
            }));

            await supabase.from('LeaveBalance').insert(balanceData);
        }

        // 8. Audit log
        await logAudit({
            businessId: employee.business_id,
            tableName: 'Employee',
            recordId: employee.employee_id,
            action: 'UPDATE',
            changedBy: user.id,
            beforeValue: employee,
            afterValue: updatedEmployee,
            reason: 'Employee completed self-onboarding'
        });

        return successResponse(updatedEmployee, 'Onboarding completed successfully! Welcome aboard.');
    } catch (error: any) {
        console.error('Onboarding error:', error);
        return errorResponse(error.message || 'Internal server error', 500);
    }
}
