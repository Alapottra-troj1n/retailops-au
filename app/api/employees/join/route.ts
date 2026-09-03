import { NextRequest } from 'next/server';
import { authClaimsUpdate } from '@/lib/auth-claims';
import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { insertEmployeeWithGeneratedId, describeEmployeeInsertError } from '@/lib/utils/employee-id';
import { enforceRateLimitAsync, JOIN_RULE } from '@/lib/rate-limit';
import { normaliseTaxIds } from '@/lib/utils/tax-id';
import { validatePassword } from '@/lib/utils/password';
import { normaliseJoinCode, isJoinCodeExpired, isMissingJoinCodeColumn } from '@/lib/utils/join-code';
import { reclaimOrphanAuthUser, describeReclaimFailure } from '@/lib/supabase/reclaim-auth-user';

/** Constant-time comparison so the join code cannot be recovered by timing. */
function secretsMatch(a: string, b: string): boolean {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
}

/**
 * POST /api/employees/join
 *
 * Public self-registration into a business using a shared join code.
 * Creates an auth user and an ACTIVE employee record.
 *
 * ⚠️ SECURITY HISTORY — this endpoint previously validated nothing.
 *   The `join_code` was required to be non-empty and then never used: the
 *   query below carried a "Validate Join Code" comment but simply selected
 *   `Business … limit(1)`. Combined with no auth guard (middleware only covers
 *   the /owner /manager /supervisor /employee PAGE routes, not /api), any
 *   anonymous caller could POST any random string and receive an active
 *   employee account — a working login with access to rosters, attendance,
 *   colleagues' shift data, ordering and compliance records.
 *
 *   Codes issued by /api/employees/invite were never persisted either
 *   ("Real implementation would save this to the DB", invite/route.ts:40),
 *   so there was nothing to validate against.
 *
 * CURRENT CONTROL — a deployment-wide shared secret in EMPLOYEE_JOIN_CODE.
 *   Fails closed when unset. This is a STOPGAP: the proper fix is a per-business
 *   join_code column with an expiry, which needs a migration (deferred).
 */
export async function POST(request: NextRequest) {
    try {
        const body = await request.json();
        const {
            email, password, first_name, last_name, join_code,
            phone, dob, bank_account_name, bank_bsb, bank_account_number, abn, tfn,
            emergency_contact_name, emergency_contact_phone
        } = body;

        // The join code is a single shared secret with no expiry, so guessing it
        // is the obvious attack on this endpoint.
        const limited = await enforceRateLimitAsync(request, 'join', JOIN_RULE);
        if (limited) return limited;

        if (!email || !password || !first_name || !last_name || !join_code) {
            return errorResponse('Missing required fields', 400);
        }

        // Every other account-creating route checks this before calling Supabase;
        // this one let the provider reject it and returned the raw message.
        const passwordCheck = validatePassword(password);
        if (!passwordCheck.valid) {
            return errorResponse(passwordCheck.reason, 400);
        }

        const taxIds = normaliseTaxIds({ tfn, abn });
        if (!taxIds.ok) return errorResponse(taxIds.reason, 400);

        const code = normaliseJoinCode(join_code);
        if (!code) {
            return errorResponse('Invalid join code.', 403);
        }

        const adminClient = createAdminClient();

        // 1. Resolve the business FROM the code (migration 017).
        //
        //    The code identifies the tenant, which is what the deployment-wide
        //    EMPLOYEE_JOIN_CODE could never do — that is why this route used to
        //    refuse to run at all once a second business existed. Compared with
        //    eq() against the stored uppercase value rather than ilike(), so a
        //    caller cannot send '%' and match every business.
        let business: { business_id: string; business_name: string } | null = null;

        const { data: matched, error: matchError } = await adminClient
            .from('Business')
            .select('business_id, business_name, join_code_expires_at')
            .eq('join_code', code)
            .maybeSingle();

        if (matchError && !isMissingJoinCodeColumn(matchError)) {
            console.error('[employees/join] Business lookup failed:', matchError.message);
            return errorResponse('Could not complete registration.', 500);
        }

        if (!matchError) {
            if (!matched) {
                console.warn(`[employees/join] Rejected join attempt for ${email} — no business has that code.`);
                return errorResponse('Invalid join code.', 403);
            }

            if (isJoinCodeExpired(matched.join_code_expires_at)) {
                console.warn(
                    `[employees/join] Rejected join attempt for ${email} — code for ` +
                    `${matched.business_id} expired at ${matched.join_code_expires_at}.`
                );
                return errorResponse('That join code has expired. Please ask your manager for a new one.', 403);
            }

            business = { business_id: matched.business_id, business_name: matched.business_name };
        } else {
            // ── Fallback: migration 017 not applied yet ──────────────────────
            // The old deployment-wide secret, with the same guards it had
            // before: fail closed when unset, and refuse to guess the tenant.
            const expectedCode = process.env.EMPLOYEE_JOIN_CODE;
            if (!expectedCode) {
                console.error(
                    '[employees/join] No per-business join codes (migration 017 not applied) and ' +
                    'EMPLOYEE_JOIN_CODE is unset — refusing self-registration.'
                );
                return errorResponse('Self-registration is not enabled. Please ask your manager for an invite.', 503);
            }

            if (!secretsMatch(code, expectedCode.trim().toUpperCase())) {
                console.warn(`[employees/join] Rejected join attempt for ${email} — invalid code.`);
                return errorResponse('Invalid join code.', 403);
            }

            const { data: businesses, error: bizError } = await adminClient
                .from('Business')
                .select('business_id, business_name')
                .limit(2);

            if (bizError) {
                console.error('[employees/join] Business lookup failed:', bizError.message);
                return errorResponse('Could not complete registration.', 500);
            }

            if (!businesses || businesses.length === 0) {
                return errorResponse('No business found to join', 404);
            }

            if (businesses.length > 1) {
                console.error(
                    '[employees/join] Multiple businesses exist but the join code is deployment-wide — ' +
                    'refusing to guess. Apply migration 017 and issue per-business codes.'
                );
                return errorResponse('Self-registration is unavailable. Please ask your manager for an invite.', 503);
            }

            business = businesses[0];
        }

        // 2. Create Auth User
        //
        // First clear an auth account left behind by a registration or
        // invitation that failed half-way — createUser() refuses the email
        // while it exists, and nobody can sign in with it either.
        const reclaim = await reclaimOrphanAuthUser(adminClient, email);
        if (reclaim.status === 'linked') {
            return errorResponse('An account with this email address already exists. Please sign in instead.', 409);
        }
        if (reclaim.status === 'failed') {
            return errorResponse(describeReclaimFailure(reclaim), 500);
        }

        const { data: signUpData, error: signUpError } = await adminClient.auth.admin.createUser({
            email,
            password,
            email_confirm: true,
            ...authClaimsUpdate({
                first_name,
                last_name,
                business_id: business.business_id,
                invite_as: 'employee',
                role: 'employee'
            }, null)
        });

        if (signUpError) {
            return errorResponse(`Sign up failed: ${signUpError.message}`, 400);
        }

        const authUserId = signUpData.user.id;

        // 3 & 4. Allocate an Employee ID and create the record (active immediately).
        //
        // Allocation and insert are one step so an id taken between the read and
        // the write is retried rather than surfacing as a duplicate-key error.
        // This is a PUBLIC endpoint: two people signing up together is the normal
        // case, not the rare one.
        const { data: createdEmployee, error: empError, employeeId: employee_id } =
            await insertEmployeeWithGeneratedId(adminClient, business.business_id, business.business_name, {
                first_name,
                last_name,
                email,
                phone: phone || null,
                dob: dob || null,
                // NULL, not '': migration 012 counts unfilled payroll fields with
                // `IS NULL`, and an empty string reads there as "already collected".
                bank_account_name: bank_account_name || null,
                bank_bsb: bank_bsb || null,
                bank_account_number: bank_account_number || null,
                abn: taxIds.values.abn ?? null,
                tfn: taxIds.values.tfn ?? null,
                emergency_contact_name: emergency_contact_name || null,
                emergency_contact_phone: emergency_contact_phone || null,
                role_title: 'New Member',
                user_id: authUserId,
                status: 'active',
                start_date: new Date().toISOString().split('T')[0],
                employment_type: 'casual',
                pay_cycle: 'weekly'
            });

        if (empError || !createdEmployee) {
            await adminClient.auth.admin.deleteUser(authUserId);
            // Public endpoint: log the detail, return something that does not
            // describe the schema to an anonymous caller.
            console.error('[employees/join] Employee insert failed:', empError?.code, empError?.message);
            return errorResponse(describeEmployeeInsertError(empError), 400);
        }

        // 5. Initialize Leave Balances
        const { data: leaveTypes } = await adminClient
            .from('LeaveType')
            .select('leave_type_id')
            .eq('business_id', business.business_id);

        if (leaveTypes && leaveTypes.length > 0) {
            const currentYear = new Date().getFullYear();
            const balanceData = leaveTypes.map((lt: any) => ({
                employee_id: employee_id,
                leave_type_id: lt.leave_type_id,
                business_id: business.business_id,
                accrued_hours: 0,
                taken_hours: 0,
                pending_hours: 0,
                year: currentYear,
                updated_at: new Date().toISOString()
            }));

            await adminClient.from('LeaveBalance').insert(balanceData);
        }

        return successResponse({
            business_name: business.business_name,
            email
        }, 'Joined business successfully! You can now log in.');

    } catch (error: any) {
        // Anonymous callers get a generic message; the detail goes to the log.
        console.error('Join business error:', error);
        return errorResponse('Internal server error', 500);
    }
}
