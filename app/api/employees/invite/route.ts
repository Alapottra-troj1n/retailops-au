import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse, validateRequiredFields } from '@/lib/api-helpers';
import { logAudit } from '@/lib/audit';
import { insertEmployeeWithGeneratedId, describeEmployeeInsertError } from '@/lib/utils/employee-id';
import { getSiteUrl } from '@/lib/utils/url';
import {
    parseRoleAssignment,
    finalRoleSet,
    validateRolesExist,
    applyRoleAssignment,
} from '@/lib/permissions/assign-roles';
import { reclaimOrphanAuthUser, describeReclaimFailure, type ReclaimResult } from '@/lib/supabase/reclaim-auth-user';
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

            // The custom roles to hold: required (at least one) for a 'custom'
            // invite, optional add-ons on top of Staff, Supervisor or Manager.
            // Each must be a live role in the inviter's business.
            const requestedRoles = parseRoleAssignment({
                custom_role_ids: emp.custom_role_ids,
                custom_role_id: inviteCustomRoleId,
                primary_custom_role_id: emp.primary_custom_role_id,
            });
            if (requestedRoles && 'error' in requestedRoles) {
                results.push({ email, success: false, error: requestedRoles.error });
                continue;
            }
            const inviteBase = ['manager', 'supervisor', 'custom'].includes(invite_as) ? invite_as : 'employee';
            const inviteRoles = finalRoleSet({
                currentBase: inviteBase,
                nextBase: inviteBase,
                currentRoleIds: [],
                requested: requestedRoles,
            });
            if ('error' in inviteRoles) {
                results.push({ email, success: false, error: inviteRoles.error });
                continue;
            }
            if (inviteRoles.roleIds.length > 0) {
                if (authUser.role !== 'owner') {
                    results.push({ email, success: false, error: 'Only owners can assign custom roles' });
                    continue;
                }
                const invalid = await validateRolesExist(adminClient, authUser.business_id, inviteRoles.roleIds);
                if (invalid) {
                    results.push({ email, success: false, error: invalid });
                    continue;
                }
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

            // Invite via Supabase Auth.
            //
            // An email address holds ONE account here. This used to react to the
            // provider's "already registered" error by looking the account up
            // and sending it a magic link — a "direct login" rather than an
            // invitation — and then attaching the new Employee row to it. Where
            // that account was the debris of a business registration that
            // failed half-way, it still carried `role: 'owner'` in
            // app_metadata: the invitee signed in with an owner claim and the
            // inviting business's id, and was served the owner dashboard. And
            // when the insert below then failed, the cleanup deleted that
            // pre-existing account.
            //
            // Now an orphaned account (no User row, no Employee row) is removed
            // first so the invite is a real invite with the set-password flow,
            // and an account that is genuinely in use is refused up front.
            let reclaim: ReclaimResult;
            try {
                reclaim = await reclaimOrphanAuthUser(adminClient, email);
            } catch (lookupErr: any) {
                results.push({ email, success: false, error: `Could not check for an existing account: ${lookupErr.message}` });
                continue;
            }

            if (reclaim.status === 'linked') {
                results.push({
                    email,
                    success: false,
                    error: reclaim.businessId === authUser.business_id
                        ? 'This email already has an account in your business.'
                        : 'This email is already registered to an account at another business.',
                });
                continue;
            }

            if (reclaim.status === 'failed') {
                results.push({ email, success: false, error: describeReclaimFailure(reclaim) });
                continue;
            }

            const redirectUrl = `${getSiteUrl(request)}/onboarding`;

            const { data: inviteData, error: inviteError } = await adminClient.auth.admin.inviteUserByEmail(email, {
                data: { first_name, last_name, business_id: authUser.business_id, invite_as, invited_by: authUser.user_id },
                redirectTo: redirectUrl,
            });

            if (inviteError) {
                console.error(`[invite] inviteUserByEmail failed for ${email}:`, inviteError.status, inviteError.message);
                // Supabase 422 = an account appeared between the check above and
                // this call (wording can vary). Refuse, as the check would have.
                const isAlreadyRegistered = inviteError.status === 422 ||
                    inviteError.message.toLowerCase().includes('already') ||
                    inviteError.message.toLowerCase().includes('registered');

                results.push({
                    email,
                    success: false,
                    error: isAlreadyRegistered
                        ? 'An account with this email address already exists.'
                        : `Auth invite failed: ${inviteError.message}`,
                });
                continue;
            }

            // Created by THIS request, so the cleanup paths below may delete it.
            const authUserId = inviteData.user?.id;
            if (!authUserId) {
                results.push({ email, success: false, error: 'Could not resolve auth user ID' });
                continue;
            }

            // Note: generateLink is never called after inviteUserByEmail succeeded,
            // because generating a second link invalidates the first.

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

            // For an EXISTING employee already on 'custom', reuse their stored
            // role rather than the invite payload — inviting someone to set a
            // password should not silently re-scope them.
            const rolesToHold: { roleIds: string[]; primaryId: string | null } =
                existingEmployee?.role === 'custom' && existingEmployee.custom_role_id
                    ? { roleIds: [existingEmployee.custom_role_id], primaryId: existingEmployee.custom_role_id }
                    : inviteRoles;

            // Managers, supervisors, custom roles — and Staff holding add-on
            // roles — all get a User record: the role lives in the User table,
            // and UserCustomRole hangs off it.
            if (finalRole !== 'employee' || rolesToHold.roleIds.length > 0) {
                const userInsert: Record<string, any> = {
                    user_id: authUserId, business_id: authUser.business_id,
                    role: finalRole, first_name, last_name,
                };
                await supabase.from('User').insert(userInsert);

                if (rolesToHold.roleIds.length > 0) {
                    const assigned = await applyRoleAssignment(adminClient, {
                        userId: authUserId,
                        businessId: authUser.business_id,
                        roleIds: rolesToHold.roleIds,
                        primaryId: rolesToHold.primaryId,
                        assignedBy: authUser.user_id,
                    });
                    if (assigned.error) {
                        // The invitation is already out; report it rather than
                        // pretending it all went through.
                        results.push({ email, success: false, error: `Invited, but ${assigned.error.charAt(0).toLowerCase()}${assigned.error.slice(1)}` });
                        continue;
                    }
                }
            }

            results.push({
                email,
                success: true,
                employee_id: existingEmployee?.employee_id || "new",
                // Kept for the callers that read it: the invitation is always
                // emailed now, so there is never a link to hand back.
                invite_link: null,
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