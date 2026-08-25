import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse, validateRequiredFields } from '@/lib/api-helpers';
import { logAudit } from '@/lib/audit';
import { insertEmployeeWithGeneratedId, describeEmployeeInsertError } from '@/lib/utils/employee-id';
import { getSiteUrl } from '@/lib/utils/url';
import { findAuthUserByEmail } from '@/lib/supabase/find-auth-user';
import {
    generateJoinCode,
    joinCodeExpiry,
    isMissingJoinCodeColumn,
    DEFAULT_JOIN_CODE_DAYS,
} from '@/lib/utils/join-code';

interface InviteResult {
    email: string;
    success: boolean;
    error?: string;
    employee_id?: string;
    invite_link?: string | null;
}

/**
 * POST /api/employees/invite
 *
 * Send an invitation to a new employee or manager.
 * Owner/Manager fills in minimal info; the invitee completes self-onboarding.
 * Access: Owner, Manager
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requirePermission('employees', 'write', 'owner', 'manager');
        if (!authUser) {
            return errorResponse('Unauthorized', 401);
        }

        const body = await request.json();

        // 1. Recurring join code.
        //
        // This previously returned a fresh Math.random() code on every call and
        // stored it nowhere ("Real implementation would save this to the DB"),
        // while /api/employees/join accepted ANY non-empty string. Handing out a
        // code implied a control that did not exist.
        //
        // Until per-business join codes are persisted (needs a migration), the
        // code is the deployment-wide EMPLOYEE_JOIN_CODE — so what is displayed
        // is the value that will actually be checked.
        if (body.action === 'generate_join_code') {
            // Only an owner may open the door to self-registration.
            if (authUser.role !== 'owner') {
                return errorResponse('Only owners can issue a join code.', 403);
            }

            const adminClient = createAdminClient();
            const joinCode = generateJoinCode();
            const expiresAt = joinCodeExpiry(DEFAULT_JOIN_CODE_DAYS);

            // Rotating REPLACES the previous code, which is what revocation
            // means here: the old one stops resolving to a business and the
            // join route refuses it.
            const { error: writeError } = await adminClient
                .from('Business')
                .update({ join_code: joinCode, join_code_expires_at: expiresAt })
                .eq('business_id', authUser.business_id);

            if (writeError) {
                if (isMissingJoinCodeColumn(writeError)) {
                    // ── Fallback: migration 017 not applied yet ──────────────
                    // Show the deployment-wide secret, because that is what the
                    // join route will actually check. Showing a fresh code here
                    // that nothing validates is how this endpoint used to work,
                    // and it implied a control that did not exist.
                    const configured = process.env.EMPLOYEE_JOIN_CODE;

                    if (!configured) {
                        return errorResponse(
                            'Self-registration is not enabled. Apply migration 017 to issue per-business join codes, ' +
                            'or set EMPLOYEE_JOIN_CODE, or invite staff by email below.',
                            503
                        );
                    }

                    return successResponse(
                        { join_code: configured.trim().toUpperCase(), expires_at: null },
                        'Share this code with new staff. It does not expire — rotate EMPLOYEE_JOIN_CODE to revoke it.'
                    );
                }

                console.error('[invite] Failed to store join code:', writeError.message);
                return errorResponse('Could not issue a join code. Please try again.', 400);
            }

            await logAudit({
                businessId: authUser.business_id,
                tableName: 'Business',
                recordId: authUser.business_id,
                action: 'UPDATE',
                changedBy: authUser.user_id,
                // Deliberately NOT recording the code itself — the audit log is
                // read by more people than should hold a live credential.
                afterValue: { join_code: '[redacted]', join_code_expires_at: expiresAt },
                reason: 'Join code issued or rotated',
            });

            return successResponse(
                { join_code: joinCode, expires_at: expiresAt },
                `Share this code with new staff. It expires in ${DEFAULT_JOIN_CODE_DAYS} days, and issuing a new one revokes it.`
            );
        }

        // 2. Handle Bulk vs Single Invite
        const employeesToInvite = Array.isArray(body.employees) ? body.employees : [body];

        const results: InviteResult[] = [];
        const adminClient = createAdminClient();
        const supabase = await createClient();

        // 3. Fetch Business Name for Prefix
        const { data: business } = await supabase
            .from('Business')
            .select('business_name')
            .eq('business_id', authUser.business_id)
            .single();

        for (const emp of employeesToInvite) {
            const validationError = validateRequiredFields(emp, ['email', 'first_name', 'last_name']);
            if (validationError) {
                results.push({ email: emp.email, success: false, error: validationError });
                continue;
            }

            const {
                email,
                first_name,
                last_name,
                role_title,
                phone,
                employment_type,
                invite_as = 'employee',
                custom_role_id: inviteCustomRoleId,
                employee_id: targetEmployeeId, // Added support for existing employee
            } = emp;

            // Only owners can invite into a privileged role. 'custom' is included:
            // an owner-defined role can carry write access to payroll, so letting
            // a manager hand one out would be an escalation path.
            if (['manager', 'supervisor', 'custom'].includes(invite_as) && authUser.role !== 'owner') {
                results.push({ email, success: false, error: 'Only owners can invite managers, supervisors or custom roles' });
                continue;
            }

            // A custom invite must name a live role in the inviter's business.
            let resolvedInviteRoleId: string | null = null;
            if (invite_as === 'custom') {
                if (!inviteCustomRoleId) {
                    results.push({ email, success: false, error: 'custom_role_id is required when inviting into a custom role' });
                    continue;
                }
                const { data: roleRow } = await adminClient
                    .from('CustomRole')
                    .select('role_id, business_id, is_active')
                    .eq('role_id', inviteCustomRoleId)
                    .maybeSingle();

                if (!roleRow || roleRow.business_id !== authUser.business_id || !roleRow.is_active) {
                    results.push({ email, success: false, error: 'That role does not exist in your business' });
                    continue;
                }
                resolvedInviteRoleId = roleRow.role_id;
            }

            // Check if employee already exists (by email or ID)
            let existingEmployee: any = null;
            if (targetEmployeeId) {
                const { data } = await supabase
                    .from('Employee')
                    .select('*')
                    .eq('employee_id', targetEmployeeId)
                    .eq('business_id', authUser.business_id)
                    .maybeSingle();
                existingEmployee = data;

                if (!existingEmployee) {
                    results.push({ email, success: false, error: 'Target employee not found' });
                    continue;
                }
                if (existingEmployee.user_id) {
                    results.push({ email, success: false, error: 'Employee already has an account' });
                    continue;
                }
            } else {
                const { data } = await supabase
                    .from('Employee')
                    .select('employee_id')
                    .eq('email', email)
                    .eq('business_id', authUser.business_id)
                    .maybeSingle();
                if (data) {
                    results.push({ email, success: false, error: 'Employee with this email already exists' });
                    continue;
                }
            }

            // Invite via Supabase Auth
            let authUserId = '';
            let isExistingUser = false;
            let actionLink: string | null = null;
            const redirectUrl = `${getSiteUrl(request)}/onboarding`;

            const { data: inviteData, error: inviteError } = await adminClient.auth.admin.inviteUserByEmail(email, {
                data: { first_name, last_name, business_id: authUser.business_id, invite_as, invited_by: authUser.user_id },
                redirectTo: redirectUrl,
            });

            if (inviteError) {
                console.error(`[invite] inviteUserByEmail failed for ${email}:`, inviteError.status, inviteError.message);
                // Supabase 422 = user already has an auth account (wording can vary)
                const isAlreadyRegistered = inviteError.status === 422 ||
                    inviteError.message.toLowerCase().includes('already') ||
                    inviteError.message.toLowerCase().includes('registered');

                if (isAlreadyRegistered) {
                    isExistingUser = true;

                    let found;
                    try {
                        found = await findAuthUserByEmail(adminClient, email);
                    } catch (lookupErr: any) {
                        results.push({ email, success: false, error: `Could not look up existing user: ${lookupErr.message}` });
                        continue;
                    }

                    if (!found) {
                        results.push({ email, success: false, error: 'User not found in auth system after 422 error' });
                        continue;
                    }

                    authUserId = found.id;

                    // Existing accounts cannot be re-invited, so send a sign-in
                    // link instead. This deliberately uses the admin client:
                    // the cookie-bound server client ran the OTP against the
                    // acting owner's own session.
                    //
                    // Note this delivers Supabase's "Magic Link" template, not
                    // the "Invite" one, so the wording will not mention the
                    // invitation.
                    const { error: otpError } = await adminClient.auth.signInWithOtp({
                        email,
                        options: { emailRedirectTo: redirectUrl, shouldCreateUser: false }
                    });

                    if (otpError) {
                        console.error(`[invite] signInWithOtp failed for ${email}:`, otpError.message);
                        // Fall back to a shareable link so the owner still has a way in.
                        const { data: linkData, error: linkError } = await adminClient.auth.admin.generateLink({
                            type: 'magiclink',
                            email,
                            options: { redirectTo: redirectUrl }
                        });

                        actionLink = linkData?.properties?.action_link ?? null;
                        if (!actionLink) {
                            results.push({
                                email,
                                success: false,
                                error: `Could not notify existing user: ${otpError.message}${linkError ? ` (${linkError.message})` : ''}`
                            });
                            continue;
                        }
                    }
                } else {
                    results.push({ email, success: false, error: `Auth invite failed: ${inviteError.message}` });
                    continue;
                }
            } else {
                authUserId = inviteData.user.id;
            }

            // Guard: ensure we have a valid auth user ID before inserting DB record
            if (!authUserId) {
                results.push({ email, success: false, error: 'Could not resolve auth user ID' });
                continue;
            }

            // Note: We never call generateLink after inviteUserByEmail or signInWithOtp
            // succeeded, because generating a second link invalidates the first. The only
            // generateLink call above runs when the OTP email failed to send, so there is
            // no live link to invalidate — and it gives the owner a link to share manually.

            if (existingEmployee) {
                // Update existing record
                const { error: updateError } = await supabase
                    .from('Employee')
                    .update({
                        email: email,
                        user_id: authUserId,
                        status: 'invited',
                        first_name: first_name || existingEmployee.first_name,
                        last_name: last_name || existingEmployee.last_name,
                    })
                    .eq('employee_id', existingEmployee.employee_id);

                if (updateError) {
                    await adminClient.auth.admin.deleteUser(authUserId);
                    results.push({ email: email, success: false, error: `Update failed: ${updateError.message}` });
                    continue;
                }
            } else {
                // Allocate the id and insert under it, retrying on collision.
                //
                // This read max(serial) once and added an offset for the rows this
                // bulk request had already inserted — which only holds while this
                // request is the sole writer. A second owner inviting at the same
                // time reads the same maximum, and one of the two inserts dies on
                // employee_pkey. The helper re-reads and retries instead, which
                // also makes the bulk offset unnecessary: each insert is committed
                // before the next one reads.
                const { error: empError } = await insertEmployeeWithGeneratedId(
                    supabase,
                    authUser.business_id,
                    business?.business_name,
                    {
                        first_name, last_name, email, role_title, phone: phone || null,
                        employment_type: employment_type || null,
                        user_id: authUserId, status: 'invited', start_date: new Date().toISOString().split('T')[0],
                        dob: null, emergency_contact_name: null, emergency_contact_phone: null,
                        role: ['manager', 'supervisor', 'custom'].includes(invite_as) ? invite_as : 'employee',
                    }
                );

                if (empError) {
                    console.error(`[invite] Employee DB insert failed for ${email}:`, empError.code, empError.message);
                    await adminClient.auth.admin.deleteUser(authUserId);
                    results.push({ email, success: false, error: `${describeEmployeeInsertError(empError)} Invitation cancelled.` });
                    continue;
                }
            }

            // Skipping Rate History for now (Payroll Module)

            // Use stored role for existing employees, or the provided invite_as for new ones
            const finalRole = existingEmployee?.role ||
                (['manager', 'supervisor', 'custom'].includes(invite_as) ? invite_as : 'employee');

            // Managers, supervisors and custom roles all get a User record — the
            // role lives in the User table, and 'custom' additionally carries the
            // id of the owner-defined role it resolves against.
            if (finalRole === 'manager' || finalRole === 'supervisor' || finalRole === 'custom') {
                const userInsert: Record<string, any> = {
                    user_id: authUserId, business_id: authUser.business_id,
                    role: finalRole, first_name, last_name,
                };
                if (finalRole === 'custom') {
                    // For an EXISTING employee already on 'custom', reuse their
                    // stored role rather than the invite payload — inviting
                    // someone to set a password should not silently re-scope them.
                    userInsert.custom_role_id = existingEmployee?.role === 'custom'
                        ? existingEmployee.custom_role_id
                        : resolvedInviteRoleId;
                }
                await supabase.from('User').insert(userInsert);
            }

            results.push({ 
                email, 
                success: true, 
                employee_id: existingEmployee?.employee_id || "new", 
                invite_link: actionLink 
            });
        }

        const successCount = results.filter(r => r.success).length;
        return successResponse(
            { results, success_count: successCount },
            `Processed ${results.length} invitations. ${successCount} successful.`
        );

    } catch (error: any) {
        // Logged, not returned: the raw message is whatever Postgres or Supabase
        // produced, and naming constraints and columns in an API response tells
        // the caller about the schema without telling them anything useful.
        console.error('Invite employee error:', error);
        return errorResponse('Internal server error', 500);
    }
}