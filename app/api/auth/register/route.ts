import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { successResponse, errorResponse, validateRequiredFields } from '@/lib/api-helpers';
import { syncBusinessHolidays } from '@/lib/holiday-sync';
import { getSiteUrl } from '@/lib/utils/url';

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

        // Validate password length
        if (password.length < 6) {
            return errorResponse('Password must be at least 6 characters', 400);
        }

        // Validate ABN format (11 digits for Australian Business Number)
        const abnClean = abn.replace(/\s/g, '');
        if (!/^\d{11}$/.test(abnClean)) {
            return errorResponse('ABN must be 11 digits', 400);
        }

        const { createAdminClient } = await import('@/lib/supabase/admin');
        const adminClient = createAdminClient();

        // Step 1: Create Business record FIRST
        const { data: businessData, error: businessError } = await adminClient
            .from('Business')
            .insert({
                business_name,
                abn: abnClean,
                state,
            })
            .select()
            .single();

        if (businessError) {
            return errorResponse(`Failed to create business: ${businessError.message}`, 400);
        }

        // Step 2: Create auth user
        const siteUrl = getSiteUrl(request);
        const { data: authData, error: authError } = await adminClient.auth.admin.createUser({
            email,
            password,
            email_confirm: true,
            user_metadata: {
                role: 'owner',
                first_name,
                last_name,
            }
        });

        if (authError) {
            // Cleanup business
            await adminClient.from('Business').delete().eq('business_id', businessData.business_id);
            return errorResponse(authError.message, 400);
        }

        if (!authData.user) {
            await adminClient.from('Business').delete().eq('business_id', businessData.business_id);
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
            await adminClient.auth.admin.deleteUser(userId);
            await adminClient.from('Business').delete().eq('business_id', businessData.business_id);
            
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
            const { synced, problems } = await syncBusinessHolidays(businessData.business_id, state);
            if (problems.length > 0) {
                console.error(
                    `[register] Public holiday sync for ${businessData.business_id} (${state}) ` +
                    `wrote ${synced} row(s) with problems: ${problems.join(' ')}`
                );
            } else if (synced === 0) {
                console.error(
                    `[register] Public holiday sync for ${businessData.business_id} (${state}) ` +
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
