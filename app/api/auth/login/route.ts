import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { successResponse, errorResponse, validateRequiredFields } from '@/lib/api-helpers';
import { enforceRateLimitAsync, LOGIN_IP_RULE, LOGIN_EMAIL_RULE } from '@/lib/rate-limit';

/**
 * POST /api/auth/login
 * 
 * Login for Owner, Manager, or Employee
 * Access: Public
 * 
 * Body:
 * {
 *   "email": "user@example.com",
 *   "password": "password123"
 * }
 */
export async function POST(request: NextRequest) {
    try {
        const body = await request.json();

        // Validate required fields
        const validationError = validateRequiredFields(body, ['email', 'password']);
        if (validationError) {
            return errorResponse(validationError, 400);
        }

        const { email, password } = body;

        // Throttle password guessing from both directions: one caller working
        // through many accounts, and many callers working on one account.
        const limitedByIp = await enforceRateLimitAsync(request, 'login-ip', LOGIN_IP_RULE);
        if (limitedByIp) return limitedByIp;

        const limitedByEmail = await enforceRateLimitAsync(
            request, 'login-email', LOGIN_EMAIL_RULE, String(email).trim().toLowerCase()
        );
        if (limitedByEmail) return limitedByEmail;

        const supabase = await createClient();

        // Step 1: Sign in with Supabase Auth
        const { data: authData, error: authError } = await supabase.auth.signInWithPassword({
            email,
            password,
        });

        if (authError) {
            return errorResponse('Invalid email or password', 401);
        }

        const userId = authData.user.id;

        // Check if email is confirmed
        if (!authData.user.email_confirmed_at && !authData.user.confirmed_at) {
            console.warn(`User ${userId} attempted login before email confirmation.`);
            return errorResponse('Please verify your email address before signing in.', 403);
        }

        // Step 2: Check if user is Owner/Manager (User table)
        const { data: userRecord, error: userError } = await supabase
            .from('User')
            .select('*, Business(*)')
            .eq('user_id', userId)
            .single();

        if (userRecord && !userError) {
            // A manager or supervisor has BOTH a User row and an Employee row.
            // Deactivating them from the employee list is a soft delete: it sets
            // Employee.status = 'inactive' and leaves the User row and the auth
            // account untouched. Because this branch returned as soon as it found
            // a User row, a deactivated manager kept signing in with full manager
            // access — the status check below, on the employee path, never ran for
            // them. Owners have no Employee row, so they are unaffected.
            const { data: linkedEmployee } = await supabase
                .from('Employee')
                .select('status')
                .eq('user_id', userId)
                .maybeSingle();

            if (linkedEmployee?.status === 'inactive') {
                return errorResponse('Your account is currently inactive. Please contact your manager.', 403);
            }

            // Update metadata to include role if not present or incorrect
            if (authData.user.user_metadata?.role !== userRecord.role) {
                const { createAdminClient } = await import('@/lib/supabase/admin');
                const adminClient = createAdminClient();
                await adminClient.auth.admin.updateUserById(userId, {
                    user_metadata: { ...authData.user.user_metadata, role: userRecord.role }
                }).catch(err => console.error('Failed to update metadata role on login:', err));
            }

            return successResponse({
                user: {
                    user_id: userId,
                    email: authData.user.email,
                    role: userRecord.role,
                    first_name: userRecord.first_name,
                    last_name: userRecord.last_name,
                    business_id: userRecord.business_id,
                    business: userRecord.Business,
                },
                redirect: userRecord.role === 'owner' ? '/owner/dashboard' : '/manager/dashboard',
                session: authData.session,
            }, 'Login successful');
        }

        // Step 3: Check if user is an Employee
        const { data: employeeRecord, error: employeeError } = await supabase
            .from('Employee')
            .select('*')
            .eq('user_id', userId)
            .single();

        if (employeeRecord && !employeeError) {
            if (employeeRecord.status === 'inactive') {
                return errorResponse('Your account is currently inactive. Please contact your manager.', 403);
            }

            // Update metadata to include role if not present or incorrect
            if (authData.user.user_metadata?.role !== 'employee') {
                const { createAdminClient } = await import('@/lib/supabase/admin');
                const adminClient = createAdminClient();
                await adminClient.auth.admin.updateUserById(userId, {
                    user_metadata: { ...authData.user.user_metadata, role: 'employee' }
                }).catch(err => console.error('Failed to update metadata role on login:', err));
            }

            return successResponse({
                user: {
                    user_id: userId,
                    email: authData.user.email,
                    role: 'employee',
                    first_name: employeeRecord.first_name,
                    last_name: employeeRecord.last_name,
                    employee_id: employeeRecord.employee_id,
                    business_id: employeeRecord.business_id,
                },
                redirect: '/employee/dashboard',
                session: authData.session,
            }, 'Login successful');
        }

        // User authenticated but no role found
        return errorResponse('Account exists but no role assigned. Contact your administrator.', 403);

    } catch (error) {
        console.error('Login error:', error);
        return errorResponse('Internal server error', 500);
    }
}
