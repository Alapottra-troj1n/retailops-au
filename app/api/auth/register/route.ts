import { NextRequest } from 'next/server';
import { authClaimsUpdate } from '@/lib/auth-claims';
import { createClient } from '@/lib/supabase/server';
import { successResponse, errorResponse, validateRequiredFields } from '@/lib/api-helpers';
import { syncBusinessHolidays } from '@/lib/holiday-sync';
import { validateAbn } from '@/lib/utils/tax-id';
import { validatePassword } from '@/lib/utils/password';
import { AU_STATES, AU_STATE_TIMEZONES, normaliseAuState } from '@/lib/utils/au-states';
import { enforceRateLimitAsync, REGISTER_RULE } from '@/lib/rate-limit';
import { reclaimOrphanAuthUser, describeReclaimFailure } from '@/lib/supabase/reclaim-auth-user';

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
 * Clear a Business left behind under this ABN by a registration that died
 * half-way — the ABN is UNIQUE, so until it is gone every retry fails at the
 * very first step with "Failed to create business: duplicate key".
 *
 * Only a business with NO User rows and NO Employee rows is reclaimed. One
 * with either is a live tenant, and a second registration under its ABN is
 * refused rather than merged.
 */
async function reclaimOrphanBusiness(
    adminClient: { from: (t: string) => any },
    abn: string
): Promise<'none' | 'reclaimed' | 'in_use' | { failed: string }> {
    const { data: existing } = await adminClient
        .from('Business')
        .select('business_id')
        .eq('abn', abn)
        .maybeSingle();

    if (!existing?.business_id) return 'none';

    const [{ data: users }, { data: employees }] = await Promise.all([
        adminClient.from('User').select('user_id').eq('business_id', existing.business_id).limit(1),
        adminClient.from('Employee').select('employee_id').eq('business_id', existing.business_id).limit(1),
    ]);

    if ((users?.length ?? 0) > 0 || (employees?.length ?? 0) > 0) return 'in_use';

    const { error } = await adminClient.from('Business').delete().eq('business_id', existing.business_id);
    if (error) return { failed: error.message };

    console.warn(
        `[register] Removed orphaned business ${existing.business_id} (ABN ${abn}, no owner, no staff) ` +
        `so the ABN can be registered again.`
    );
    return 'reclaimed';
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

        // Validate required fields. The rate limit is applied further down, once
        // the request has passed every check that costs nothing — see there.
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

        // Rate limit only what gets past the checks above. It used to run first,
        // so a typo — a short password, an ABN that fails its checksum — spent
        // one of the five attempts an hour. An owner who mistyped a few times
        // was locked out of creating their business for an hour, while nothing
        // the limit protects (the auth provider, the database) had been touched.
        // Everything from here on reaches Supabase, so it all counts.
        const limited = await enforceRateLimitAsync(request, 'register', REGISTER_RULE);
        if (limited) return limited;

        const { createAdminClient } = await import('@/lib/supabase/admin');
        const adminClient = createAdminClient();

        // Step 0: Clear the debris of an earlier attempt under this email or ABN.
        //
        // A registration that died between steps left an auth account with an
        // `owner` claim and no User row, and a Business with no owner. Retrying
        // then failed at step 1 ("duplicate key ... business_abn_key"), the
        // email could never be registered again, and inviting it as an employee
        // attached the new Employee row to the stale owner account — see
        // lib/supabase/reclaim-auth-user.ts. An account or ABN that is
        // genuinely in use is refused with a message that says so.
        const reclaim = await reclaimOrphanAuthUser(adminClient, email);
        if (reclaim.status === 'linked') {
            return errorResponse(
                'An account with this email address already exists. Sign in instead, or use a different email.',
                409
            );
        }
        if (reclaim.status === 'failed') {
            return errorResponse(describeReclaimFailure(reclaim), 500);
        }

        const businessReclaim = await reclaimOrphanBusiness(adminClient, abnClean);
        if (businessReclaim === 'in_use') {
            return errorResponse(
                'A business with this ABN is already registered. If it is yours, sign in instead.',
                409
            );
        }
        if (typeof businessReclaim === 'object') {
            return errorResponse(
                `An earlier, incomplete registration under this ABN could not be cleared (${businessReclaim.failed}). Please contact support.`,
                500
            );
        }

        // Everything created by THIS attempt, so a failure at any later point —
        // a returned error or a thrown one — can undo all of it. A thrown error
        // (a dropped connection, a timeout) used to skip every rollback below
        // and leave both the auth account and the Business behind.
        let businessId: string | null = null;
        let authUserId: string | null = null;

        const rollback = async (reason: string) => {
            if (authUserId) {
                const { error: authDeleteError } = await adminClient.auth.admin.deleteUser(authUserId);
                if (authDeleteError) {
                    console.error(
                        `[register] ORPHANED AUTH USER ${authUserId} — ${reason}, and the rollback ` +
                        `could not remove the account: ${authDeleteError.message}. It can sign in but has no profile.`
                    );
                }
                authUserId = null;
            }
            if (businessId) {
                await rollbackBusiness(adminClient, businessId, reason);
                businessId = null;
            }
        };

        let businessData: any;
        let userId: string;

        try {
            // Step 1: Create Business record FIRST
            const { data: createdBusiness, error: businessError } = await adminClient
                .from('Business')
                .insert({
                    business_name,
                    abn: abnClean,
                    state: stateClean,
                    // Left NULL, every business ran on the Sydney fallback —
                    // a Perth business 2–3 hours out on every shift and clock.
                    timezone: AU_STATE_TIMEZONES[stateClean],
                })
                .select()
                .single();

            if (businessError) {
                return errorResponse(`Failed to create business: ${businessError.message}`, 400);
            }

            businessData = createdBusiness;
            businessId = createdBusiness.business_id;

            // Step 2: Create auth user
            const { data: authData, error: authError } = await adminClient.auth.admin.createUser({
                email,
                password,
                email_confirm: true,
                // Both blobs: app_metadata is what RLS and getAuthUser believe,
                // user_metadata is kept for sessions predating migration 030.
                // business_id is known by now, so it is written here rather than
                // left for the first cache miss to discover.
                ...authClaimsUpdate({
                    role: 'owner',
                    business_id: createdBusiness.business_id,
                    first_name,
                    last_name,
                }, null)
            });

            if (authError) {
                await rollback('auth user creation failed');
                return errorResponse(authError.message, 400);
            }

            if (!authData.user) {
                await rollback('auth user creation returned no user');
                return errorResponse('Failed to create user account', 500);
            }

            userId = authData.user.id;
            authUserId = userId;

            // Step 3: Create User record (role = owner)
            const { error: userError } = await adminClient
                .from('User')
                .insert({
                    user_id: userId,
                    business_id: createdBusiness.business_id,
                    role: 'owner',
                    first_name,
                    last_name,
                })
                .select()
                .single();

            if (userError) {
                await rollback('User profile creation failed');
                return errorResponse(`Failed to create user profile: ${userError.message}. Registration cancelled.`, 400);
            }
        } catch (err) {
            await rollback('registration threw before it could finish');
            throw err;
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
