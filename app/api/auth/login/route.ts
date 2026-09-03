import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { successResponse, errorResponse, validateRequiredFields } from '@/lib/api-helpers';
import { enforceRateLimitAsync, LOGIN_IP_RULE, LOGIN_EMAIL_RULE } from '@/lib/rate-limit';
import { createAdminClient } from '@/lib/supabase/admin';
import { grantedModules, slugPathFor, primaryPathFor } from '@/lib/permissions/modules';
import type { PermissionMap } from '@/types/database';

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

            // ── Resolve a custom role, and decide where to land ──────────────
            //
            // Two things are settled here rather than left to the client and the
            // middleware:
            //
            //  1. WHERE TO GO. A custom role may not hold `dashboard`, so there
            //     is no fixed landing page for it — it depends on the matrix.
            //     The client used to push /manager/dashboard and rely on the
            //     middleware bouncing it onward, which meant a successful login
            //     deliberately navigated to a page the user is forbidden and
            //     hoped for a redirect. When that bounce did not land, the
            //     "Welcome back!" toast fired and the browser simply stayed on
            //     the login form. Everything needed to compute the real
            //     destination is already in hand right here.
            //
            //  2. THE METADATA. getAuthUser() and the middleware both serve the
            //     permission matrix out of user_metadata, and this route is the
            //     one place guaranteed to run on every sign-in. Writing the
            //     matrix here means a user whose role changed while they were
            //     signed out gets it immediately, instead of on whichever later
            //     request happens to miss the cache.
            let customRole: { name: string; slug: string | null; permissions: PermissionMap } | null = null;

            if (userRecord.role === 'custom' && userRecord.custom_role_id) {
                const adminClient = createAdminClient();
                const { data: roleRow } = await adminClient
                    .from('CustomRole')
                    .select('name, slug, permissions, is_active, business_id')
                    .eq('role_id', userRecord.custom_role_id)
                    .maybeSingle();

                if (roleRow && roleRow.is_active && roleRow.business_id === userRecord.business_id) {
                    customRole = {
                        name: roleRow.name,
                        slug: roleRow.slug ?? null,
                        permissions: (roleRow.permissions ?? {}) as PermissionMap,
                    };
                }
            }

            // Refresh the cached metadata whenever it disagrees with the row, or
            // whenever a custom role's matrix is missing from it.
            const metadataStale =
                authData.user.user_metadata?.role !== userRecord.role ||
                (userRecord.role === 'custom' && !('permissions' in (authData.user.user_metadata || {})));

            if (metadataStale) {
                const adminClient = createAdminClient();
                await adminClient.auth.admin.updateUserById(userId, {
                    user_metadata: {
                        ...authData.user.user_metadata,
                        role: userRecord.role,
                        custom_role_id: userRecord.custom_role_id ?? null,
                        role_name: customRole?.name ?? null,
                        role_slug: customRole?.slug ?? null,
                        // Empty, never absent, for a custom role whose row no
                        // longer resolves — they must end up with no access
                        // rather than an unchecked one.
                        permissions: userRecord.role === 'custom' ? (customRole?.permissions ?? {}) : null,
                    }
                }).catch(err => console.error('Failed to update metadata role on login:', err));
            }

            // Mirrors dashboardFor() in lib/supabase/middleware.ts.
            const landingFor = (): string => {
                if (userRecord.role === 'owner') return '/owner/dashboard';
                if (userRecord.role === 'manager') return '/manager/dashboard';
                if (userRecord.role === 'supervisor') return '/supervisor/dashboard';
                if (userRecord.role === 'custom') {
                    const [first] = grantedModules(customRole?.permissions);
                    // Signed in with nothing granted. /profile is reachable by
                    // any authenticated user, so it breaks the loop and shows
                    // them something — sending them back to /login would look
                    // exactly like a failed sign-in.
                    if (!first) return '/profile';
                    return customRole?.slug
                        ? slugPathFor(customRole.slug, first)
                        : primaryPathFor(first);
                }
                return '/manager/dashboard';
            };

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
                redirect: landingFor(),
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

        // Authenticated, but no User row and no Employee row: an account left
        // behind by a registration or invitation that failed half-way. It is
        // cleared automatically the next time this email is registered or
        // invited (see lib/supabase/reclaim-auth-user.ts), so tell them that
        // rather than "contact your administrator".
        return errorResponse(
            'This account was never fully set up. Please register your business again, or ask your manager to invite you.',
            403
        );

    } catch (error) {
        console.error('Login error:', error);
        return errorResponse('Internal server error', 500);
    }
}
