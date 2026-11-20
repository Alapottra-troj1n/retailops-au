import { NextRequest } from 'next/server';
import { authClaimsUpdate } from '@/lib/auth-claims';
import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import { requireRole, syncUserMetadata, getBusinessTimezone } from '@/lib/auth';
import { requirePermission, hasAccess } from '@/lib/permissions';
import { fetchHeldCustomRoles } from '@/lib/permissions/resolve-roles';
import {
    parseRoleAssignment,
    finalRoleSet,
    sameRoleSet,
    validateRolesExist,
    applyRoleAssignment,
    ensureUserRow,
} from '@/lib/permissions/assign-roles';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { logAudit } from '@/lib/audit';
import { resyncShiftTasksSafely } from '@/lib/checklist-engine';
import { businessNow } from '@/lib/business-time';
import { releaseFutureShifts, notifyShiftsReleased } from '@/lib/roster-release';
import { EMPLOYEE_SELECT, EMPLOYEE_SELECT_REDACTED, EMPLOYEE_UPDATABLE_FIELDS, EMPLOYEE_BANK_FIELDS } from '@/lib/employee-columns';
import { validateTaxIds } from '@/lib/utils/tax-id';
import { validatePassword } from '@/lib/utils/password';
import { reclaimOrphanAuthUser, describeReclaimFailure, ACCOUNT_IN_USE } from '@/lib/supabase/reclaim-auth-user';

interface RouteParams {
    params: Promise<{ id: string }>;
}

/**
 * Columns on `User` that may or may not exist on a given deployment:
 * `custom_role_id` arrives with migration 027, `can_edit_past_shifts` with
 * migration 048, and `can_order_liquor` is absent from the current schema
 * entirely.
 */
const OPTIONAL_USER_COLUMNS = ['custom_role_id', 'can_order_liquor', 'can_edit_past_shifts'];

/**
 * Read a User row, degrading one optional column at a time.
 *
 * WHY THIS IS NOT JUST A SELECT WITH A FALLBACK
 *   Both call sites used to ask for `role, can_order_liquor, custom_role_id`
 *   and, on any PostgREST complaint about EITHER optional column, retry with
 *   `role` alone. Since `can_order_liquor` does not exist, that fallback fired
 *   every single time and took `custom_role_id` with it. The visible symptom
 *   was every holder of an owner-defined role reading "Custom role (not set)"
 *   on their Employment tab — while the employees LIST, whose query never asks
 *   for can_order_liquor, showed the same person's role correctly.
 *
 * Drops only the column PostgREST actually named, and retries.
 */
async function readUserRoleRow(supabase: any, userId: string): Promise<any | null> {
    let columns = ['role', ...OPTIONAL_USER_COLUMNS];

    // At most one pass per optional column, plus the final bare `role` read.
    for (let attempt = 0; attempt <= OPTIONAL_USER_COLUMNS.length; attempt++) {
        const res: any = await supabase
            .from('User')
            .select(columns.join(', '))
            .eq('user_id', userId)
            .maybeSingle();

        if (!res.error) return res.data;

        const message = res.error.message || '';
        const missing = OPTIONAL_USER_COLUMNS.find(
            (col) => columns.includes(col) && message.includes(col)
        );
        if (!missing) {
            // A real failure, not an absent column. Callers treat null as
            // "no elevated role", which is the safe direction to be wrong in.
            console.error('Read User role failed:', message);
            return null;
        }
        columns = columns.filter((col) => col !== missing);
    }
    return null;
}

/**
 * On deactivation (ROSTER_AUDIT 5.2): unassign the person's shifts that have
 * not started, cancel their in-flight swap requests, re-sync the tasks of the
 * released shifts, and tell the owner/managers which shifts are now open.
 * Worked and in-progress shifts keep their employee — they are payroll input.
 *
 * Never fails the deactivation itself: the person is already inactive, and
 * access revocation must still run. A failure is reported in the message.
 */
async function offboardShifts(
    authUser: { business_id: string; user_id: string },
    employeeId: string,
    employee: { first_name?: string | null; last_name?: string | null },
    nowLocal: string
): Promise<{ releasedIds: string[]; note: string }> {
    try {
        const adminClient = createAdminClient();
        const result = await releaseFutureShifts(adminClient, authUser.business_id, employeeId, nowLocal);
        if (result.error) {
            console.error(`[employees/${employeeId}] Could not release upcoming shifts on deactivation: ${result.error}`);
            return { releasedIds: [], note: ' Their upcoming shifts could not be released — please unassign them on the roster.' };
        }
        await notifyShiftsReleased(adminClient, {
            businessId: authUser.business_id,
            shifts: result.released,
            employeeName: [employee.first_name, employee.last_name].filter(Boolean).join(' ') || 'A deactivated employee',
            why: 'employee deactivated',
            actorUserId: authUser.user_id,
        });
        const n = result.released.length;
        return {
            releasedIds: result.released.map(s => s.shift_id),
            note: n > 0 ? ` ${n} upcoming shift${n === 1 ? ' was' : 's were'} unassigned and need${n === 1 ? 's' : ''} covering.` : '',
        };
    } catch (err) {
        console.error(`[employees/${employeeId}] Offboarding shifts failed:`, err);
        return { releasedIds: [], note: ' Their upcoming shifts could not be released — please unassign them on the roster.' };
    }
}

/**
 * GET /api/employees/[id]
 * 
 * Get a specific employee by employee_id
 * Access: Owner, Manager
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
    try {
        const authUser = await requirePermission('employees', 'read', 'owner', 'manager');
        if (!authUser) {
            return errorResponse('Unauthorized. Owner or Manager access required.', 401);
        }

        const { id } = await params;
        const supabase = await createClient();

        /*
          A custom role granted Roster (or Attendance, or Timesheets) reaches
          this route through an IMPLIED read on `employees` — it needs the staff
          record to render a name against a shift. It must not get tax, bank and
          super identifiers with it, so a caller without a DIRECT grant is
          served the redacted column set. Built-in roles are unaffected.
        */
        const holdsEmployeesDirectly =
            authUser.role !== 'custom' || hasAccess(authUser.permissions, 'employees', 'read');

        /* Same reason as the list route: strict RLS, and a custom role served
           here with columns chosen by holdsEmployeesDirectly. The employee_id
           + business_id filters below are the tenant guard. */
        const employeeDb = authUser.role === 'custom' ? createAdminClient() : supabase;

        // Get employee
        const { data: employee, error } = await employeeDb
            .from('Employee')
            .select(holdsEmployeesDirectly ? EMPLOYEE_SELECT : EMPLOYEE_SELECT_REDACTED)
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
            .maybeSingle(); // no rate yet is normal, not an error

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

        // The system role lives on User, not Employee. See readUserRoleRow:
        // asking for it naively is what used to lose `custom_role_id`.
        const userData: any = employee.user_id
            ? await readUserRoleRow(supabase, employee.user_id)
            : null;

        // Every custom role this person holds, primary first — for a 'custom'
        // person their whole access, for a manager/supervisor/staff member the
        // add-ons on top of it. Named so the detail page shows "Head Chef" and
        // not the literal "custom". Admin client: the CustomRole and
        // UserCustomRole policies scope to the caller's own rows.
        const heldRoles = employee.user_id && userData
            ? await fetchHeldCustomRoles(
                createAdminClient(),
                employee.user_id,
                authUser.business_id,
                userData.custom_role_id
            )
            : [];

        return successResponse({
            ...employee,
            role: (userData as any)?.role || 'employee',
            can_order_liquor: (userData as any)?.can_order_liquor ?? false,
            can_edit_past_shifts: (userData as { can_edit_past_shifts?: boolean } | null)?.can_edit_past_shifts ?? false,
            custom_role_id: heldRoles[0]?.role_id ?? null,
            role_name: heldRoles[0]?.name ?? null,
            custom_roles: heldRoles.map((r) => ({ role_id: r.role_id, name: r.name, is_primary: r.is_primary })),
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
        const authUser = await requirePermission('employees', 'write', 'owner', "manager", "employee");
        if (!authUser) {
            return errorResponse('Unauthorized. Owner access required.', 401);
        }

        const { id } = await params;
        const body = await request.json();
        const supabase = await createClient();
        const adminClient = createAdminClient();

        // Validate only values that are actually CHANGING. A caller that echoes
        // the whole record back would otherwise be blocked by pre-existing bad
        // data in a field it is not trying to edit. See the same guard in
        // app/api/profile/route.ts for the case that caught this.
        if (body.tfn !== undefined || body.abn !== undefined) {
            const { data: currentTaxIds } = await adminClient
                .from('Employee')
                .select('tfn, abn')
                .eq('employee_id', id)
                .maybeSingle();

            const changedTaxIds: { tfn?: unknown; abn?: unknown } = {};
            if (body.tfn !== undefined && String(body.tfn ?? '') !== String(currentTaxIds?.tfn ?? '')) {
                changedTaxIds.tfn = body.tfn;
            }
            if (body.abn !== undefined && String(body.abn ?? '') !== String(currentTaxIds?.abn ?? '')) {
                changedTaxIds.abn = body.abn;
            }

            const taxIdError = validateTaxIds(changedTaxIds);
            if (taxIdError) return errorResponse(taxIdError, 400);
        }

        // Whitelist updatable fields. Includes the tax, superannuation and home
        // address columns from migrations 010 and 012 — Xero Payroll needs all of
        // them to create a payroll employee.
        const allowedFields = [...EMPLOYEE_UPDATABLE_FIELDS];

        // Only owners (or the employee themselves) can update bank details here.
        if (authUser.role === 'owner' || authUser.role === 'employee') {
            allowedFields.push(...EMPLOYEE_BANK_FIELDS);
        }

        const updateData: Record<string, unknown> = {};
        for (const field of allowedFields) {
            if (body[field] !== undefined && field !== 'role') {
                const value = body[field];
                updateData[field] = value === '' ? null : value;
            }
        }

        // Employee.role mirrors User.role. 'owner' is deliberately absent — it is
        // set only at registration and is never assignable through this endpoint.
        if (body.role !== undefined) {
            if (['employee', 'manager', 'supervisor', 'custom'].includes(body.role)) {
                updateData.role = body.role;
            }
        }

        // Handle date_of_birth alias from frontend
        if (body.date_of_birth !== undefined && updateData.dob === undefined) {
            updateData.dob = body.date_of_birth;
        }

        // `password` and `can_order_liquor` are not Employee columns — the first
        // creates the auth login, the second writes to `User`. A save carrying
        // only one of them still has work to do and must not be counted as empty.
        //
        // This is what broke "set account password and save": the owner's editor
        // sends only the fields that CHANGED, and for a manually added employee
        // whose email was already correct that is `password` on its own. The
        // request died here, 400, before the account-creation code below ever ran.
        const newPassword = typeof body.password === 'string' ? body.password : '';
        const wantsAccountCreation = newPassword.trim() !== '';

        // A request that only reassigns custom roles has no Employee column to
        // write either, and is just as real a change.
        const requestedRoles = parseRoleAssignment(body);
        if (requestedRoles && 'error' in requestedRoles) {
            return errorResponse(requestedRoles.error, 400);
        }

        if (
            Object.keys(updateData).length === 0 &&
            !wantsAccountCreation &&
            body.can_order_liquor === undefined &&
            body.can_edit_past_shifts === undefined &&
            requestedRoles === undefined
        ) {
            return errorResponse('No valid fields to update', 400);
        }

        updateData.updated_at = new Date().toISOString();

        // Fetch before value for audit log. It is also the scope check: for a
        // plain employee the session's RLS returns only their own row. A custom
        // role granted Staff access (authorised by requirePermission) is not in
        // the RLS policy's owner/manager list, so it read nothing and every
        // edit said "Employee not found" (2026-11-20); it reads through the
        // admin client, still limited to this business.
        const scopedDb = authUser.role === 'custom' ? adminClient : supabase;
        const { data: beforeValue } = await scopedDb
            .from('Employee')
            .select(EMPLOYEE_SELECT)
            .eq('employee_id', id)
            .eq('business_id', authUser.business_id)
            .single();

        if (!beforeValue) {
            return errorResponse('Employee not found', 404);
        }

        // Deactivating through an edit gets the same end date the soft-delete
        // route stamps (business today), unless the caller set one: timesheets
        // for an inactive employee are generated up to it (ROSTER_AUDIT 5.2).
        const deactivating = updateData.status === 'inactive' && beforeValue.status !== 'inactive';
        const deactivationNow = deactivating ? businessNow(await getBusinessTimezone(authUser.business_id)) : '';
        if (deactivating && updateData.end_date === undefined) {
            updateData.end_date = deactivationNow.slice(0, 10);
        }

        let targetUserId = beforeValue.user_id;

        // --- ACCESS CHANGES: authorise and validate BEFORE anything is written ---
        //
        // Only the owner may change what someone can do: their base role, or the
        // custom roles on top of it. This used to be checked only for
        // role === 'custom', and only AFTER the Employee row had been written, so
        // anyone reaching this route — a manager, a custom role with Employees
        // access, or an employee editing their own record — could send
        // { role: 'manager' } and be promoted. Callers that echo the unchanged
        // role back with an ordinary edit are unaffected: only a CHANGE is refused.
        const ASSIGNABLE_ROLES = ['employee', 'manager', 'supervisor', 'custom'];
        const currentUserRow = targetUserId ? await readUserRoleRow(adminClient, targetUserId) : null;
        const currentBase: string = currentUserRow?.role ?? 'employee';
        const nextBase: string =
            body.role !== undefined && ASSIGNABLE_ROLES.includes(body.role) ? body.role : currentBase;

        const currentHeld = targetUserId && currentUserRow
            ? await fetchHeldCustomRoles(adminClient, targetUserId, authUser.business_id, currentUserRow.custom_role_id)
            : [];
        const currentRoleIds = currentHeld.map((r) => r.role_id);

        const roleSet = finalRoleSet({ currentBase, nextBase, currentRoleIds, requested: requestedRoles });
        if ('error' in roleSet) return errorResponse(roleSet.error, 400);

        const baseChanging = nextBase !== currentBase;
        const rolesChanging = !sameRoleSet(roleSet.roleIds, currentRoleIds);

        if ((baseChanging || rolesChanging) && authUser.role !== 'owner') {
            return errorResponse("Forbidden. Only the owner can change someone's access level or roles.", 403);
        }

        if (rolesChanging) {
            const invalid = await validateRolesExist(adminClient, authUser.business_id, roleSet.roleIds);
            if (invalid) return errorResponse(invalid, 400);
            if (roleSet.roleIds.length > 0 && !targetUserId && !wantsAccountCreation) {
                return errorResponse('Give this person a login account before assigning them a role.', 400);
            }
        }

        // Validation: inactive or invited employees cannot be promoted to a
        // privileged role, nor given custom roles. 'custom' is included: an
        // owner-defined role can carry write access to payroll or employees, so
        // it is a promotion in exactly the sense this guard exists for — and so
        // is an add-on role on top of Staff.
        const PRIVILEGED_ROLES = ['manager', 'supervisor', 'custom'];
        const promotingBase = baseChanging && PRIVILEGED_ROLES.includes(nextBase);
        const addingRoles = roleSet.roleIds.some((rid) => !currentRoleIds.includes(rid));
        if (promotingBase || addingRoles) {
            const targetStatus = body.status || beforeValue.status;
            const what = promotingBase ? `a ${nextBase} role` : 'a custom role';
            if (targetStatus === 'inactive') {
                return errorResponse(`Inactive employees cannot be given ${what}.`, 400);
            }
            if (targetStatus === 'invited') {
                return errorResponse(`Invited employees cannot be given ${what}.`, 400);
            }
        }

        // Validation: only owners can toggle can_order_liquor. Checked here, with
        // the other access checks, so a refused request writes nothing.
        if (body.can_order_liquor !== undefined && authUser.role !== 'owner') {
            return errorResponse('Forbidden. Only owners can toggle manager liquor permissions.', 403);
        }
        // Same rule for correcting past shifts (lib/past-shift-correction.ts).
        if (body.can_edit_past_shifts !== undefined && authUser.role !== 'owner') {
            return errorResponse('Forbidden. Only owners can let a manager correct past shifts.', 403);
        }

        /** Write the validated role set for `userId`, and audit it. */
        const assignRoles = async (userId: string): Promise<{ error?: string }> => {
            // Nothing held and nothing to hold: no User row needs creating.
            if (roleSet.roleIds.length === 0 && currentRoleIds.length === 0) return {};

            const ensured = await ensureUserRow(adminClient, {
                userId,
                businessId: authUser.business_id,
                role: nextBase,
                firstName: beforeValue.first_name,
                lastName: beforeValue.last_name,
            });
            if (ensured.error) return ensured;

            const applied = await applyRoleAssignment(adminClient, {
                userId,
                businessId: authUser.business_id,
                roleIds: roleSet.roleIds,
                primaryId: roleSet.primaryId,
                assignedBy: authUser.user_id,
            });
            if (applied.error) return applied;

            await logAudit({
                businessId: authUser.business_id,
                tableName: 'UserCustomRole',
                recordId: userId,
                action: 'UPDATE',
                changedBy: authUser.user_id,
                beforeValue: { base_role: currentBase, custom_role_ids: currentRoleIds },
                afterValue: { base_role: nextBase, custom_role_ids: roleSet.roleIds, primary_custom_role_id: roleSet.primaryId },
                reason: 'Custom roles changed',
            });
            return {};
        };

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

        // --- SYSTEM ROLE SYNCHRONIZATION ---
        // Tracks whether this request changed anything that getAuthUser() caches in
        // auth metadata. If it did, the cache must be refreshed before the response
        // returns, or the user keeps their previous privileges.
        // `status` counts as a privilege change: deactivation bans the auth user
        // and stamps status into the metadata getAuthUser() checks, so
        // REACTIVATION has to undo both or the person can never sign in again.
        const statusChanged =
            updateData.status !== undefined && updateData.status !== beforeValue.status;

        const privilegesChanged =
            baseChanging ||
            rolesChanging ||
            body.can_order_liquor !== undefined ||
            statusChanged;

        // If 'role' was provided or can_order_liquor was changed, update it in the User table (restricted to employee/manager/supervisor/custom)
        if (body.role !== undefined && targetUserId) {
            // Validation: 'owner' is deliberately absent — it is set only at
            // registration and must never be reachable through this endpoint.
            if (!ASSIGNABLE_ROLES.includes(body.role)) {
                console.warn(`Attempted to set restricted role: ${body.role}`);
            } else {
                const existingUser = currentUserRow;

                if (existingUser) {
                    const updates: Record<string, any> = {};
                    if (existingUser.role !== body.role) {
                        updates.role = body.role;
                    }
                    // The custom roles themselves — and User.custom_role_id,
                    // which mirrors the primary — are written by
                    // applyRoleAssignment() below, in one transaction.
                    if (body.can_order_liquor !== undefined && existingUser.can_order_liquor !== body.can_order_liquor) {
                        updates.can_order_liquor = body.can_order_liquor;
                    }

                    if (Object.keys(updates).length > 0) {
                        let { error: roleUpdateError } = await adminClient
                            .from('User')
                            .update(updates)
                            .eq('user_id', targetUserId);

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
                } else if (body.role === 'manager' || body.role === 'supervisor' || body.role === 'custom') {
                    // If no User record exists, but we want to promote them to manager/supervisor/custom, create it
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

        // --- PAST SHIFT CORRECTIONS (migration 048) ---
        // Written after the role block, so a promotion to manager in the same
        // save has already created the User row this lands on. Not part of the
        // cached auth claims: the shift routes read it fresh on every
        // correction, so no metadata sync is needed for it to take effect.
        if (body.can_edit_past_shifts !== undefined && targetUserId) {
            const wanted = body.can_edit_past_shifts === true;
            const before = currentUserRow?.can_edit_past_shifts === true;
            if (wanted !== before) {
                const { error: pastEditError } = await adminClient
                    .from('User')
                    .update({ can_edit_past_shifts: wanted })
                    .eq('user_id', targetUserId)
                    .eq('business_id', authUser.business_id);
                if (pastEditError) {
                    console.error('Past shift permission update failed:', pastEditError.message);
                    return errorResponse(
                        /can_edit_past_shifts/.test(pastEditError.message || '')
                            ? 'This permission needs a database update (migration 048) before it can be saved.'
                            : 'Failed to update the past shift permission. Please try again.',
                        400
                    );
                }
                await logAudit({
                    businessId: authUser.business_id,
                    tableName: 'User',
                    recordId: targetUserId,
                    action: 'UPDATE',
                    changedBy: authUser.user_id,
                    beforeValue: { can_edit_past_shifts: before },
                    afterValue: { can_edit_past_shifts: wanted },
                    reason: wanted ? 'Allowed to correct past shifts' : 'No longer allowed to correct past shifts',
                });
            }
        }

        // --- CUSTOM ROLES ---
        // Replace the whole set in one transaction. A Staff member with no User
        // row gets one first (role 'employee'), since assignments hang off it.
        // Someone without a login yet is handled after account creation below.
        if (rolesChanging && targetUserId) {
            const assigned = await assignRoles(targetUserId);
            if (assigned.error) return errorResponse(assigned.error, 400);
        }

        // --- CACHED PRIVILEGE INVALIDATION ---
        // getAuthUser() serves role / business_id / can_order_liquor straight from
        // auth metadata. Without this refresh, a demotion or a revoked liquor
        // permission would not take effect until something else rewrote it.
        let privilegeSyncFailed = false;

        // Lift the ban that deactivation applied. Done before the metadata sync
        // below, which is what actually re-opens the door.
        if (statusChanged && updateData.status === 'active' && targetUserId) {
            const { error: unbanError } = await adminClient.auth.admin.updateUserById(
                targetUserId,
                { ban_duration: 'none' }
            );

            if (unbanError) {
                privilegeSyncFailed = true;
                console.error(
                    `[employees/${id}] Reactivated but the auth unban FAILED for user ${targetUserId}: ` +
                    `${unbanError.message}. They cannot sign in until it is lifted.`
                );
            }
        }

        if (privilegesChanged && targetUserId) {
            const synced = await syncUserMetadata(targetUserId);
            if (!synced) {
                privilegeSyncFailed = true;
                console.error(
                    `[employees/${id}] Privilege change saved but metadata refresh FAILED for user ${targetUserId}. ` +
                    'They retain their previous access until it is rewritten.'
                );
            }
        }

        // --- EMAIL SYNCHRONIZATION / AUTH CREATION ---
        // Account creation used to hang off "the email changed". That is the wrong
        // condition: an employee added manually already has their email filled in,
        // so it never changes, the branch never ran, and the password was dropped.
        // Key it on "this employee has no auth user yet" instead — the thing that
        // actually decides whether a login needs creating.
        const emailChanged = Boolean(updateData.email) && beforeValue.email !== updateData.email;
        const effectiveEmail = ('email' in updateData
            ? updateData.email
            : beforeValue.email) as string | null;

        if (targetUserId && emailChanged) {
            const { error: authUpdateError } = await adminClient.auth.admin.updateUserById(targetUserId, {
                email: updateData.email as string,
                email_confirm: true // Force confirm since this is a manager correction
            });

            if (authUpdateError) {
                console.error('Auth email synchronization failed:', authUpdateError.message);
                // We don't fail the whole request but we should log it
            }
        } else if (!targetUserId && (wantsAccountCreation || emailChanged)) {
            // No existing auth user, and this request is trying to give them one
            // (a password was supplied) or is setting the email a login needs.
            // A save that touches neither falls through untouched — an employee
            // with no login yet is a legitimate state, so ordinary edits to one
            // must not start demanding a password.
            if (!effectiveEmail) {
                return errorResponse('An email address is required to create a login account for this employee.', 400);
            }
            if (!wantsAccountCreation) {
                return errorResponse('A password is required to create a login account for this employee.', 400);
            }
            const passwordCheck = validatePassword(newPassword);
            if (!passwordCheck.valid) {
                return errorResponse(passwordCheck.reason, 400);
            }

            // Clear an auth account left behind by a registration or invitation
            // that failed half-way; refuse only one that is genuinely in use.
            const reclaim = await reclaimOrphanAuthUser(adminClient, effectiveEmail);
            if (reclaim.status === 'linked') {
                return errorResponse(ACCOUNT_IN_USE, 409);
            }
            if (reclaim.status === 'failed') {
                return errorResponse(describeReclaimFailure(reclaim), 500);
            }

            // Create the user in Auth
            const { data: authData, error: authError } = await adminClient.auth.admin.createUser({
                email: effectiveEmail,
                password: newPassword,
                email_confirm: true,
                ...authClaimsUpdate({
                    role: 'employee',
                    first_name: beforeValue.first_name,
                    last_name: beforeValue.last_name,
                    business_id: beforeValue.business_id
                }, null)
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
            const newAccountRole = body.role || 'employee';
            if (newAccountRole === 'manager' || newAccountRole === 'supervisor') {
                const insertData: Record<string, any> = {
                    user_id: newUserId,
                    business_id: beforeValue.business_id,
                    role: newAccountRole,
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

            // Roles requested alongside the new login: they could not be written
            // earlier because there was no user to hang them on.
            if (rolesChanging && roleSet.roleIds.length > 0) {
                const assigned = await assignRoles(newUserId);
                if (assigned.error) return errorResponse(`Login created, but ${assigned.error.charAt(0).toLowerCase()}${assigned.error.slice(1)}`, 400);
                if (!(await syncUserMetadata(newUserId))) privilegeSyncFailed = true;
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

        // Order tasks depend on the assignee's role (manager-only categories).
        // After a promotion or demotion, bring their upcoming shifts in line.
        if (baseChanging) {
            const { data: upcoming } = await adminClient
                .from('Shift')
                .select('shift_id')
                .eq('business_id', authUser.business_id)
                .eq('employee_id', updatedEmployee.employee_id)
                .gte('shift_date', new Date().toISOString().slice(0, 10));
            await resyncShiftTasksSafely(
                (upcoming || []).map((s: { shift_id: string }) => s.shift_id),
                authUser.business_id,
                adminClient
            );
        }

        // Deactivated through an edit: same shift offboarding as the
        // soft-delete route (release upcoming shifts, cancel swaps, notify).
        if (deactivating) {
            const offboard = await offboardShifts(authUser, updatedEmployee.employee_id, beforeValue, deactivationNow);
            if (offboard.note) {
                return successResponse(
                    { ...updatedEmployee, released_shift_ids: offboard.releasedIds },
                    (privilegeSyncFailed
                        ? 'Employee updated, but their cached access level could not be refreshed. They may retain their previous permissions until they sign in again.'
                        : 'Employee updated successfully') + offboard.note
                );
            }
        }

        return successResponse(
            updatedEmployee,
            privilegeSyncFailed
                ? 'Employee updated, but their cached access level could not be refreshed. They may retain their previous permissions until they sign in again.'
                : 'Employee updated successfully'
        );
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
        const authUser = await requirePermission('employees', 'delete', 'owner', "manager");
        if (!authUser) {
            return errorResponse('Unauthorized. Owner access required.', 401);
        }

        const { id } = await params;
        const { searchParams } = new URL(request.url);
        const hardDelete = searchParams.get('hard') === 'true';

        const supabase = await createClient();
        // Custom roles with Staff "Full access": see PUT. Same business scope.
        const employeeDb = authUser.role === 'custom' ? createAdminClient() : supabase;

        // Verify employee belongs to this business
        const { data: employee, error: findError } = await employeeDb
            .from('Employee')
            .select(EMPLOYEE_SELECT)
            .eq('employee_id', id)
            .eq('business_id', authUser.business_id)
            .single();

        if (findError || !employee) {
            return errorResponse('Employee not found', 404);
        }

        if (hardDelete) {
            const adminClient = createAdminClient();

            // ROSTER_AUDIT 5.13 — a hard delete erases payroll history: it
            // deleted the person's timesheets outright, and `Shift.employee_id`
            // cascades, so any other delete path would wipe their worked shifts.
            // Someone who has ever worked (a shift that has started, a
            // timesheet, an attendance event or a payroll line) is deactivated
            // instead — that keeps the record and still revokes access.
            const nowLocal = businessNow(await getBusinessTimezone(authUser.business_id));
            const historyChecks = await Promise.all([
                adminClient.from('Shift').select('shift_id', { count: 'exact', head: true })
                    .eq('business_id', authUser.business_id).eq('employee_id', id).lte('start_time', nowLocal),
                adminClient.from('TimeSheet').select('timesheet_id', { count: 'exact', head: true })
                    .eq('business_id', authUser.business_id).eq('employee_id', id),
                adminClient.from('AttendanceLog').select('log_id', { count: 'exact', head: true })
                    .eq('business_id', authUser.business_id).eq('employee_id', id),
                adminClient.from('PayrollLine').select('employee_id', { count: 'exact', head: true })
                    .eq('employee_id', id),
            ]);
            const historyReadFailed = historyChecks.find(r => r.error);
            if (historyReadFailed) {
                return errorResponse('Could not check this employee\'s work history, so nothing was deleted. Please try again.', 500);
            }
            const [pastShifts, timesheets, attendance, payrollLines] = historyChecks.map(r => r.count ?? 0);
            if (pastShifts + timesheets + attendance + payrollLines > 0) {
                const parts = [
                    pastShifts ? `${pastShifts} worked shift${pastShifts === 1 ? '' : 's'}` : '',
                    timesheets ? `${timesheets} timesheet${timesheets === 1 ? '' : 's'}` : '',
                    attendance ? `${attendance} attendance record${attendance === 1 ? '' : 's'}` : '',
                    payrollLines ? `${payrollLines} payroll line${payrollLines === 1 ? '' : 's'}` : '',
                ].filter(Boolean).join(', ');
                return errorResponse(
                    `This employee has work history (${parts}) that payroll records depend on, so they cannot be permanently deleted. Deactivate them instead.`,
                    409,
                    { has_history: true }
                );
            }

            // Nothing worked yet: release their upcoming shifts properly (and
            // tell the roster builders) before the rows below are removed.
            const released = await releaseFutureShifts(adminClient, authUser.business_id, id, nowLocal);
            if (released.error) {
                return errorResponse('Could not release this employee\'s upcoming shifts, so nothing was deleted. Please try again.', 500);
            }
            await notifyShiftsReleased(adminClient, {
                businessId: authUser.business_id,
                shifts: released.released,
                employeeName: [employee.first_name, employee.last_name].filter(Boolean).join(' ') || 'A deleted employee',
                why: 'employee deleted',
                actorUserId: authUser.user_id,
            });

            // 1. Delete/nullify dependent records first to avoid foreign key violations
            // ShiftSwapRequest (requester or target)
            await employeeDb.from('ShiftSwapRequest').delete().eq('requester_id', id);
            await employeeDb.from('ShiftSwapRequest').delete().eq('target_employee_id', id);

            // LeaveRequest
            await employeeDb.from('LeaveRequest').delete().eq('employee_id', id);

            // LeaveBalance
            await employeeDb.from('LeaveBalance').delete().eq('employee_id', id);

            // EmployeeAvailability
            await employeeDb.from('employee_availability').delete().eq('employee_id', id);

            // AttendanceEditRequest
            await employeeDb.from('AttendanceEditRequest').delete().eq('employee_id', id);

            // Certificate
            await employeeDb.from('Certificate').delete().eq('employee_id', id);

            // EmployeeRateHistory
            await employeeDb.from('EmployeeRateHistory').delete().eq('employee_id', id);

            // TimeSheet
            await employeeDb.from('TimeSheet').delete().eq('employee_id', id);

            // Shift (nullable, set to null)
            const { data: releasedShifts } = await employeeDb
                .from('Shift')
                .update({ employee_id: null })
                .eq('employee_id', id)
                .select('shift_id');
            // Now unassigned: drop role-restricted pending tasks, as for any reassignment.
            await resyncShiftTasksSafely(
                (releasedShifts || []).map((s: { shift_id: string }) => s.shift_id),
                authUser.business_id,
                employeeDb
            );

            // AttendanceLog (nullable, set to null)
            await employeeDb.from('AttendanceLog').update({ employee_id: null }).eq('employee_id', id);

            // PayrollLine (nullable, set to null)
            await employeeDb.from('PayrollLine').update({ employee_id: null }).eq('employee_id', id);

            // User record (if exists) and its dependencies
            if (employee.user_id) {
                // Set ordered_by to null in DailyOrderTask if it references this user
                await employeeDb.from('DailyOrderTask').update({ ordered_by: null }).eq('ordered_by', employee.user_id);
                // Delete User record
                await employeeDb.from('User').delete().eq('user_id', employee.user_id).eq('business_id', authUser.business_id);
            }

            // 2. Delete the main Employee record
            const { error: deleteError } = await employeeDb
                .from('Employee')
                .delete()
                .eq('employee_id', id)
                .eq('business_id', authUser.business_id);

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
            // Soft delete: set status to inactive + set end_date.
            // The end date is the BUSINESS's today (was the server's UTC date,
            // a day early for an Australian morning). Timesheets are generated
            // up to and including it (ROSTER_AUDIT 5.2).
            const nowLocal = businessNow(await getBusinessTimezone(authUser.business_id));
            const { data: updatedEmployee, error: updateError } = await employeeDb
                .from('Employee')
                .update({
                    status: 'inactive',
                    end_date: nowLocal.slice(0, 10),
                    updated_at: new Date().toISOString(),
                })
                .eq('employee_id', id)
                .eq('business_id', authUser.business_id)
                .select()
                .single();

            if (updateError) {
                return errorResponse('Failed to deactivate employee. Please try again.', 400);
            }

            const offboard = await offboardShifts(authUser, id, employee, nowLocal);

            // Deactivating wrote a row and stopped. The person stayed signed in:
            // their token was still valid, getAuthUser() served their cached
            // metadata, and every protected route kept accepting them until the
            // token happened to expire. Only /api/auth/login refused them — the
            // one door someone already inside does not need.
            //
            // Two independent controls, because either alone has a gap:
            //   ban  — kills the refresh token, so the session cannot be renewed,
            //          but leaves an already-issued access token alive.
            //   sync — flips `status` in the auth metadata, which getAuthUser()
            //          re-reads on every request and now refuses.
            let revocationFailed = false;

            if (employee.user_id) {
                const adminClient = createAdminClient();

                const { error: banError } = await adminClient.auth.admin.updateUserById(
                    employee.user_id,
                    { ban_duration: '876000h' } // 100 years; lifted on reactivation
                );

                if (banError) {
                    revocationFailed = true;
                    console.error(
                        `[employees/${id}] Deactivated but the auth ban FAILED for user ${employee.user_id}: ` +
                        `${banError.message}. They can still refresh their session.`
                    );
                }

                if (!(await syncUserMetadata(employee.user_id))) {
                    revocationFailed = true;
                    console.error(
                        `[employees/${id}] Deactivated but the metadata refresh FAILED for user ` +
                        `${employee.user_id}. Their existing session stays valid until it expires.`
                    );
                }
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

            return successResponse(
                { ...updatedEmployee, released_shift_ids: offboard.releasedIds },
                (revocationFailed
                    ? 'Employee deactivated, but their existing session could not be revoked. They may stay signed in until it expires.'
                    : 'Employee deactivated') + offboard.note
            );
        }
    } catch (error) {
        console.error('Delete employee error:', error);
        return errorResponse('Internal server error', 500);
    }
}
