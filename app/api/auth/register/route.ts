import { NextRequest } from 'next/server';
import { authClaimsUpdate } from '@/lib/auth-claims';
import { createClient } from '@/lib/supabase/server';
import { successResponse, errorResponse, validateRequiredFields } from '@/lib/api-helpers';
import { syncBusinessHolidays } from '@/lib/holiday-sync';
import { validateAbn } from '@/lib/utils/tax-id';
import { validatePassword } from '@/lib/utils/password';
import { AU_STATES, normaliseAuState } from '@/lib/utils/au-states';
import { enforceRateLimitAsync, REGISTER_RULE } from '@/lib/rate-limit';

/**
 * Undo the Business row when a later step of registration fails.
 *
 * All three rollback paths fired this delete and ignored its result. A failed
 * cleanup therefore left a Business with no owner and no way to reach it —
 * invisible in the app, and counted by /api/employees/join, which refuses
 * self-registration once more than one business exists. So a silently failed
 * rollback here disables self-registration for the real business.
 *
 * Nothing can be done about it in-request, but it must not pass unrecorded.
 */
async function rollbackBusiness(
    adminClient: { from: (t: string) => any },
    businessId: string,
    reason: string
): Promise<void> {
    const { error } = await adminClient.from('Business').delete().eq('business_id', businessId);

    if (error) {
        console.error(
            `[register] ORPHANED BUSINESS ${businessId} — ${reason}, and the rollback delete ` +
            `also failed: ${error.message}. It has no owner; remove it by hand.`
        );
    }
}

/**
 * POST /api/auth/register
 * 
 * Register a new Owner + Business
 * Access: Public
 * 
 * Body:
 * {
 *   "email": "owner@example.com",
 *   "password": "securepassword",
 *   "first_name": "John",
 *   "last_name": "Doe",
 *   "business_name": "My Restaurant",
 *   "abn": "12345678901",
 *   "state": "NSW"
 * }
 */
export async function POST(request: NextRequest) {
    try {
        const body = await request.json();

        // Validate required fields
        const limited = await enforceRateLimitAsync(request, 'register', REGISTER_RULE);
        if (limited) return limited;

        const validationError = validateRequiredFields(body, [
            'email',
            'password',
            'first_name',
            'last_name',
            'business_name',
            'abn',
            'state',
        ]);

        if (validationError) {
            return errorResponse(validationError, 400);
        }

        const { email, password, first_name, last_name, business_name, abn, state } = body;

        const passwordCheck = validatePassword(password);
        if (!passwordCheck.valid) {
            return errorResponse(passwordCheck.reason, 400);
        }

        // Validate the ABN properly. "11 digits" was the only check here, while
        // employee records have run the modulus-89 checksum since migration 010 —
        // so the one ABN that ends up on payslips and in the STP lodgement was the
        // least validated number in the system. A typo is detectable; catch it at
        // registration rather than at lodgement.
        const abnCheck = validateAbn(abn);
        if (!abnCheck.valid) {
            return errorResponse(abnCheck.reason, 400);
        }
        const abnClean = abnCheck.normalised;

        // `state` drives which public holidays this business gets: it becomes the
        // `AU-<STATE>` county filter in syncBusinessHolidays. An unrecognised value
        // matches no county, so the business would be created with national
        // holidays only and every state holiday paid at the ordinary rate instead
        // of 2.5x — silently, and for the life of the account.
        const stateClean = normaliseAuState(state);
        if (!stateClean) {
            return errorResponse(`State must be one of ${AU_STATES.join(', ')}`, 400);
        }

        const { createAdminClient } = await import('@/lib/supabase/admin');
        const adminClient = createAdminClient();

        // Step 1: Create Business record FIRST
        const { data: businessData, error: businessError } = await adminClient
            .from('Business')
            .insert({
                business_name,
                abn: abnClean,
                state: stateClean,
            })
            .select()
            .single();

        if (businessError) {
            return errorResponse(`Failed to create business: ${businessError.message}`, 400);
        }

        // Step 2: Create auth user
        const { data: authData, error: authError } = await adminClient.auth.admin.createUser({
            email,
            password,
            email_confirm: true,
            // Both blobs: app_metadata is what RLS and getAuthUser believe,
            // user_metadata is kept for sessions predating migration 030.
            ...authClaimsUpdate({
                role: 'owner',
                first_name,
                last_name,
            }, null)
        });

        if (authError) {
            await rollbackBusiness(adminClient, businessData.business_id, 'auth user creation failed');
            return errorResponse(authError.message, 400);
        }

        if (!authData.user) {
            await rollbackBusiness(adminClient, businessData.business_id, 'auth user creation returned no user');
            return errorResponse('Failed to create user account', 500);
        }

        const userId = authData.user.id;

        // Step 3: Create User record (role = owner)
        const { data: userData, error: userError } = await adminClient
            .from('User')
            .insert({
                user_id: userId,
                business_id: businessData.business_id,
                role: 'owner',
                first_name,
                last_name,
            })
            .select()
            .single();

        if (userError) {
            // ROLLBACK: Delete Auth User and Business
            const { error: authDeleteError } = await adminClient.auth.admin.deleteUser(userId);
            if (authDeleteError) {
                console.error(
                    `[register] ORPHANED AUTH USER ${userId} — the User row failed and the rollback ` +
                    `could not remove the account: ${authDeleteError.message}. It can sign in but has no profile.`
                );
            }
            await rollbackBusiness(adminClient, businessData.business_id, 'User profile creation failed');

            return errorResponse(`Failed to create user profile: ${userError.message}. Registration cancelled.`, 400);
        }

        // Step 4: Sync Public Holidays for the new business
        //
        // Deliberately NON-FATAL: the account exists and is usable without a
        // holiday calendar, and failing registration over a third-party API
        // being down would be worse. But it is LOUD — a business with no
        // holidays pays every public holiday at the ordinary rate instead of
        // 2.5x, and nothing else in the app will point that out. The owner can
        // add them by hand at /owner/settings/holidays.
        try {
            const { synced, problems } = await syncBusinessHolidays(businessData.business_id, stateClean);
            if (problems.length > 0) {
                console.error(
                    `[register] Public holiday sync for ${businessData.business_id} (${stateClean}) ` +
                    `wrote ${synced} row(s) with problems: ${problems.join(' ')}`
                );
            } else if (synced === 0) {
                console.error(
                    `[register] Public holiday sync for ${businessData.business_id} (${stateClean}) ` +
                    `reported no error but wrote nothing. Public holidays will be paid at the ordinary rate.`
                );
            }
        } catch (syncErr) {
            console.error('Failed to sync holidays during registration:', syncErr);
        }

        return successResponse(
            {
                user: {
                    user_id: userId,
                    email,
                    role: 'owner',
                    first_name,
                    last_name,
                },
                business: businessData,
                session: null,
            },
            'Registration successful',
            201
        );
    } catch (error) {
        console.error('Registration error:', error);
        return errorResponse('Internal server error', 500);
    }
}
