import { NextRequest } from 'next/server';
import { authClaimsUpdate } from '@/lib/auth-claims';
import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/auth';
import { requirePermission, hasAccess } from '@/lib/permissions';
import { successResponse, errorResponse, validateRequiredFields } from '@/lib/api-helpers';
import { logAudit } from '@/lib/audit';
import { normaliseTaxIds } from '@/lib/utils/tax-id';
import { validatePassword } from '@/lib/utils/password';
import {
    insertEmployeeWithGeneratedId,
    insertEmployeeExactly,
    describeEmployeeInsertError,
} from '@/lib/utils/employee-id';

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
          Does this caller hold Employees itself, or did they only arrive here
          through another module that needs the staff list?

          Granting a custom role "Roster" implies READ on `employees`, because a
          roster page with no staff on it is not a roster — see
          impliedReadModules(). That implication must NOT also hand over every
          colleague's TFN, ABN and bank account, so the sensitive columns are
          selected only for a caller with a DIRECT grant. hasAccess is the
          direct-only question; requirePermission above already accepted the
          implied one.

          Built-in roles are unaffected: they have no matrix, and their access to
          this route is decided by the fallback list exactly as before.
        */
        const holdsEmployeesDirectly =
            authUser.role !== 'custom' || hasAccess(authUser.permissions, 'employees', 'read');

        // Explicitly list ALL columns we need to avoid PostgREST join ambiguity/conflicts
        const columns = [
            'employee_id', 'first_name', 'last_name', 'role_title', 'role', 'status', 'business_id', 'user_id',
            'email', 'phone', 'dob', 'employment_type', 'pay_cycle', 'start_date', 'end_date', 'created_at',
            ...(holdsEmployeesDirectly ? SENSITIVE_COLUMNS : []),
        ];

        // Build the select string
        let selectFields = columns.join(', ');

        /*
          WHICH CLIENT READS Employee, AND WHY IT IS NOT ALWAYS THE USER'S.

          RLS on Employee is deliberately strict: owner, manager, or your own
          row. A custom role is none of those, so through the user client it
          sees exactly one row — itself — and a roster granted "Full access"
          renders with one person on it.

          The obvious fix was to widen the policy. It was the wrong one:
          Postgres RLS grants access by ROW, and has no conditional column
          security, so widening rows also hands out `tfn`, `abn` and the bank
          columns to anyone who calls PostgREST directly with the public anon
          key — bypassing this route and the redaction below entirely. Verified,
          not assumed.

          So the policy stays strict and a custom role is served here instead,
          where their access has ALREADY been decided by requirePermission()
          above and the columns are chosen by holdsEmployeesDirectly. The
          business_id filter on the query is then the load-bearing tenant guard
          — the same trade this codebase already makes in /api/roles.

          Built-in roles keep the user client and stay backed by RLS.
        */
        const employeeDb = authUser.role === 'custom' ? createAdminClient() : supabase;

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
        let eligibleEmployeeIds: string[] | null = null;

        // Available for Swap - Conflict Exclusion (collect IDs, filter in-memory later)
        if (excludeConflictsForShift) {
            const { data: targetShift } = await supabase
                .from('Shift')
                .select('start_time, end_time')
                .eq('shift_id', excludeConflictsForShift)
                .single();

            if (targetShift) {
                const { data: overlappingShifts } = await supabase
                    .from('Shift')
                    .select('employee_id')
                    .eq('business_id', authUser.business_id)
                    .lt('start_time', targetShift.end_time)
                    .gt('end_time', targetShift.start_time);

                (overlappingShifts || []).forEach((s: any) => {
                    if (s.employee_id) busyEmployeeIds.add(s.employee_id);
                });


            }
        }

        // Filter for employees who HAVE upcoming/available shifts (for Swap)
        if (onlyWithShifts) {
            // Only count PUBLISHED upcoming shifts (ensures colleague actually has a visible swappable shift)
            const todayStart = new Date();
            todayStart.setHours(0, 0, 0, 0);
            const now = todayStart.toISOString();

            const { data: employeesWithShifts } = await supabase
                .from('Shift')
                .select('employee_id')
                .eq('business_id', authUser.business_id)
                .eq('shift_status', 'published')
                .gt('start_time', now);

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
        // Only run these complex in-memory filters if needed
        let doInMemoryFilter = busyEmployeeIds.size > 0 || eligibleEmployeeIds !== null || excludeSelf;

        if (doInMemoryFilter) {
            // Apply IDs directly inside the DB query if it's less than thousands of IDs (safest fallback)
            // But PostgREST has a limit on 'in' / 'not.in' array size.
            // If we have to do memory filtering, we might need all employees.
            // For now, let's inject valid IDs if possible
            if (eligibleEmployeeIds !== null) {
                query = query.in('employee_id', eligibleEmployeeIds);
            }
        }

        // Apply sorting and pagination
        const validSortFields = ['first_name', 'last_name', 'start_date', 'status', 'role_title', 'email', 'employment_type'];
        const safeSortBy = validSortFields.includes(sortBy) ? sortBy : 'first_name';
        
        query = query.order(safeSortBy, { ascending: sortDir === 'asc' });

        // Only paginate if not applying dynamic in-memory exclude list (which requires all available before slice)
        // Note: exclude_self can safely just exclude the requester by DB query.
        if (excludeSelf) {
            query = query.neq('user_id', authUser.user_id);
        }

        if (busyEmployeeIds.size > 0) {
           // For Swaps (onlyWithShifts), we allow 'busy' employees to show up 
           // because they will be giving up the overlapping shift anyway.
           // We only strictly exclude busy employees for one-way Transfers.
           if (!onlyWithShifts) {
               query = query.filter('employee_id', 'not.in', `(${Array.from(busyEmployeeIds).join(',')})`);
           }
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

        // Collect all user IDs needed for role resolution
        const allValidUserIds = Array.from(new Set([
            ...filtered.map((e: any) => e.user_id),
            ...(allStatuses || []).map((e: any) => e.user_id)
        ])).filter(Boolean);

        let globalRoleMap = new Map();
        /** user_id -> the owner-defined role they hold, if any. */
        let customRoleIdMap = new Map<string, string | null>();
        if (allValidUserIds.length > 0) {
            let userRes: any = await supabase
                .from('User')
                .select('user_id, role, custom_role_id')
                .in('user_id', allValidUserIds as string[]);

            // Same tolerance the detail route has: a database without migration
            // 027 has no custom_role_id column, and the list must still load.
            if (userRes.error && /custom_role_id/.test(userRes.error.message || '')) {
                userRes = await supabase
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
            const { data: roleRows } = await supabase
                .from('CustomRole')
                .select('role_id, name')
                .eq('business_id', authUser.business_id)
                .in('role_id', heldRoleIds);

            for (const row of roleRows ?? []) {
                customRoleNames.set(row.role_id, row.name);
            }
        }

        // Apply roles and re-filter
        if (filtered.length > 0) {
            filtered = filtered.map((emp: any) => {
                const customRoleId = customRoleIdMap.get(emp.user_id) ?? null;
                return {
                    ...emp,
                    role: globalRoleMap.get(emp.user_id) || emp.role || 'employee',
                    custom_role_id: customRoleId,
                    // Null for a role that has since been deleted — the caller
                    // falls back to a generic label rather than showing nothing.
                    role_name: customRoleId ? customRoleNames.get(customRoleId) ?? null : null,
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
            'employee_id',
        ]);
        if (validationError) {
            return errorResponse(validationError, 400);
        }

        // Canonicalise as well as validate: what is validated here is what gets
        // stored below. Previously these were checked and then thrown away.
        const taxIds = normaliseTaxIds({ tfn: body.tfn, abn: body.abn });
        if (!taxIds.ok) return errorResponse(taxIds.reason, 400);

        const {
            email,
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
            employee_id,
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

        const supabase = await createClient();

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

        // The caller supplies an employee_id, but it is only honoured when it is
        // already in the business-prefixed format; anything else is regenerated.
        // Allocation and insert happen together so a collision can be retried —
        // employee_id is the PRIMARY KEY, and three routes were all computing
        // max+1 from a stale read.
        const keepsSuppliedId =
            typeof employee_id === 'string' &&
            !employee_id.startsWith('EMP-') &&
            /^[A-Z]{3}\d{4}$/.test(employee_id);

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

        const { data: employeeData, error: employeeError, employeeId: allocatedId } = keepsSuppliedId
            ? await insertEmployeeExactly(supabase, authUser.business_id, employee_id, employeeRow)
            : await insertEmployeeWithGeneratedId(supabase, authUser.business_id, business?.business_name, employeeRow);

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

        // Step 3.5: Managers, supervisors and custom roles get a User record
        // (system role lives in the User table).
        if (authUserId && ['manager', 'supervisor', 'custom'].includes(invite_as)) {
            const userInsert: Record<string, any> = {
                user_id: authUserId,
                business_id: authUser.business_id,
                role: invite_as,
                first_name,
                last_name,
            };

            if (invite_as === 'custom') {
                // Only owners may hand out an owner-defined role. A manager could
                // otherwise pick whichever custom role has the widest matrix —
                // including one granting more than the manager has themselves.
                // Mirrors the same guard in app/api/employees/invite/route.ts.
                if (authUser.role !== 'owner') {
                    const cleanup = createAdminClient();
                    await cleanup.auth.admin.deleteUser(authUserId);
                    await supabase.from('Employee').delete().eq('employee_id', employeeData.employee_id);
                    return errorResponse('Forbidden. Only owners can assign a custom role.', 403);
                }

                // Must be a live role in the CALLER's business — this is what
                // stops a role id from another tenant being pasted in.
                const roleAdmin = createAdminClient();
                const { data: roleRow } = await roleAdmin
                    .from('CustomRole')
                    .select('role_id, business_id, is_active')
                    .eq('role_id', bodyCustomRoleId ?? '')
                    .maybeSingle();

                if (!roleRow || roleRow.business_id !== authUser.business_id || !roleRow.is_active) {
                    await roleAdmin.auth.admin.deleteUser(authUserId);
                    await supabase.from('Employee').delete().eq('employee_id', employeeData.employee_id);
                    return errorResponse('That role does not exist in your business.', 400);
                }
                userInsert.custom_role_id = roleRow.role_id;
            }

            const { error: userError } = await supabase.from('User').insert(userInsert);
            // Surface this failure: without the User record the account stays a plain
            // employee (can't see rosters / mark attendance as a supervisor).
            if (userError) {
                console.error('System role (User) record creation failed:', userError.message);
                const adminClient = createAdminClient();
                await adminClient.auth.admin.deleteUser(authUserId);
                await supabase.from('Employee').delete().eq('employee_id', employeeData.employee_id);
                return errorResponse(`Failed to assign ${invite_as} access: ${userError.message}`, 400);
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
