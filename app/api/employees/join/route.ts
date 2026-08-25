import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { insertEmployeeWithGeneratedId, describeEmployeeInsertError } from '@/lib/utils/employee-id';
import { enforceRateLimit, JOIN_RULE } from '@/lib/rate-limit';
import { normaliseTaxIds } from '@/lib/utils/tax-id';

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
        const limited = enforceRateLimit(request, 'join', JOIN_RULE);
        if (limited) return limited;

        if (!email || !password || !first_name || !last_name || !join_code) {
            return errorResponse('Missing required fields', 400);
        }

        // Every other account-creating route checks this before calling Supabase;
        // this one let the provider reject it and returned the raw message.
        if (typeof password !== 'string' || password.length < 6) {
            return errorResponse('Password must be at least 6 characters', 400);
        }

        const taxIds = normaliseTaxIds({ tfn, abn });
        if (!taxIds.ok) return errorResponse(taxIds.reason, 400);

        // 1. Validate the join code — FAIL CLOSED when none is configured.
        const expectedCode = process.env.EMPLOYEE_JOIN_CODE;
        if (!expectedCode) {
            console.error(
                '[employees/join] EMPLOYEE_JOIN_CODE is not configured — refusing self-registration. ' +
                'Set it to enable this endpoint, or have a manager invite staff instead.'
            );
            return errorResponse('Self-registration is not enabled. Please ask your manager for an invite.', 503);
        }

        if (typeof join_code !== 'string' || !secretsMatch(join_code.trim().toUpperCase(), expectedCode.trim().toUpperCase())) {
            console.warn(`[employees/join] Rejected join attempt for ${email} — invalid code.`);
            return errorResponse('Invalid join code.', 403);
        }

        const adminClient = createAdminClient();

        // 2. Resolve the business to join.
        //    A single shared secret cannot identify WHICH tenant the caller meant,
        //    so this refuses to guess once more than one business exists. Without
        //    that guard, every self-registration landed in whichever business
        //    happened to sort first — silently joining the wrong tenant.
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
                '[employees/join] Multiple businesses exist but the join code is deployment-wide — refusing to guess. ' +
                'Implement per-business join codes before enabling self-registration in a multi-tenant deployment.'
            );
            return errorResponse('Self-registration is unavailable. Please ask your manager for an invite.', 503);
        }

        const business = businesses[0];

        // 2. Create Auth User
        const { data: signUpData, error: signUpError } = await adminClient.auth.admin.createUser({
            email,
            password,
            email_confirm: true,
            user_metadata: {
                first_name,
                last_name,
                business_id: business.business_id,
                invite_as: 'employee',
                role: 'employee'
            }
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
