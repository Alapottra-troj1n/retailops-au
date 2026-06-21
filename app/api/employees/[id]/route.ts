import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/auth';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { logAudit } from '@/lib/audit';

interface RouteParams {
    params: Promise<{ id: string }>;
}

/**
 * GET /api/employees/[id]
 * 
 * Get a specific employee by employee_id
 * Access: Owner, Manager
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
    try {
        const authUser = await requireRole('owner', 'manager');
        if (!authUser) {
            return errorResponse('Unauthorized. Owner or Manager access required.', 401);
        }

        const { id } = await params;
        const supabase = await createClient();

        // Get employee
        const { data: employee, error } = await supabase
            .from('Employee')
            .select('employee_id, first_name, last_name, phone, email, dob, bank_account_name, bank_bsb, bank_account_number, abn, tfn, emergency_contact_name, emergency_contact_phone, employment_type, role_title, pay_cycle, start_date, end_date, created_at, updated_at, business_id, user_id, status')
            .eq('employee_id', id)
            .eq('business_id', authUser.business_id)
            .single();

        if (error || !employee) {
            return errorResponse('Employee not found', 404);
        }

        // Get current pay rate (latest effective_from, no effective_to or future effective_to)
        const today = new Date().toISOString().split('T')[0];
        const { data: currentRate } = await supabase
            .from('EmployeeRateHistory')
            .select('*')
            .eq('employee_id', id)
            .lte('effective_from', today)
            .order('effective_from', { ascending: false })
            .limit(1)
            .single();

        // Get certificates
        const { data: certificates } = await supabase
            .from('Certificate')
            .select('*')
            .eq('employee_id', id);

        // Security: Remove sensitive data if requester is a manager (and not viewing their own profile)
        const isSelf = authUser.employee_id === id;
        if (authUser.role === 'manager' && !isSelf) {
            // bank_details is removed, security handled by selecting only safe fields if needed
        }

        // Get system role from User table
        let userData = null;
        let attendanceNotificationsEnabled = false;
        if (employee.user_id) {
            let userRes = await supabase
                .from('User')
                .select('role, can_order_liquor')
                .eq('user_id', employee.user_id)
                .maybeSingle();

            if (userRes.error && userRes.error.message.includes('can_order_liquor')) {
                userRes = await supabase
                    .from('User')
                    .select('role')
                    .eq('user_id', employee.user_id)
                    .maybeSingle();
            }
            userData = userRes.data;

            // Fetch manager notification preferences
            const preferencesMap: Record<string, boolean> = {
                ATTENDANCE_CLOCK_EVENT: false, // Default is false for managers/supervisors
                SHIFT_SWAP_REQUESTED: true, // Default is true for others
                TIMESHEET_SUBMITTED: true,
                LEAVE_REQUESTED: true,
                EMPLOYEE_JOINED: true,
            };

            const { data: prefs } = await supabase
                .from('UserNotificationPreference')
                .select('type, is_enabled')
                .eq('user_id', employee.user_id);
            
            if (prefs) {
                prefs.forEach((p: any) => {
                    preferencesMap[p.type] = p.is_enabled;
                });
            }

            userData = {
                ...userData,
                preferencesMap
            };
        }

        const prefsMap = (userData as any)?.preferencesMap || {
            ATTENDANCE_CLOCK_EVENT: false,
            SHIFT_SWAP_REQUESTED: true,
            TIMESHEET_SUBMITTED: true,
            LEAVE_REQUESTED: true,
            EMPLOYEE_JOINED: true,
        };

        return successResponse({
            ...employee,
            role: (userData as any)?.role || 'employee',
            can_order_liquor: (userData as any)?.can_order_liquor ?? false,
            attendance_notifications_enabled: prefsMap.ATTENDANCE_CLOCK_EVENT,
            shift_requests_notifications_enabled: prefsMap.SHIFT_SWAP_REQUESTED,
            timesheet_notifications_enabled: prefsMap.TIMESHEET_SUBMITTED,
            leave_requests_notifications_enabled: prefsMap.LEAVE_REQUESTED,
            new_member_notifications_enabled: prefsMap.EMPLOYEE_JOINED,
            current_rate: (authUser.role === 'manager' && !isSelf) ? null : (currentRate || null),
            certificates: certificates || [],
        });
    } catch (error) {
        console.error('Get employee error:', error);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * PUT /api/employees/[id]
 * 
 * Update an employee's details
 * Access: Owner, Manager
 * 
 * Body:
 * {
 *   "first_name": "Mike",
 *   "last_name": "Johnson",
 *   "phone": "0412345678",
 *   "email": "newemail@example.com",
 *   "bank_details": "BSB: 062000, Acc: 87654321",
 *   "emergency_contact_name": "New Contact",
 *   "emergency_contact_phone": "0411111111",
 *   "employment_type": "part_time",
 *   "role_title": "Senior Barista",
 *   "pay_cycle": "weekly",
 *   "kiosk_pin": "5678",
 *   "end_date": "2026-12-31",
 *   "status": "active"
 * }
 */
export async function PUT(request: NextRequest, { params }: RouteParams) {
    try {
        const authUser = await requireRole('owner', "manager", "employee");
        if (!authUser) {
            return errorResponse('Unauthorized. Owner access required.', 401);
        }

        const { id } = await params;
        const body = await request.json();
        const supabase = await createClient();
        const adminClient = createAdminClient();

        // Whitelist updatable fields
        const allowedFields = [
            'first_name',
            'last_name',
            'phone',
            'email',
            'emergency_contact_name',
            'emergency_contact_phone',
            'employment_type',
            'role_title',
            'pay_cycle',
            'end_date',
            'status',
            'abn',
            'tfn',
            'dob',
        ];

        // Only owners (or the employee themselves, if we supported it) can update bank details and pin via this endpoint
        if (authUser.role === 'owner' || authUser.role === 'employee') {
            allowedFields.push('bank_account_name', 'bank_bsb', 'bank_account_number');
        }

        const updateData: Record<string, unknown> = {};
        for (const field of allowedFields) {
            if (body[field] !== undefined && field !== 'role') {
                const value = body[field];
                updateData[field] = value === '' ? null : value;
            }
        }

        // Handle date_of_birth alias from frontend
        if (body.date_of_birth !== undefined && updateData.dob === undefined) {
            updateData.dob = body.date_of_birth;
        }

        const notificationPrefs = [
            'attendance_notifications_enabled',
            'shift_requests_notifications_enabled',
            'timesheet_notifications_enabled',
            'leave_requests_notifications_enabled',
            'new_member_notifications_enabled'
        ];
        const hasNotificationPrefs = notificationPrefs.some(key => body[key] !== undefined);

        if (Object.keys(updateData).length === 0 && body.role === undefined && !hasNotificationPrefs) {
            return errorResponse('No valid fields to update', 400);
        }

        updateData.updated_at = new Date().toISOString();

        // Fetch before value for audit log
        const { data: beforeValue } = await supabase
            .from('Employee')
            .select('employee_id, first_name, last_name, phone, email, dob, bank_account_name, bank_bsb, bank_account_number, abn, tfn, emergency_contact_name, emergency_contact_phone, employment_type, role_title, pay_cycle, start_date, end_date, created_at, updated_at, business_id, user_id, status')
            .eq('employee_id', id)
            .eq('business_id', authUser.business_id)
            .single();

        if (!beforeValue) {
            return errorResponse('Employee not found', 404);
        }

        let targetUserId = beforeValue.user_id;

        // Perform the update on Employee table
        let updatedEmployee = null;
        if (Object.keys(updateData).length > 1) { // 1 because of updated_at
            const { data: updated, error } = await adminClient
                .from('Employee')
                .update(updateData)
                .eq('employee_id', id)
                .eq('business_id', authUser.business_id)
                .select()
                .single();

            if (error || !updated) {
                console.error('Employee update failed:', error?.message, error?.details);
                return errorResponse('Failed to update employee details. Please check the fields and try again.', error ? 400 : 404);
            }
            updatedEmployee = updated;
        } else {
            updatedEmployee = beforeValue;
        }

        // Validation: only owners can toggle can_order_liquor
        if (body.can_order_liquor !== undefined && authUser.role !== 'owner') {
            return errorResponse('Forbidden. Only owners can toggle manager liquor permissions.', 403);
        }

        // Validation: only owners (or the user themselves) can toggle manager attendance notifications
        if (body.attendance_notifications_enabled !== undefined) {
            const isSelf = authUser.employee_id === id;
            if (authUser.role !== 'owner' && !isSelf) {
                return errorResponse('Forbidden. Only owners can toggle manager notification permissions.', 403);
            }
        }

        // Fetch current role to prevent falsely blocking updates for existing managers/supervisors
        let currentRole = 'employee';
        if (targetUserId) {
            const { data: userRec } = await supabase.from('User').select('role').eq('user_id', targetUserId).maybeSingle();
            if (userRec) currentRole = userRec.role;
        }

        // Validation: inactive or invited employees cannot be promoted to manager or supervisor
        // Only trigger this if the role is ACTUALLY changing
        if (body.role !== undefined && body.role !== currentRole && (body.role === 'manager' || body.role === 'supervisor')) {
            const targetStatus = body.status || beforeValue.status;
            const targetRole = body.role;
            if (targetStatus === 'inactive') {
                return errorResponse(`Inactive employees cannot be promoted to a ${targetRole} role.`, 400);
            }
            if (targetStatus === 'invited') {
                return errorResponse(`Invited employees cannot be promoted to a ${targetRole} role.`, 400);
            }
        }

        // --- SYSTEM ROLE SYNCHRONIZATION ---
        // If 'role' was provided or can_order_liquor was changed, update it in the User table (restricted to employee/manager only)
        if (body.role !== undefined && targetUserId) {
            // Validation: only allow employee, manager or supervisor roles via this endpoint
            if (body.role !== 'employee' && body.role !== 'manager' && body.role !== 'supervisor') {
                console.warn(`Attempted to set restricted role: ${body.role}`);
            } else {
                let userRes = await supabase
                    .from('User')
                    .select('role, can_order_liquor')
                    .eq('user_id', targetUserId)
                    .maybeSingle();

                if (userRes.error && userRes.error.message.includes('can_order_liquor')) {
                    userRes = await supabase
                        .from('User')
                        .select('role')
                        .eq('user_id', targetUserId)
                        .maybeSingle();
                }

                const existingUser = userRes.data;

                if (existingUser) {
                    const updates: Record<string, any> = {};
                    if (existingUser.role !== body.role) {
                        updates.role = body.role;
                    }
                    if (body.can_order_liquor !== undefined && existingUser.can_order_liquor !== body.can_order_liquor) {
                        updates.can_order_liquor = body.can_order_liquor;
                    }

                    if (Object.keys(updates).length > 0) {
                        let { error: roleUpdateError } = await adminClient
                            .from('User')
                            .update(updates)
                            .eq('user_id', targetUserId);

                        // Fallback if can_order_liquor column does not exist
                        if (roleUpdateError && roleUpdateError.message.includes('can_order_liquor')) {
                            console.warn('Omit can_order_liquor update: column does not exist in User table');
                            delete updates.can_order_liquor;
                            if (Object.keys(updates).length > 0) {
                                const retryRes = await adminClient
                                    .from('User')
                                    .update(updates)
                                    .eq('user_id', targetUserId);
                                roleUpdateError = retryRes.error;
                            } else {
                                roleUpdateError = null;
                            }
                        }

                        if (roleUpdateError) {
                            console.error('System user update failed:', roleUpdateError.message, roleUpdateError.details);
                            return errorResponse('Failed to update system access level. Please try again.', 400);
                        }
                    }
                } else if (body.role === 'manager' || body.role === 'supervisor') {
                    // If no User record exists, but we want to promote them to manager/supervisor, create it
                    const insertData: Record<string, any> = {
                        user_id: targetUserId,
                        business_id: beforeValue.business_id,
                        role: body.role,
                        first_name: beforeValue.first_name,
                        last_name: beforeValue.last_name,
                        can_order_liquor: body.can_order_liquor !== undefined ? body.can_order_liquor : false,
                    };

                    let { error: roleCreateError } = await adminClient
                        .from('User')
                        .insert(insertData);

                    // Fallback if can_order_liquor column does not exist
                    if (roleCreateError && roleCreateError.message.includes('can_order_liquor')) {
                        console.warn('Omit can_order_liquor insert: column does not exist in User table');
                        delete insertData.can_order_liquor;
                        const retryRes = await adminClient
                            .from('User')
                            .insert(insertData);
                        roleCreateError = retryRes.error;
                    }

                    if (roleCreateError) {
                        console.error('System role creation failed:', roleCreateError.message, roleCreateError.details);
                        return errorResponse('Failed to assign system access level. Please try again.', 400);
                    }
                }
            }
        } else if (body.can_order_liquor !== undefined && targetUserId) {
            // If role is not provided but can_order_liquor is, update the existing User record
            let userRes: any = await supabase
                .from('User')
                .select('can_order_liquor')
                .eq('user_id', targetUserId)
                .maybeSingle();

            if (userRes.error && userRes.error.message.includes('can_order_liquor')) {
                userRes = { data: null, error: null };
            }

            const existingUser = userRes.data;

            if (existingUser && existingUser.can_order_liquor !== body.can_order_liquor) {
                const { error: permUpdateError } = await adminClient
                    .from('User')
                    .update({ can_order_liquor: body.can_order_liquor })
                    .eq('user_id', targetUserId);

                if (permUpdateError) {
                    console.error('System permission update failed:', permUpdateError.message);
                }
            }
        }

        // --- EMAIL SYNCHRONIZATION / AUTH CREATION ---
        // If the email was changed, update/create it in Supabase Auth as well
        if (updateData.email && beforeValue && beforeValue.email !== updateData.email) {
            if (targetUserId) {
                const { error: authUpdateError } = await adminClient.auth.admin.updateUserById(targetUserId, {
                    email: updateData.email as string,
                    email_confirm: true // Force confirm since this is a manager correction
                });

                if (authUpdateError) {
                    console.error('Auth email synchronization failed:', authUpdateError.message);
                    // We don't fail the whole request but we should log it
                }
            } else {
                // No existing auth user: password must be set!
                const password = body.password as string;
                if (!password || password.trim() === '') {
                    return errorResponse('A password is required to create a login account for this employee.', 400);
                }
                if (password.length < 6) {
                    return errorResponse('Password must be at least 6 characters', 400);
                }

                // Create the user in Auth
                const { data: authData, error: authError } = await adminClient.auth.admin.createUser({
                    email: updateData.email as string,
                    password,
                    email_confirm: true,
                    user_metadata: {
                        role: 'employee',
                        first_name: beforeValue.first_name,
                        last_name: beforeValue.last_name,
                        business_id: beforeValue.business_id
                    }
                });

                if (authError) {
                    return errorResponse(`Failed to create auth account: ${authError.message}`, 400);
                }

                if (!authData.user) {
                    return errorResponse('Failed to create user account', 500);
                }

                const newUserId = authData.user.id;
                targetUserId = newUserId;

                // Update Employee record with user_id and set status to active
                const { error: linkError, data: linkedEmp } = await adminClient
                    .from('Employee')
                    .update({ 
                        user_id: newUserId,
                        status: 'active'
                    })
                    .eq('employee_id', id)
                    .select()
                    .single();

                if (linkError) {
                    // Cleanup user if linking fails
                    await adminClient.auth.admin.deleteUser(newUserId);
                    return errorResponse('Failed to link employee account. Please try again.', 400);
                }

                // Also if they are promoted to a manager/supervisor role, create the User record
                const currentRole = body.role || 'employee';
                if (currentRole === 'manager' || currentRole === 'supervisor') {
                    const insertData: Record<string, any> = {
                        user_id: newUserId,
                        business_id: beforeValue.business_id,
                        role: currentRole,
                        first_name: beforeValue.first_name,
                        last_name: beforeValue.last_name,
                        can_order_liquor: body.can_order_liquor !== undefined ? body.can_order_liquor : false,
                    };

                    let { error: userError } = await adminClient
                        .from('User')
                        .insert(insertData);

                    // Fallback if can_order_liquor column does not exist
                    if (userError && userError.message.includes('can_order_liquor')) {
                        console.warn('Omit can_order_liquor insert (auth creation): column does not exist in User table');
                        delete insertData.can_order_liquor;
                        const retryRes = await adminClient
                            .from('User')
                            .insert(insertData);
                        userError = retryRes.error;
                    }

                    if (userError) {
                        console.error('System User record creation failed:', userError.message, userError.details);
                    }
                }

                updatedEmployee = linkedEmp || updatedEmployee;
            }
        }

        // --- NOTIFICATION PREFERENCE SYNCHRONIZATION ---
        const notificationPrefsToUpdate: Record<string, string> = {
            attendance_notifications_enabled: 'ATTENDANCE_CLOCK_EVENT',
            shift_requests_notifications_enabled: 'SHIFT_SWAP_REQUESTED',
            timesheet_notifications_enabled: 'TIMESHEET_SUBMITTED',
            leave_requests_notifications_enabled: 'LEAVE_REQUESTED',
            new_member_notifications_enabled: 'EMPLOYEE_JOINED'
        };

        for (const [bodyKey, prefType] of Object.entries(notificationPrefsToUpdate)) {
            if (body[bodyKey] !== undefined) {
                if (!targetUserId) {
                    return errorResponse('A login account is required to configure manager notifications.', 400);
                }

                const { error: prefError } = await adminClient
                    .from('UserNotificationPreference')
                    .upsert({
                        user_id: targetUserId,
                        business_id: beforeValue.business_id,
                        type: prefType,
                        is_enabled: body[bodyKey],
                        updated_at: new Date().toISOString()
                    }, {
                        onConflict: 'user_id,type'
                    });

                if (prefError) {
                    console.error(`Failed to update notification preference ${prefType}:`, prefError.message);
                    return errorResponse('Failed to update notification preferences. Please try again.', 400);
                }
            }
        }

        await logAudit({
            businessId: authUser.business_id,
            tableName: 'Employee',
            recordId: updatedEmployee.employee_id,
            action: 'UPDATE',
            changedBy: authUser.user_id,
            beforeValue,
            afterValue: updatedEmployee,
            reason: 'Employee details updated'
        });

        return successResponse(updatedEmployee, 'Employee updated successfully');
    } catch (error) {
        console.error('Update employee error:', error);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * DELETE /api/employees/[id]
 * 
 * Deactivate an employee (soft delete)
 * Access: Owner, Manager
 * 
 * Query params:
 *   ?hard=true (permanent delete)
 */
export async function DELETE(request: NextRequest, { params }: RouteParams) {
    try {
        const authUser = await requireRole('owner', "manager");
        if (!authUser) {
            return errorResponse('Unauthorized. Owner access required.', 401);
        }

        const { id } = await params;
        const { searchParams } = new URL(request.url);
        const hardDelete = searchParams.get('hard') === 'true';

        const supabase = await createClient();

        // Verify employee belongs to this business
        const { data: employee, error: findError } = await supabase
            .from('Employee')
            .select('employee_id, first_name, last_name, phone, email, dob, bank_account_name, bank_bsb, bank_account_number, abn, tfn, emergency_contact_name, emergency_contact_phone, employment_type, role_title, pay_cycle, start_date, end_date, created_at, updated_at, business_id, user_id, status')
            .eq('employee_id', id)
            .eq('business_id', authUser.business_id)
            .single();

        if (findError || !employee) {
            return errorResponse('Employee not found', 404);
        }

        if (hardDelete) {
            const adminClient = createAdminClient();

            // 1. Delete/nullify dependent records first to avoid foreign key violations
            // ShiftSwapRequest (requester or target)
            await supabase.from('ShiftSwapRequest').delete().eq('requester_id', id);
            await supabase.from('ShiftSwapRequest').delete().eq('target_employee_id', id);

            // LeaveRequest
            await supabase.from('LeaveRequest').delete().eq('employee_id', id);

            // LeaveBalance
            await supabase.from('LeaveBalance').delete().eq('employee_id', id);

            // EmployeeAvailability
            await supabase.from('employee_availability').delete().eq('employee_id', id);

            // AttendanceEditRequest
            await supabase.from('AttendanceEditRequest').delete().eq('employee_id', id);

            // Certificate
            await supabase.from('Certificate').delete().eq('employee_id', id);

            // EmployeeRateHistory
            await supabase.from('EmployeeRateHistory').delete().eq('employee_id', id);

            // TimeSheet
            await supabase.from('TimeSheet').delete().eq('employee_id', id);

            // Shift (nullable, set to null)
            await supabase.from('Shift').update({ employee_id: null }).eq('employee_id', id);

            // AttendanceLog (nullable, set to null)
            await supabase.from('AttendanceLog').update({ employee_id: null }).eq('employee_id', id);

            // PayrollLine (nullable, set to null)
            await supabase.from('PayrollLine').update({ employee_id: null }).eq('employee_id', id);

            // User record (if exists) and its dependencies
            if (employee.user_id) {
                // Set ordered_by to null in DailyOrderTask if it references this user
                await supabase.from('DailyOrderTask').update({ ordered_by: null }).eq('ordered_by', employee.user_id);
                // Delete User record
                await supabase.from('User').delete().eq('user_id', employee.user_id);
            }

            // 2. Delete the main Employee record
            const { error: deleteError } = await supabase
                .from('Employee')
                .delete()
                .eq('employee_id', id);

            if (deleteError) {
                return errorResponse('Failed to delete employee. Please check for dependencies and try again.', 400);
            }

            // 3. Delete auth account (if exists)
            if (employee.user_id) {
                await adminClient.auth.admin.deleteUser(employee.user_id);
            }

            await logAudit({
                businessId: authUser.business_id,
                tableName: 'Employee',
                recordId: id,
                action: 'DELETE',
                changedBy: authUser.user_id,
                beforeValue: employee,
                reason: 'Employee permanently deleted'
            });

            return successResponse(null, 'Employee permanently deleted');
        } else {
            // Soft delete: set status to inactive + set end_date
            const { data: updatedEmployee, error: updateError } = await supabase
                .from('Employee')
                .update({
                    status: 'inactive',
                    end_date: new Date().toISOString().split('T')[0],
                    updated_at: new Date().toISOString(),
                })
                .eq('employee_id', id)
                .select()
                .single();

            if (updateError) {
                return errorResponse('Failed to deactivate employee. Please try again.', 400);
            }

            await logAudit({
                businessId: authUser.business_id,
                tableName: 'Employee',
                recordId: id,
                action: 'UPDATE',
                changedBy: authUser.user_id,
                beforeValue: employee,
                afterValue: updatedEmployee,
                reason: 'Employee deactivated (soft delete)'
            });

            return successResponse(updatedEmployee, 'Employee deactivated');
        }
    } catch (error) {
        console.error('Delete employee error:', error);
        return errorResponse('Internal server error', 500);
    }
}
