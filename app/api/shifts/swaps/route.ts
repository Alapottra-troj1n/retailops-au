import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getAuthUser } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse, validateRequiredFields } from '@/lib/api-helpers';
import { createNotification } from '@/lib/notifications';

/**
 * GET /api/shifts/swaps
 * 
 * List swap requests
 * Access: Owner, Manager, Employee (own + open pool)
 */
export async function GET(request: NextRequest) {
    try {
        const authUser = await getAuthUser();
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

        // Enrich swap data with related objects
        const enrichedSwaps = filteredSwaps.map((swap: any) => ({
            ...swap,
            Shift: shifts.get(swap.shift_id) || null,
            TargetShift: shifts.get(swap.target_shift_id) || null,
            Requester: employees.get(swap.requester_id) || null,
            TargetEmployee: employees.get(swap.target_employee_id) || null,
        }));

        // Unified visibility logic: Show personal requests OR pooled shifts OR pending approvals for management
        const finalSwaps = enrichedSwaps.filter((swap: any) => {
            const employeeId = authUser.employee_id;
            const isManagerOrOwner = authUser.role === 'manager' || authUser.role === 'owner';
            
            const isPersonal = employeeId && (swap.requester_id === employeeId || swap.target_employee_id === employeeId);
            const isPool = !swap.target_employee_id && swap.status === 'pending_acceptance';
            const isPendingApprovalForManagement = isManagerOrOwner && swap.status === 'pending_approval';
            
            return isPersonal || isPool || isPendingApprovalForManagement;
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

        if (!employeeId && authUser.role === 'employee') {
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
        const startTime = new Date(shift.start_time);
        const now = new Date();
        const twoHoursFromNow = new Date(now.getTime() + (2 * 60 * 60 * 1000));

        if (startTime <= now) {
            return errorResponse('Cannot swap a shift that has already started or passed.', 400);
        }

        if (startTime < twoHoursFromNow) {
            return errorResponse('Swap requests must be made at least 2 hours before the shift starts.', 400);
        }
        // -----------------------

        if (shift.employee_id !== employeeId && authUser.role === 'employee') {
            return errorResponse('You can only offer your own shifts.', 403);
        }

        // 1b. Prevent duplicate active requests for the same shift
        const { data: existingRequest } = await adminDb
            .from('ShiftSwapRequest')
            .select('request_id')
            .eq('shift_id', shift_id)
            .eq('business_id', authUser.business_id)
            .in('status', ['pending_acceptance', 'pending_approval'])
            .limit(1)
            .maybeSingle();

        if (existingRequest) {
            return errorResponse('This shift already has an active swap or transfer request.', 409);
        }

        let targetEmployeeUser: { user_id: string | null; first_name: string | null } | null = null;

        if (target_employee_id) {
            const { data: targetEmployee } = await adminDb
                .from('Employee')
                .select('user_id, employee_id, first_name, last_name')
                .eq('employee_id', target_employee_id)
                .eq('business_id', authUser.business_id)
                .single();

            if (!targetEmployee) return errorResponse('Target employee not found.', 404);
            targetEmployeeUser = { user_id: targetEmployee.user_id, first_name: targetEmployee.first_name };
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

            // Prevent identical shift swap
            if (shift.start_time === targetShift.start_time && shift.end_time === targetShift.end_time) {
                return errorResponse('These shifts have identical times. Swapping is redundant.', 400);
            }

            // Check if requester has a conflict with the new shift
            const { data: requesterConflictingShifts } = await adminDb
                .from('Shift')
                .select('shift_id')
                .eq('business_id', authUser.business_id)
                .eq('employee_id', employeeId || shift.employee_id)
                .neq('shift_id', shift_id) // Exclude the shift being given away
                .lt('start_time', targetShift.end_time)
                .gt('end_time', targetShift.start_time);

            if (requesterConflictingShifts && requesterConflictingShifts.length > 0) {
                return errorResponse('The shift you are taking conflicts with your other existing shifts.', 400);
            }

            // Check if target employee has a conflict with the offered shift
            const { data: targetConflictingShifts } = await adminDb
                .from('Shift')
                .select('shift_id')
                .eq('business_id', authUser.business_id)
                .eq('employee_id', target_employee_id)
                .neq('shift_id', target_shift_id) // Exclude the shift they are giving away
                .lt('start_time', shift.end_time)
                .gt('end_time', shift.start_time);

            if (targetConflictingShifts && targetConflictingShifts.length > 0) {
                return errorResponse('The shift your colleague is taking conflicts with their other existing shifts.', 400);
            }
        }
        // ---------------------------------

        // 2. Create the request
        const { data: swapRequest, error: swapError } = await adminDb
            .from('ShiftSwapRequest')
            .insert({
                business_id: authUser.business_id,
                requester_id: employeeId || shift.employee_id,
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
                    .neq('employee_id', employeeId || shift.employee_id);
                
                const allList = Array.isArray(allEmps) ? allEmps : [];
                const eligibleUserIds = allList
                    .filter((e: any) => !busyIds.has(e.employee_id) && e.user_id)
                    .map((e: any) => e.user_id as string);
                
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
        console.error('Create swap error:', err);
        return errorResponse('Internal server error', 500);
    }
}
