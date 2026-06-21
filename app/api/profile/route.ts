import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { logAudit } from '@/lib/audit';

export async function GET(request: NextRequest) {
    try {
        const supabase = await createClient();
        const { data: { user }, error: authError } = await supabase.auth.getUser();

        if (authError || !user) {
            return errorResponse('Not authenticated', 401);
        }

        // Try Owner/Manager/Supervisor table
        const { data: userRecord } = await supabase
            .from('User')
            .select('*, Business(*)')
            .eq('user_id', user.id)
            .single();

        if (userRecord) {
            if (userRecord.role === 'owner') {
                return successResponse(userRecord);
            }

            // For managers/supervisors, they also have an Employee record
            const { data: employeeRecord } = await supabase
                .from('Employee')
                .select('*, Business(*), EmployeeRateHistory(*)')
                .eq('user_id', user.id)
                .single();

            if (employeeRecord) {
                let current_rate = null;
                if (employeeRecord.EmployeeRateHistory && employeeRecord.EmployeeRateHistory.length > 0) {
                    const sorted = employeeRecord.EmployeeRateHistory.sort((a: any, b: any) =>
                        new Date(b.effective_from).getTime() - new Date(a.effective_from).getTime()
                    );
                    current_rate = sorted[0];
                }
                const { ...safeEmployeeRecord } = employeeRecord;
                return successResponse({
                    ...safeEmployeeRecord,
                    current_rate,
                    role: userRecord.role,
                    first_name: userRecord.first_name || employeeRecord.first_name,
                    last_name: userRecord.last_name || employeeRecord.last_name,
                });
            }
            return successResponse(userRecord);
        }

        // Try Employee table
        const { data: employeeRecord } = await supabase
            .from('Employee')
            .select('*, Business(*), EmployeeRateHistory(*)')
            .eq('user_id', user.id)
            .single();

        if (employeeRecord) {
            // Fetch role from User table
            const { data: userData } = await supabase
                .from('User')
                .select('role')
                .eq('user_id', user.id)
                .maybeSingle();

            // Sort to get current rate
            let current_rate = null;
            if (employeeRecord.EmployeeRateHistory && employeeRecord.EmployeeRateHistory.length > 0) {
                const sorted = employeeRecord.EmployeeRateHistory.sort((a: any, b: any) =>
                    new Date(b.effective_from).getTime() - new Date(a.effective_from).getTime()
                );
                current_rate = sorted[0];
            }
            const { ...safeEmployeeRecord } = employeeRecord;
            return successResponse({
                ...safeEmployeeRecord,
                current_rate,
                role: userData?.role || 'employee'
            });
        }

        return errorResponse('Profile not found', 404);
    } catch (error: any) {
        return errorResponse(error.message, 500);
    }
}

export async function PUT(request: NextRequest) {
    try {
        const supabase = await createClient();
        const { data: { user }, error: authError } = await supabase.auth.getUser();

        if (authError || !user) {
            return errorResponse('Not authenticated', 401);
        }

        const body = await request.json();

        // Check if updating User or Employee to determine allowed fields
        const { data: existingUser } = await supabase
            .from('User')
            .select('user_id, business_id, role')
            .eq('user_id', user.id)
            .single();

        const { data: existingEmployee } = await supabase
            .from('Employee')
            .select('employee_id, user_id, business_id')
            .eq('user_id', user.id)
            .single();

        let allowedUpdates: any = {};
        const businessUpdates = body.business ? {
            business_name: body.business.business_name,
            abn: body.business.abn,
            state: body.business.state,
            labour_threshold_min: body.business.labour_threshold_min,
            labour_theshold_max: body.business.labour_theshold_max,
        } : null;

        if (existingUser) {
            // User table (Owners/Managers/Supervisors) allows Name updates
            allowedUpdates.first_name = body.first_name;
            allowedUpdates.last_name = body.last_name;

            // If it is a manager/supervisor who also has an Employee record, allow Employee fields
            if (existingUser.role !== 'owner' && existingEmployee) {
                allowedUpdates.phone = body.phone;
                allowedUpdates.email = body.email;
                allowedUpdates.dob = body.dob;
                allowedUpdates.bank_account_name = body.bank_account_name;
                allowedUpdates.bank_bsb = body.bank_bsb;
                allowedUpdates.bank_account_number = body.bank_account_number;
                allowedUpdates.abn = body.abn;
                allowedUpdates.tfn = body.tfn;
                allowedUpdates.emergency_contact_name = body.emergency_contact_name;
                allowedUpdates.emergency_contact_phone = body.emergency_contact_phone;
            }
        } else if (existingEmployee) {
            // Employee table allows full profile updates
            allowedUpdates = {
                first_name: body.first_name,
                last_name: body.last_name,
                phone: body.phone,
                email: body.email,
                dob: body.dob,
                bank_account_name: body.bank_account_name,
                bank_bsb: body.bank_bsb,
                bank_account_number: body.bank_account_number,
                abn: body.abn,
                tfn: body.tfn,
                emergency_contact_name: body.emergency_contact_name,
                emergency_contact_phone: body.emergency_contact_phone,
            };
        } else {
            return errorResponse('Profile not found', 404);
        }

        // Remove undefined fields from allowedUpdates
        Object.keys(allowedUpdates).forEach((key) => {
            if (allowedUpdates[key] === undefined) {
                delete allowedUpdates[key];
            }
        });

        // Remove undefined fields from businessUpdates
        if (businessUpdates) {
            Object.keys(businessUpdates).forEach((key) => {
                if ((businessUpdates as any)[key] === undefined) {
                    delete (businessUpdates as any)[key];
                }
            });
        }

        if (Object.keys(allowedUpdates).length === 0 && (!businessUpdates || Object.keys(businessUpdates).length === 0)) {
            return errorResponse('No valid fields to update', 400);
        }

        if (existingUser) {
            const userUpdates: any = {};
            if (allowedUpdates.first_name !== undefined) userUpdates.first_name = allowedUpdates.first_name;
            if (allowedUpdates.last_name !== undefined) userUpdates.last_name = allowedUpdates.last_name;

            if (Object.keys(userUpdates).length > 0) {
                const { error: userUpdateErr } = await supabase
                    .from('User')
                    .update(userUpdates)
                    .eq('user_id', user.id);

                if (userUpdateErr) return errorResponse(userUpdateErr.message, 400);
            }

            // If owner, update business info if provided
            if (existingUser.role === 'owner' && businessUpdates && Object.keys(businessUpdates).length > 0) {
                const { error: bizError } = await supabase
                    .from('Business')
                    .update(businessUpdates)
                    .eq('business_id', existingUser.business_id);

                if (bizError) return errorResponse(bizError.message, 400);
            }

            // If manager/supervisor, update Employee details
            if (existingUser.role !== 'owner' && existingEmployee) {
                const empUpdates = { ...allowedUpdates };
                delete empUpdates.first_name;
                delete empUpdates.last_name;

                if (Object.keys(empUpdates).length > 0) {
                    if (empUpdates.email && empUpdates.email !== user.email) {
                        const adminClient = createAdminClient();
                        const { error: authUpdateError } = await adminClient.auth.admin.updateUserById(user.id, {
                            email: empUpdates.email as string,
                            email_confirm: true 
                        });
                        if (authUpdateError) {
                            console.error('Auth email synchronization failed:', authUpdateError.message);
                            return errorResponse(`Failed to update email: ${authUpdateError.message}`, 400);
                        }
                    }

                    const { error: empUpdateErr } = await supabase
                        .from('Employee')
                        .update(empUpdates)
                        .eq('user_id', user.id);

                    if (empUpdateErr) return errorResponse(empUpdateErr.message, 400);
                }
            }

            await logAudit({
                businessId: existingUser.business_id,
                tableName: 'User/Business/Employee',
                recordId: user.id,
                action: 'UPDATE',
                changedBy: user.id,
                afterValue: { allowedUpdates, businessUpdates },
                reason: 'Self profile/business update'
            });

            return successResponse(null, 'Profile updated successfully');
        }

        if (allowedUpdates.email && allowedUpdates.email !== user.email) {
            const adminClient = createAdminClient();
            const { error: authUpdateError } = await adminClient.auth.admin.updateUserById(user.id, {
                email: allowedUpdates.email as string,
                email_confirm: true 
            });
            if (authUpdateError) {
                console.error('Auth email synchronization failed:', authUpdateError.message);
                return errorResponse(`Failed to update email: ${authUpdateError.message}`, 400);
            }
        }

        const { error: updateError } = await supabase
            .from('Employee')
            .update(allowedUpdates)
            .eq('user_id', user.id);

        if (updateError) return errorResponse(updateError.message, 400);

        // Fetch business_id for audit logging (we know it's an employee now)
        const { data: empData } = await supabase
            .from('Employee')
            .select('business_id')
            .eq('user_id', user.id)
            .single();

        await logAudit({
            businessId: empData?.business_id,
            tableName: 'Employee',
            recordId: user.id,
            action: 'UPDATE',
            changedBy: user.id,
            afterValue: allowedUpdates,
            reason: 'Self profile update'
        });

        return successResponse(null, 'Profile updated successfully');

    } catch (error: any) {
        return errorResponse(error.message, 500);
    }
}
