import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getAuthUser, getBusinessTimezone } from '@/lib/auth';
import { requirePermission, getScopedAuthUser, hasAccess } from '@/lib/permissions';
import { successResponse, errorResponse, validateRequiredFields } from '@/lib/api-helpers';
import { createNotification } from '@/lib/notifications';
import { businessNow } from '@/lib/business-time';
import { ACTIVE_SWAP_STATUSES, isSwapStale, offerTimingError, receiverProblem } from '@/lib/swap-rules';
import { LeaveConflictCheckError, ROSTER_CHECK_FAILED_MESSAGE } from '@/lib/leave-logic';

/**
 * GET /api/shifts/swaps
 * 
 * List swap requests
 * Access: Owner, Manager, Employee (own + open pool)
 */
export async function GET(request: NextRequest) {
    try {
        // Scoped on Roster: approving a swap moves shifts on the roster, so a
        // Roster grant is what lets someone review them. Staff holding it as an
        // add-on still see only their own on /employee/shifts.
        const authUser = await getScopedAuthUser('roster', 'read');
        if (!authUser) return errorResponse('Unauthorized', 401);

        // Employees must have an employee_id linked to their account
        if (authUser.role === 'employee' && !authUser.employee_id) {
            return errorResponse('Valid employee profile required to view shift swaps.', 401);
        }

        const adminDb = createAdminClient();

        // Query shift swap requests for this business
        let query = adminDb
            .from('ShiftSwapRequest')
            .select('*')
            .eq('business_id', authUser.business_id)
            .order('created_at', { ascending: false });

        // Employees see only their relevant requests AND open pool offers
        if (authUser.role === 'employee') {
            const employeeId = authUser.employee_id!;
            const orFilter = `requester_id.eq.${employeeId},target_employee_id.eq.${employeeId},target_employee_id.is.null`;
            query = query.or(orFilter);
        }

        const { data: swaps, error } = await query;

        if (error) {
            console.error('Swaps query error:', {
                message: error.message,
                code: error.code,
                details: error.details,
                employee_id: authUser.employee_id,
                role: authUser.role
            });
            return errorResponse(error.message, 400);
        }

        let filteredSwaps = swaps || [];

        // Fetch related data separately (clean lookups scoped to business)
        const shiftIds = filteredSwaps.map((s: any) => s.shift_id).filter(Boolean) as string[];
        const targetShiftIds = filteredSwaps.map((s: any) => s.target_shift_id).filter(Boolean) as string[];
        const requesterIds = filteredSwaps.map((s: any) => s.requester_id).filter(Boolean) as string[];
        const targetEmpIds = filteredSwaps.map((s: any) => s.target_employee_id).filter(Boolean) as string[];

        // Fetch all related shifts
        const shifts = new Map();
        const allShiftIds = [...new Set([...shiftIds, ...targetShiftIds])];
        if (allShiftIds.length > 0) {
            const { data: fetchedShifts } = await adminDb
                .from('Shift')
                .select('*')
                .eq('business_id', authUser.business_id)
                .in('shift_id', allShiftIds);
            (fetchedShifts || []).forEach((s: any) => shifts.set(s.shift_id, s));
        }

        // Fetch employees (requesters and targets) with names and role titles
        const employees = new Map();
        const allEmpIds = [...new Set([...requesterIds, ...targetEmpIds])];
        if (allEmpIds.length > 0) {
            const { data: fetchedEmps } = await adminDb
                .from('Employee')
                .select('employee_id, first_name, last_name, user_id, role_title')
                .eq('business_id', authUser.business_id)
                .in('employee_id', allEmpIds);
            (fetchedEmps || []).forEach((e: any) => employees.set(e.employee_id, e));
        }

        // 5.7 — a pending request whose shift has already started can never be
        // acted on. Expire it here, lazily, so it stops showing as claimable or
        // awaiting approval; nothing else ever moved these on.
        const nowLocal = businessNow(await getBusinessTimezone(authUser.business_id));
        const staleIds = filteredSwaps
            .filter((swap: any) => isSwapStale(swap, [shifts.get(swap.shift_id), shifts.get(swap.target_shift_id)], nowLocal))
            .map((swap: any) => swap.request_id as string);

        if (staleIds.length > 0) {
            const { error: expireError } = await adminDb
                .from('ShiftSwapRequest')
                .update({ status: 'expired', updated_at: new Date().toISOString() })
                .eq('business_id', authUser.business_id)
                .in('status', [...ACTIVE_SWAP_STATUSES])
                .in('request_id', staleIds);
            if (expireError) console.error('[swaps] Could not expire stale requests:', expireError.message);
        }
        const staleSet = new Set(staleIds);

        // Enrich swap data with related objects
        const enrichedSwaps = filteredSwaps.map((swap: any) => ({
            ...swap,
            // Shown as expired even if the write above failed.
            status: staleSet.has(swap.request_id) ? 'expired' : swap.status,
            Shift: shifts.get(swap.shift_id) || null,
            TargetShift: shifts.get(swap.target_shift_id) || null,
            Requester: employees.get(swap.requester_id) || null,
            TargetEmployee: employees.get(swap.target_employee_id) || null,
        }));

        // Unified visibility logic: Show personal requests OR pooled shifts OR pending approvals for management.
        // The Approvals page asks for ?scope=approvals: managers and owners then get the
        // business's full history, so its Approved / Rejected filters are not always empty.
        const isManagerOrOwner =
            authUser.role === 'manager' ||
            authUser.role === 'owner' ||
            (authUser.role === 'custom' && hasAccess(authUser.permissions, 'roster', 'read'));
        const approvalsHistory = isManagerOrOwner && new URL(request.url).searchParams.get('scope') === 'approvals';
        const finalSwaps = enrichedSwaps.filter((swap: any) => {
            const employeeId = authUser.employee_id;

            const isPersonal = employeeId && (swap.requester_id === employeeId || swap.target_employee_id === employeeId);
            const isPool = !swap.target_employee_id && swap.status === 'pending_acceptance';
            const isPendingApprovalForManagement = isManagerOrOwner && swap.status === 'pending_approval';

            return approvalsHistory || isPersonal || isPool || isPendingApprovalForManagement;
        });

        return successResponse(finalSwaps);
    } catch (err) {
        console.error('List swaps error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * POST /api/shifts/swaps
 * 
 * Initiate a shift swap, transfer, or drop to pool
 * Access: Employee, Manager, Owner
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requirePermission('shifts', 'write', 'employee', 'manager', 'owner');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json();
        const validationError = validateRequiredFields(body, ['shift_id']);
        if (validationError) return errorResponse(validationError, 400);

        const { shift_id, target_employee_id, target_shift_id, pool_type } = body;
        const employeeId = authUser.employee_id;

        // Only the person rostered on a shift may offer it — for EVERY role.
        // This used to be enforced for role === 'employee' only, so a custom
        // role or supervisor (or a manager) could pool a colleague's shift or
        // hand it to someone else, with the request filed under the
        // colleague's name. Nothing in the app offers a shift on someone
        // else's behalf (the swap dialog lives on My Shifts only), so owners
        // and managers follow the same rule; reassigning is done on the roster.
        if (!employeeId) {
            return errorResponse('You do not have an employee profile linked to your account.', 403);
        }

        const adminDb = createAdminClient();

        // 1. Verify ownership of the shift
        const { data: shift, error: shiftError } = await adminDb
            .from('Shift')
            .select('*')
            .eq('shift_id', shift_id)
            .eq('business_id', authUser.business_id)
            .single();

        if (shiftError || !shift) {
            console.error('Shift query error:', shiftError);
            return errorResponse('Shift not found or access denied.', 404);
        }

        // --- TIME VALIDATION ---
        // Business wall-clock time (ROSTER_AUDIT §6). `new Date(start_time)`
        // read the stored local time as UTC on the server — ten hours off for
        // an Australian business, so a shift could be offered after it began.
        const nowLocal = businessNow(await getBusinessTimezone(authUser.business_id));
        const timingError = offerTimingError(shift, nowLocal);
        if (timingError) return errorResponse(timingError, 400);

        // Only a published shift can change hands: a draft is still being
        // planned, and nobody has been told about it.
        if (shift.shift_status && shift.shift_status !== 'published') {
            return errorResponse('Only published shifts can be swapped or transferred.', 400);
        }
        // -----------------------

        if (shift.employee_id !== employeeId) {
            return errorResponse('You can only offer your own shifts.', 403);
        }

        let targetEmployeeUser: { user_id: string | null; first_name: string | null } | null = null;

        if (target_employee_id) {
            const { data: targetEmployee } = await adminDb
                .from('Employee')
                .select('user_id, employee_id, first_name, last_name, status')
                .eq('employee_id', target_employee_id)
                .eq('business_id', authUser.business_id)
                .single();

            if (!targetEmployee) return errorResponse('Target employee not found.', 404);
            // 5.7 — an inactive colleague can never accept.
            if (targetEmployee.status && targetEmployee.status !== 'active') {
                return errorResponse('That colleague is no longer active.', 400);
            }
            if (target_employee_id === employeeId) {
                return errorResponse('You cannot offer a shift to yourself.', 400);
            }
            targetEmployeeUser = { user_id: targetEmployee.user_id, first_name: targetEmployee.first_name };
        }

        // 1b. Prevent duplicate active requests. Either shift may already be
        // part of another request, as the offered shift OR as a swap target
        // (5.7) — approving both would move the same shift twice.
        const involved = [shift_id, target_shift_id].filter(Boolean) as string[];
        const idList = involved.map(id => String(id).replace(/[^A-Za-z0-9-]/g, '')).join(',');
        const { data: existingRequest } = await adminDb
            .from('ShiftSwapRequest')
            .select('request_id')
            .eq('business_id', authUser.business_id)
            .in('status', [...ACTIVE_SWAP_STATUSES])
            .or(`shift_id.in.(${idList}),target_shift_id.in.(${idList})`)
            .limit(1)
            .maybeSingle();

        if (existingRequest) {
            return errorResponse('This shift already has an active swap or transfer request.', 409);
        }

        // --- SWAP-SPECIFIC VALIDATIONS ---
        if (target_shift_id) {
            if (!target_employee_id) {
                return errorResponse('A target employee must be specified for a two-way swap.', 400);
            }

            // Verify target shift belongs to target employee and this business
            const { data: targetShift, error: targetShiftError } = await adminDb
                .from('Shift')
                .select('*')
                .eq('shift_id', target_shift_id)
                .eq('employee_id', target_employee_id)
                .eq('business_id', authUser.business_id)
                .single();

            if (targetShiftError || !targetShift) {
                return errorResponse('The shift you are trying to swap with was not found for this colleague.', 400);
            }

            // 5.7 — the shift being taken must itself be published and still
            // far enough ahead.
            if (targetShift.shift_status && targetShift.shift_status !== 'published') {
                return errorResponse('Only published shifts can be swapped.', 400);
            }
            const targetTimingError = offerTimingError(targetShift, nowLocal);
            if (targetTimingError) {
                return errorResponse(`Your colleague's shift: ${targetTimingError.charAt(0).toLowerCase()}${targetTimingError.slice(1)}`, 400);
            }

            // Prevent identical shift swap
            if (shift.start_time === targetShift.start_time && shift.end_time === targetShift.end_time) {
                return errorResponse('These shifts have identical times. Swapping is redundant.', 400);
            }

            // The requester takes the colleague's shift: overlap (excluding the
            // shift they give away) and approved leave (5.7).
            const requesterProblem = await receiverProblem(
                adminDb, authUser.business_id, employeeId, targetShift,
                { exclude: [shift_id], who: 'You' }
            );
            if (requesterProblem) {
                return errorResponse(
                    requesterProblem.startsWith('You already') ? 'The shift you are taking conflicts with your other existing shifts.' : requesterProblem,
                    400
                );
            }
        }

        // The colleague takes the offered shift (a swap or a direct transfer).
        if (target_employee_id) {
            const colleagueProblem = await receiverProblem(
                adminDb, authUser.business_id, target_employee_id, shift,
                { exclude: [target_shift_id], who: targetEmployeeUser?.first_name || 'Your colleague' }
            );
            if (colleagueProblem) return errorResponse(colleagueProblem, 400);
        }
        // ---------------------------------

        // 2. Create the request
        const { data: swapRequest, error: swapError } = await adminDb
            .from('ShiftSwapRequest')
            .insert({
                business_id: authUser.business_id,
                requester_id: employeeId,
                shift_id,
                target_employee_id: target_employee_id || null,
                target_shift_id: target_shift_id || null,
                status: 'pending_acceptance',
                manager_note: !target_employee_id ? (pool_type || 'transfer') : null
            })
            .select()
            .single();

        if (swapError) return errorResponse(swapError.message, 400);

        // --- DISPATCH NOTIFICATIONS ---
        try {
            if (target_employee_id) {
                // Direct request
                if (targetEmployeeUser?.user_id) {
                    await createNotification({
                        business_id: authUser.business_id,
                        user_ids: [targetEmployeeUser.user_id],
                        actor_id: authUser.user_id,
                        type: 'SHIFT_SWAP_REQUESTED',
                        title: target_shift_id ? 'Shift Swap Request' : 'Shift Transfer Request',
                        message: target_shift_id 
                            ? `${authUser.first_name || 'Someone'} offered to swap shifts with you.` 
                            : `${authUser.first_name || 'Someone'} offered to give you their shift.`,
                        entity_id: swapRequest.request_id,
                        entity_type: 'shift_swap_request'
                    });
                }
            } else {
                // Pool request: Find all available employees and notify them
                // 1. Find employees in this business who DON'T have an overlapping shift
                const { data: busyEmps } = await adminDb
                    .from('Shift')
                    .select('employee_id')
                    .eq('business_id', authUser.business_id)
                    // Published only — the same rule receiverProblem applies
                    // when someone claims it.
                    .eq('shift_status', 'published')
                    .lt('start_time', shift.end_time)
                    .gt('end_time', shift.start_time);
                
                const busyList = Array.isArray(busyEmps) ? busyEmps : [];
                const busyIds = new Set(busyList.map((s: any) => s.employee_id));
                
                // 2. Get all active employees who are not the requester
                const { data: allEmps } = await adminDb
                    .from('Employee')
                    .select('user_id, employee_id')
                    .eq('business_id', authUser.business_id)
                    .eq('status', 'active')
                    .neq('employee_id', employeeId);
                
                const allList = Array.isArray(allEmps) ? allEmps : [];
                const eligibleUserIds = allList
                    .filter((e: { employee_id: string; user_id: string | null }) => !busyIds.has(e.employee_id) && e.user_id)
                    .map((e: { user_id: string | null }) => e.user_id as string);
                
                if (eligibleUserIds.length > 0) {
                    await createNotification({
                        business_id: authUser.business_id,
                        user_ids: eligibleUserIds,
                        actor_id: authUser.user_id,
                        type: 'SHIFT_POOL_AVAILABLE',
                        title: 'New Shift in Pool',
                        message: `A new shift is available for ${pool_type === 'swap' ? 'Swap' : 'Transfer'} in the pool. Claim it now!`,
                        entity_id: swapRequest.request_id,
                        entity_type: 'shift_swap_request'
                    });
                }
            }
        } catch (e) {
            console.error('Notification dispatch failed:', e);
        }

        return successResponse(swapRequest, 'Swap request created successfully', 201);
    } catch (err) {
        if (err instanceof LeaveConflictCheckError) return errorResponse(ROSTER_CHECK_FAILED_MESSAGE, 503);
        console.error('Create swap error:', err);
        return errorResponse('Internal server error', 500);
    }
}
