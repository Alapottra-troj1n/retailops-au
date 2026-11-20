import { NextRequest } from 'next/server';
import { authClaimsUpdate } from '@/lib/auth-claims';
import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import { requireRole, getBusinessTimezone } from '@/lib/auth';
import { businessNow } from '@/lib/business-time';
import { requirePermission, hasAccess } from '@/lib/permissions';
import { emailInUseMessage, findEmployeeByEmail, normaliseEmail } from '@/lib/employee-email';
import { successResponse, errorResponse, validateRequiredFields } from '@/lib/api-helpers';
import { logAudit } from '@/lib/audit';
import { shiftLeaveDays } from '@/lib/swap-rules';
import { ROSTER_CHECK_FAILED_MESSAGE } from '@/lib/leave-logic';
import { normaliseTaxIds } from '@/lib/utils/tax-id';
import { validatePassword } from '@/lib/utils/password';
import { reclaimOrphanAuthUser, describeReclaimFailure, ACCOUNT_IN_USE } from '@/lib/supabase/reclaim-auth-user';
import {
    insertEmployeeWithGeneratedId,
    describeEmployeeInsertError,
} from '@/lib/utils/employee-id';
import {
    parseRoleAssignment,
    finalRoleSet,
    validateRolesExist,
    applyRoleAssignment,
} from '@/lib/permissions/assign-roles';

/**
 * GET /api/employees
 * 
 * List all employees for the business
 * Access: Owner, Manager
 */
export async function GET(request: NextRequest) {
    try {
        const authUser = await requirePermission('employees', 'read', 'owner', 'manager', 'supervisor', 'employee');
        if (!authUser) {
            return errorResponse('Unauthorized', 401);
        }

        const supabase = await createClient();
        const { searchParams } = new URL(request.url);
        
        // Paging Parameters
        const isPaginated = searchParams.get('paginate') === 'true';
        const page = parseInt(searchParams.get('page') || '1', 10);
        const limit = parseInt(searchParams.get('limit') || '10', 10);
        
        // Sorting and Searching
        const search = searchParams.get('search') || '';
        const sortBy = searchParams.get('sortBy') || 'first_name';
        const sortDir = searchParams.get('sortDir') || 'asc';
        
        // Filters
        const statusFilter = searchParams.get('status');
        const roleFilter = searchParams.get('role');
        const excludeSelf = searchParams.get('exclude_self') === 'true';
        const excludeConflictsForShift = searchParams.get('exclude_conflicts_for_shift');
        const onlyWithShifts = searchParams.get('only_with_shifts') === 'true';



        // Calculate offset
        const from = (page - 1) * limit;
        const to = from + limit - 1;

        /*
          Tax and bank identifiers, which are the reason this response needs a
          narrower shape for some callers than for others.
        */
        const SENSITIVE_COLUMNS = ['abn', 'tfn', 'bank_account_name', 'bank_bsb', 'bank_account_number'];

        /*
          Does this caller hold Employees directly (Owner, Manager, or Custom role with employees:read)?
          Employees and non-manager custom roles viewing colleagues for shift swaps, roster, or directory
          receive safe directory columns only — sensitive financial/tax identifiers are excluded.
        */
        const holdsEmployeesDirectly =
            authUser.role === 'owner' ||
            authUser.role === 'manager' ||
            (authUser.role === 'custom' && hasAccess(authUser.permissions, 'employees', 'read'));

        // Explicitly list ALL columns we need to avoid PostgREST join ambiguity/conflicts
        const columns = [
            'employee_id', 'first_name', 'last_name', 'role_title', 'role', 'status', 'business_id', 'user_id',
            'email', 'phone', 'dob', 'employment_type', 'pay_cycle', 'start_date', 'end_date', 'created_at',
            ...(holdsEmployeesDirectly ? SENSITIVE_COLUMNS : []),
        ];

        // Build the select string
        let selectFields = columns.join(', ');

        /*
          The Employee table has strict DB-level RLS to prevent public anon key / direct PostgREST
          data leaks. Within the server-side API route, we use createAdminClient() strictly scoped
          to authUser.business_id to serve authorized colleague directory lookups, shift swaps,
          and rosters with column-level PII redaction enforced above.
        */
        const employeeDb = createAdminClient();

        let query = employeeDb
            .from('Employee')
            .select(selectFields, isPaginated ? { count: 'exact' } : undefined)
            .eq('business_id', authUser.business_id);
        
        // Force 'active' status for Swap/Transfer/Pool related colleague lookups
        if (excludeConflictsForShift || onlyWithShifts) {
            query = query.eq('status', 'active');
        }

        if (statusFilter && statusFilter !== 'all') {
            if (statusFilter.includes(',')) {
                query = query.in('status', statusFilter.split(','));
            } else {
                query = query.eq('status', statusFilter);
            }
        }

        if (search) {
            query = query.or(`first_name.ilike.%${search}%,last_name.ilike.%${search}%,email.ilike.%${search}%,role_title.ilike.%${search}%`);
        }

        if (roleFilter) {
            // Role filtering happens later in memory due to join complexity
        }

        // Pre-compute IDs for in-memory filtering (avoids PostgREST 'not.in' issues with custom string IDs)
        let busyEmployeeIds = new Set<string>();
        // On approved leave across the shift's day(s): excluded for swaps AND
        // transfers — unlike an overlap, a swap does not free them up.
        const onLeaveEmployeeIds = new Set<string>();
        let eligibleEmployeeIds: string[] | null = null;

        // Available for Swap - Conflict Exclusion (collect IDs, filter in-memory later)
        if (excludeConflictsForShift) {
            const { data: targetShift } = await employeeDb
                .from('Shift')
                .select('start_time, end_time, shift_date')
                .eq('shift_id', excludeConflictsForShift)
                .eq('business_id', authUser.business_id)
                .single();

            if (targetShift) {
                // The same two rules the swap API applies when the request is
                // made, accepted and approved (lib/swap-rules receiverProblem),
                // so nobody is offered who will then be refused:
                //   - an overlapping PUBLISHED shift (a draft is unannounced;
                //     hiding a colleague because of one revealed it, 9.12);
                //   - approved leave on any day the shift touches.
                const { data: overlappingShifts } = await employeeDb
                    .from('Shift')
                    .select('employee_id')
                    .eq('business_id', authUser.business_id)
                    .eq('shift_status', 'published')
                    .lt('start_time', targetShift.end_time)
                    .gt('end_time', targetShift.start_time);

                (overlappingShifts || []).forEach((s: any) => {
                    if (s.employee_id) busyEmployeeIds.add(s.employee_id);
                });

                const { firstDay, lastDay } = shiftLeaveDays(targetShift);
                const { data: onLeave, error: leaveError } = await employeeDb
                    .from('LeaveRequest')
                    .select('employee_id')
                    .eq('business_id', authUser.business_id)
                    .eq('status', 'approved')
                    .lte('start_date', lastDay)
                    .gte('end_date', firstDay);
                // Fail closed, like receiverProblem: an unreadable leave table
                // must not list everyone as free.
                if (leaveError) return errorResponse(ROSTER_CHECK_FAILED_MESSAGE, 503);
                (onLeave || []).forEach((l: { employee_id: string | null }) => {
                    if (l.employee_id) onLeaveEmployeeIds.add(l.employee_id);
                });
            }
        }

        // Filter for employees who HAVE upcoming/available shifts (for Swap)
        if (onlyWithShifts) {
            // Only count PUBLISHED future shifts starting at least 2 hours from now
            // start_time is business-local wall-clock, so compare against the
            // business's clock two hours ahead, not a UTC ISO string.
            const minStartTime = businessNow(
                await getBusinessTimezone(authUser.business_id),
                new Date(Date.now() + 2 * 60 * 60 * 1000)
            );

            const { data: employeesWithShifts } = await employeeDb
                .from('Shift')
                .select('employee_id')
                .eq('business_id', authUser.business_id)
                .eq('shift_status', 'published')
                .gte('start_time', minStartTime);

            // Filter out the requester themselves
            const requesterEmpId = authUser.employee_id;
            eligibleEmployeeIds = Array.from(new Set(
                (employeesWithShifts || [])
                    .map((s: any) => s.employee_id)
                    .filter((id: any): id is string => !!id && id !== requesterEmpId)
            ));

            if (eligibleEmployeeIds.length === 0) {
                // Return empty if no one else has published shifts
                return successResponse([], 'No colleagues with available shifts found');
            }
        }

        // First determine eligible employees if onlyWithShifts or excludeConflictsForShift
        let doInMemoryFilter = busyEmployeeIds.size > 0 || eligibleEmployeeIds !== null || excludeSelf;

        if (doInMemoryFilter) {
            if (eligibleEmployeeIds !== null) {
                query = query.in('employee_id', eligibleEmployeeIds);
            }
        }

        // Apply sorting and pagination
        const validSortFields = ['first_name', 'last_name', 'start_date', 'status', 'role_title', 'email', 'employment_type'];
        const safeSortBy = validSortFields.includes(sortBy) ? sortBy : 'first_name';
        
        query = query.order(safeSortBy, { ascending: sortDir === 'asc' });

        if (excludeSelf) {
            if (authUser.user_id) {
                query = query.neq('user_id', authUser.user_id);
            }
            if (authUser.employee_id) {
                query = query.neq('employee_id', authUser.employee_id);
            }
        }

        // For Swaps (onlyWithShifts), 'busy' employees may show up because
        // they will be giving up the overlapping shift anyway; busy employees
        // are strictly excluded only for one-way Transfers. Leave always excludes.
        const excludedIds = new Set<string>([
            ...(onlyWithShifts ? [] : Array.from(busyEmployeeIds)),
            ...Array.from(onLeaveEmployeeIds),
        ]);
        if (excludedIds.size > 0) {
            query = query.filter('employee_id', 'not.in', `(${Array.from(excludedIds).join(',')})`);
        }

        // Apply server pagination only if requested
        if (isPaginated) {
            query = query.range(from, to);
        }

        // Execute main queries in parallel
        const [queryResult, allStatusesResult] = await Promise.all([
            query,
            employeeDb.from('Employee').select('status, role, user_id').eq('business_id', authUser.business_id)
        ]);

        const { data: employees, error, count } = queryResult;
        const { data: allStatuses } = allStatusesResult;

        if (error) {
            console.error('[Employees API] Query Error:', error);
            return errorResponse(error.message, 400);
        }

        let filtered = employees || [];

        // Additional in-memory safety filters
        if (excludeSelf) {
            filtered = filtered.filter((emp: any) => 
                (!authUser.user_id || emp.user_id !== authUser.user_id) &&
                (!authUser.employee_id || emp.employee_id !== authUser.employee_id)
            );
        }

        if (excludedIds.size > 0) {
            filtered = filtered.filter((emp: any) => !excludedIds.has(emp.employee_id));
        }

        if (eligibleEmployeeIds !== null) {
            const eligibleSet = new Set(eligibleEmployeeIds);
            filtered = filtered.filter((emp: any) => eligibleSet.has(emp.employee_id));
        }

        // Collect all user IDs needed for role resolution
        const allValidUserIds = Array.from(new Set([
            ...filtered.map((e: any) => e.user_id),
            ...(allStatuses || []).map((e: any) => e.user_id)
        ])).filter(Boolean);

        let globalRoleMap = new Map();
        /** user_id -> the owner-defined role they hold, if any. */
        let customRoleIdMap = new Map<string, string | null>();
        if (allValidUserIds.length > 0) {
            let userRes: any = await employeeDb
                .from('User')
                .select('user_id, role, custom_role_id')
                .in('user_id', allValidUserIds as string[]);

            // Same tolerance the detail route has: a database without migration
            // 027 has no custom_role_id column, and the list must still load.
            if (userRes.error && /custom_role_id/.test(userRes.error.message || '')) {
                userRes = await employeeDb
                    .from('User')
                    .select('user_id, role')
                    .in('user_id', allValidUserIds as string[]);
            }

            const allUserRoles = userRes.data;
            globalRoleMap = new Map((allUserRoles || []).map((u: any) => [u.user_id, u.role]));
            customRoleIdMap = new Map(
                (allUserRoles || []).map((u: any) => [u.user_id, u.custom_role_id ?? null])
            );
        }

        /**
         * role_id -> name, so the list can print "Head Chef" rather than the
         * literal "custom".
         *
         * Fetched for every custom-role holder on the page in ONE query. Without
         * it the Access column had nothing but the word `custom` to work with,
         * and it rendered those people as "Staff" — the same label as someone
         * with no elevated access at all.
         */
        const customRoleNames = new Map<string, string>();
        const heldRoleIds = Array.from(
            new Set(
                (filtered || [])
                    .map((e: any) => customRoleIdMap.get(e.user_id))
                    .filter((id: string | null | undefined): id is string => !!id)
            )
        );

        if (heldRoleIds.length > 0) {
            const { data: roleRows } = await employeeDb
                .from('CustomRole')
                .select('role_id, name')
                .eq('business_id', authUser.business_id)
                .in('role_id', heldRoleIds);

            for (const row of roleRows ?? []) {
                customRoleNames.set(row.role_id, row.name);
            }
        }

        /**
         * user_id -> every custom role they hold, primary first (migration
         * 038), so the list can show "Manager + Bookkeeper" rather than only
         * the primary. One query for the page. Admin client with the tenant
         * filter: UserCustomRole's policy lets only the owner read other
         * people's rows, and a manager's list must show the same chips.
         * Degrades to the single User.custom_role_id above on a pre-038
         * database, where this lookup errors and returns nothing.
         */
        const heldRolesByUser = new Map<string, { role_id: string; name: string; is_primary: boolean }[]>();
        const pageUserIds = (filtered || []).map((e: any) => e.user_id).filter(Boolean) as string[];
        if (pageUserIds.length > 0) {
            const { data: heldRows } = await createAdminClient()
                .from('UserCustomRole')
                .select('user_id, role_id, is_primary, assigned_at, CustomRole(name, is_active)')
                .eq('business_id', authUser.business_id)
                .in('user_id', pageUserIds);

            const sorted = [...(heldRows ?? [])].sort((a: any, b: any) =>
                a.is_primary !== b.is_primary ? (a.is_primary ? -1 : 1) : String(a.assigned_at).localeCompare(String(b.assigned_at))
            );
            for (const row of sorted as any[]) {
                const role = Array.isArray(row.CustomRole) ? row.CustomRole[0] : row.CustomRole;
                if (!role?.is_active) continue;
                const list = heldRolesByUser.get(row.user_id) ?? [];
                list.push({ role_id: row.role_id, name: role.name, is_primary: list.length === 0 });
                heldRolesByUser.set(row.user_id, list);
            }
        }

        // Apply roles and re-filter
        if (filtered.length > 0) {
            filtered = filtered.map((emp: any) => {
                const legacyRoleId = customRoleIdMap.get(emp.user_id) ?? null;
                const legacyName = legacyRoleId ? customRoleNames.get(legacyRoleId) ?? null : null;
                const customRoles = heldRolesByUser.get(emp.user_id)
                    ?? (legacyRoleId && legacyName ? [{ role_id: legacyRoleId, name: legacyName, is_primary: true }] : []);
                return {
                    ...emp,
                    role: globalRoleMap.get(emp.user_id) || emp.role || 'employee',
                    custom_role_id: customRoles[0]?.role_id ?? legacyRoleId,
                    // Null for a role that has since been deleted — the caller
                    // falls back to a generic label rather than showing nothing.
                    role_name: customRoles[0]?.name ?? legacyName,
                    custom_roles: customRoles,
                };
            });

            // Re-apply roleFilter since we compute standard roles here
            if (roleFilter && roleFilter !== 'all') {
                filtered = filtered.filter((emp: any) => emp.role === roleFilter);
            }
        }

        let activeCount = 0;
        let invitedCount = 0;
        let inactiveCount = 0;
        let managerCount = 0;
        let supervisorCount = 0;
        let customCount = 0;
        let employeeCount = 0;

        (allStatuses || []).forEach((e: any) => {
            if (e.status === 'active') activeCount++;
            else if (e.status === 'invited') invitedCount++;
            else if (e.status === 'inactive') inactiveCount++;
            
            const actualRole = globalRoleMap.get(e.user_id) || e.role || 'employee';
            if (actualRole === 'manager') managerCount++;
            else if (actualRole === 'supervisor') supervisorCount++;
            // Every owner-defined role counts together. The filter chip offers
            // "Custom Roles" as one bucket, not one entry per role.
            else if (actualRole === 'custom') customCount++;
            else employeeCount++;
        });

        const totalItems = count || 0;

        if (isPaginated) {

            return successResponse({
                employees: filtered,
                meta: {
                    total_count: totalItems,
                    page,
                    limit,
                    counts: {
                        all: (allStatuses || []).length,
                        active: activeCount,
                        invited: invitedCount,
                        inactive: inactiveCount,
                        manager: managerCount,
                        supervisor: supervisorCount,
                        custom: customCount,
                        employee: employeeCount
                    }
                }
            }, `Found ${filtered.length} employee(s) page`);
        } else {
            if (filtered.length > 0) {

            } else {

            }
            return successResponse(filtered, `Found ${filtered.length} employee(s)`);
        }
    } catch (error) {
        console.error('List employees error:', error);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * POST /api/employees
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requirePermission('employees', 'write', 'owner', "manager");
        if (!authUser) {
            return errorResponse('Unauthorized. Owner access required.', 401);
        }

        const body = await request.json();

        // Validate required employee fields
        const validationError = validateRequiredFields(body, [
            'first_name',
            'last_name',
            'start_date',
        ]);
        if (validationError) {
            return errorResponse(validationError, 400);
        }

        // Canonicalise as well as validate: what is validated here is what gets
        // stored below. Previously these were checked and then thrown away.
        const taxIds = normaliseTaxIds({ tfn: body.tfn, abn: body.abn });
        if (!taxIds.ok) return errorResponse(taxIds.reason, 400);

        const {
            password,
            first_name,
            last_name,
            phone,
            dob,
            bank_account_name,
            bank_bsb,
            bank_account_number,
            abn,
            tfn,
            emergency_contact_name,
            emergency_contact_phone,
            employment_type,
            role_title,
            pay_cycle,
            start_date,
            end_date,
            invite_as = 'employee',
            custom_role_id: bodyCustomRoleId,
            // Rate fields
            weekday_rate,
            saturday_multiplier = 1.25,
            sunday_multiplier = 1.50,
            public_holiday_multiplier = 2.50,
            evening_rate,
            evening_start_time,
            evening_end_time,
            opening_balances, // Optional: { [leave_type_id]: hours }
        } = body;
        // Stored trimmed and lower-case (2026-11-20): the unique check on
        // Employee.email is case-sensitive, so "John@x.com" and "john@x.com"
        // were let through as two people. '' means no email.
        const email = normaliseEmail(body.email);

        // --- ACCESS: authorise and validate BEFORE anything is created ---
        // Only the owner may create someone above Staff, or give them custom
        // roles. A manager could otherwise add a new manager — or hand out
        // whichever custom role has the widest matrix, including one granting
        // more than the manager has themselves. Mirrors the invite route.
        if (!['employee', 'manager', 'supervisor', 'custom'].includes(invite_as)) {
            return errorResponse('Unknown access level.', 400);
        }
        const requestedRoles = parseRoleAssignment({
            custom_role_ids: body.custom_role_ids,
            custom_role_id: bodyCustomRoleId,
            primary_custom_role_id: body.primary_custom_role_id,
        });
        if (requestedRoles && 'error' in requestedRoles) return errorResponse(requestedRoles.error, 400);

        const roleSet = finalRoleSet({
            currentBase: invite_as,
            nextBase: invite_as,
            currentRoleIds: [],
            requested: requestedRoles,
        });
        if ('error' in roleSet) return errorResponse(roleSet.error, 400);

        if ((invite_as !== 'employee' || roleSet.roleIds.length > 0) && authUser.role !== 'owner') {
            return errorResponse('Forbidden. Only the owner can give someone manager, supervisor or custom-role access.', 403);
        }
        if (roleSet.roleIds.length > 0) {
            if (!(email && password)) {
                return errorResponse('Give this person an email and password to assign them a role.', 400);
            }
            const invalid = await validateRolesExist(createAdminClient(), authUser.business_id, roleSet.roleIds);
            if (invalid) return errorResponse(invalid, 400);
        }

        // Email already used? Say who has it, and what to do, BEFORE a login
        // is created. The constraint is system-wide, so the clash is often
        // someone who left (Inactive tab, hidden by default) or a person at
        // another business — both invisible in the owner's list.
        if (email) {
            const holder = await findEmployeeByEmail(createAdminClient(), email);
            if (holder) return errorResponse(emailInUseMessage(holder, authUser.business_id), 409);
        }

        const supabase = await createClient();
        // A custom role (or an add-on role on Staff) granted Staff access is
        // authorised above, but the Employee RLS policy only lets owners and
        // managers write. Their insert went through the user's session and
        // was refused ("row-level security"). requirePermission is the gate
        // here; every write below stays scoped to authUser.business_id.
        const employeeDb = authUser.role === 'custom' ? createAdminClient() : supabase;

        const { data: business } = await supabase
            .from('Business')
            .select('business_name')
            .eq('business_id', authUser.business_id)
            .single();

        let authUserId: string | null = null;

        // Step 1: Create auth user via admin API (only if email/password provided)
        if (email && password) {
            const passwordCheck = validatePassword(password);
            if (!passwordCheck.valid) {
                return errorResponse(passwordCheck.reason, 400);
            }

            const adminClient = createAdminClient();

            // An auth account left behind by a registration or invitation that
            // failed half-way holds the email hostage — createUser() below
            // refuses it, and nobody can sign in with it either. Clear it, and
            // refuse only an account that is genuinely in use.
            const reclaim = await reclaimOrphanAuthUser(adminClient, email);
            if (reclaim.status === 'linked') {
                return errorResponse(ACCOUNT_IN_USE, 409);
            }
            if (reclaim.status === 'failed') {
                return errorResponse(describeReclaimFailure(reclaim), 500);
            }

            const { data: authData, error: authError } =
                await adminClient.auth.admin.createUser({
                    email,
                    password,
                    email_confirm: true,
                    ...authClaimsUpdate({
                        role: 'employee',
                        first_name,
                        last_name,
                        business_id: authUser.business_id
                    }, null)
                });

            if (authError) {
                return errorResponse(`Failed to create auth account: ${authError.message}`, 400);
            }

            if (!authData.user) {
                return errorResponse('Failed to create user account', 500);
            }

            authUserId = authData.user.id;
        }

        // employee_id is ALWAYS allocated here, never taken from the request.
        // The add form used to suggest one by taking max+1 over the employee
        // list it had loaded — but that list is one paginated, filtered page,
        // so once the highest id sat on another page the form kept sending an
        // id that was already taken, and every save failed on employee_pkey.
        // The database counter (next_employee_serial) is the only authority.
        const employeeRow = {
            first_name,
            last_name,
            phone: phone || null,
            email: email || null,
            // These were all hardcoded `null` behind a "Skip for now" comment
            // while the route destructured them from the body and even ran the
            // TFN/ABN checksum over them. The add-employee form collects date
            // of birth, bank details, tax ids and pay cycle; every one of them
            // was discarded on save, which reads as "the field does not stick".
            dob: dob || null,
            bank_account_name: bank_account_name || null,
            bank_bsb: bank_bsb || null,
            bank_account_number: bank_account_number || null,
            abn: taxIds.values.abn ?? null,
            tfn: taxIds.values.tfn ?? null,
            emergency_contact_name,
            emergency_contact_phone,
            employment_type: employment_type || null,
            role_title,
            pay_cycle: pay_cycle || null,
            start_date,
            end_date: end_date || null,
            business_id: authUser.business_id,
            user_id: authUserId,
            // An employee added without a login is INVITED, not inactive.
            // 'inactive' is the terminated state: it hides them from every
            // roster/swap query (which filter status='active'), miscounts them
            // on the employee list, blocks promotion to manager, and makes
            // /api/employees/resend-invite refuse them because it requires
            // status 'invited'. Adding someone should not deposit them in the
            // same bucket as someone who has left.
            status: authUserId ? 'active' : 'invited',
            role: ['manager', 'supervisor', 'custom'].includes(invite_as) ? invite_as : 'employee',
        };

        const { data: employeeData, error: employeeError, employeeId: allocatedId } =
            await insertEmployeeWithGeneratedId(employeeDb, authUser.business_id, business?.business_name, employeeRow);

        if (employeeError || !employeeData) {
            // Cleanup: delete auth user if employee creation fails
            if (authUserId) {
                const adminClient = createAdminClient();
                await adminClient.auth.admin.deleteUser(authUserId);
            }
            return errorResponse(describeEmployeeInsertError(employeeError), 400);
        }

        const finalEmployeeId = allocatedId ?? employeeData.employee_id;

        // Step 3: Create initial EmployeeRateHistory (if rate provided)
        let rateData: any = null;
        if (weekday_rate !== undefined && weekday_rate !== null && String(weekday_rate).trim() !== '') {
            const { data, error: rateError } = await supabase
                .from('EmployeeRateHistory')
                .insert({
                    employee_id: employeeData.employee_id,
                    business_id: authUser.business_id,
                    weekday_rate: parseFloat(String(weekday_rate)),
                    saturday_multiplier,
                    sunday_multiplier,
                    public_holiday_multiplier,
                    evening_rate: evening_rate || null,
                    evening_start_time: evening_start_time || null,
                    evening_end_time: evening_end_time || null,
                    effective_from: start_date,
                    created_bv: authUser.user_id,
                })
                .select()
                .single();

            if (rateError) {
                console.error('Rate history creation failed:', rateError.message);
            } else {
                rateData = data;
            }
        }

        // Step 3.5: Managers, supervisors, custom roles — and Staff who hold
        // add-on roles — get a User record (the system role lives there, and
        // UserCustomRole hangs off it). Validated at the top of this handler.
        if (authUserId && (invite_as !== 'employee' || roleSet.roleIds.length > 0)) {
            const userInsert: Record<string, any> = {
                user_id: authUserId,
                business_id: authUser.business_id,
                role: invite_as,
                first_name,
                last_name,
            };

            const adminClient = createAdminClient();
            const undo = async () => {
                await adminClient.auth.admin.deleteUser(authUserId!);
                await employeeDb.from('Employee').delete().eq('employee_id', employeeData.employee_id).eq('business_id', authUser.business_id);
            };

            const { error: userError } = await supabase.from('User').insert(userInsert);
            // Surface this failure: without the User record the account stays a plain
            // employee (can't see rosters / mark attendance as a supervisor).
            if (userError) {
                console.error('System role (User) record creation failed:', userError.message);
                await undo();
                return errorResponse(`Failed to assign ${invite_as} access: ${userError.message}`, 400);
            }

            if (roleSet.roleIds.length > 0) {
                const assigned = await applyRoleAssignment(adminClient, {
                    userId: authUserId,
                    businessId: authUser.business_id,
                    roleIds: roleSet.roleIds,
                    primaryId: roleSet.primaryId,
                    assignedBy: authUser.user_id,
                });
                if (assigned.error) {
                    await undo();
                    return errorResponse(assigned.error, 400);
                }
            }
        }

        // Step 4: Initialize Leave Balances
        const { data: leaveTypes } = await supabase
            .from('LeaveType')
            .select('leave_type_id')
            .eq('business_id', authUser.business_id);

        if (leaveTypes && leaveTypes.length > 0) {
            const currentYear = new Date().getFullYear();
            const balanceData = leaveTypes.map((lt: any) => ({
                employee_id: finalEmployeeId,
                leave_type_id: lt.leave_type_id,
                business_id: authUser.business_id,
                accrued_hours: opening_balances?.[lt.leave_type_id] || 0,
                taken_hours: 0,
                pending_hours: 0,
                year: currentYear,
                updated_at: new Date().toISOString()
            }));

            const { error: balanceErr } = await supabase.from('LeaveBalance').insert(balanceData);
            if (balanceErr) console.error('Leave balance initialization failed:', balanceErr.message);
        }

        await logAudit({
            businessId: authUser.business_id,
            tableName: 'Employee',
            recordId: employeeData.employee_id,
            action: 'INSERT',
            changedBy: authUser.user_id,
            afterValue: employeeData,
            reason: 'Created new employee'
        });

        return successResponse(
            {
                employee: employeeData,
                rate_history: rateData || null,
            },
            'Employee created successfully',
            201
        );
    } catch (error) {
        console.error('Create employee error:', error);
        return errorResponse('Internal server error', 500);
    }
}
