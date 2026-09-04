import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireRole, getAuthUser } from '@/lib/auth';
import {
    successResponse,
    errorResponse,
    validateRequiredFields
} from '@/lib/api-helpers';
import { LeaveRequestInsert } from '@/types/database';
import { checkLeaveConflicts } from '@/lib/leave-logic';
import { storagePathFromReference } from '@/lib/storage';

/**
 * GET /api/leave
 * 
 * List leave requests
 * Access: Owner, Manager, Employee (own)
 */
export async function GET(request: NextRequest) {
    try {
        const authUser = await getAuthUser();
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { searchParams } = new URL(request.url);
        const employeeId = searchParams.get('employee_id');
        const status = searchParams.get('status');

        const supabase = await createClient();
        let query = supabase
            .from('LeaveRequest')
            .select('*, LeaveType(*), Employee(first_name, last_name)')
            .eq('business_id', authUser.business_id);

        // Security: Employees can only see their own leave
        if (authUser.role !== 'owner' && authUser.role !== 'manager') {
            query = query.eq('employee_id', authUser.employee_id);
        } else if (employeeId) {
            query = query.eq('employee_id', employeeId);
        }

        if (status) {
            query = query.eq('status', status);
        }

        const { data, error } = await query.order('created_at', { ascending: false });

        if (error) return errorResponse(error.message);
        return successResponse(data);
    } catch (err: any) {
        return errorResponse(err.message, 500);
    }
}

/**
 * POST /api/leave
 * 
 * Create a new leave request
 * Access: Owner, Manager, Employee
 * 
 * Body:
 * {
 *   "leave_type_id": "uuid",
 *   "start_date": "2026-12-01",
 *   "end_date": "2026-12-05",
 *   "total_hours": 38,
 *   "reason": "Family trip",
 *   "employee_id": "uuid" (optional, for admin use),
 *   "document_url": "url" (optional)
 * }
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await getAuthUser();
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json();
        const validationError = validateRequiredFields(body, ['leave_type_id', 'start_date', 'end_date', 'total_hours']);
        if (validationError) return errorResponse(validationError, 400);

        const { leave_type_id, start_date, end_date, total_hours, reason, employee_id, document_url } = body;

        // Security: Only owners/managers can request leave for others
        const targetEmployeeId = (authUser.role === 'owner' || authUser.role === 'manager')
            ? (employee_id || authUser.employee_id)
            : authUser.employee_id;

        // An owner has no Employee row of their own, so without employee_id
        // this used to reach the insert with a null employee and fail on the
        // constraint — an opaque database error for "who is this leave for?".
        if (!targetEmployeeId) {
            return errorResponse('employee_id is required', 400);
        }

        // The form checks these; the API did not, and it is the API that is
        // called from more than one form.
        const isDateKey = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
        if (!isDateKey(start_date) || !isDateKey(end_date)) {
            return errorResponse('Dates must be in YYYY-MM-DD format', 400);
        }
        if (end_date < start_date) {
            return errorResponse('End date cannot be before start date', 400);
        }
        const hours = Number(total_hours);
        if (!Number.isFinite(hours) || hours <= 0) {
            return errorResponse('Total hours must be greater than zero', 400);
        }

        const supabase = await createClient();

        // The leave type must be one of THIS business's, and if it requires a
        // document the request must carry one. That rule lived only in the
        // two request forms, so a request created any other way — or with a
        // type switched after the file was cleared — landed in the queue with
        // nothing to review and the reviewer had no way to tell.
        const { data: leaveType, error: typeError } = await supabase
            .from('LeaveType')
            .select('leave_type_id, requires_doc')
            .eq('leave_type_id', leave_type_id)
            .eq('business_id', authUser.business_id)
            .maybeSingle();

        if (typeError) {
            console.error('[leave] LeaveType lookup failed:', typeError.message);
            return errorResponse('Could not verify the leave type. Please try again.', 500);
        }
        if (!leaveType) {
            return errorResponse('Leave type not found', 400);
        }

        // Only a file uploaded through /api/upload/document is accepted. The
        // stored value is shown to a reviewer as "the document"; an arbitrary
        // URL there would be a link the reviewer is invited to click.
        let documentRef: string | null = null;
        if (document_url) {
            if (!storagePathFromReference('documents', String(document_url))) {
                return errorResponse('The supporting document must be uploaded through this app', 400);
            }
            documentRef = String(document_url);
        }
        if (leaveType.requires_doc && !documentRef) {
            return errorResponse('A supporting document is required for this leave type', 400);
        }

        // Check for conflicts
        const conflicts = await checkLeaveConflicts(authUser.business_id, targetEmployeeId, start_date, end_date);

        if (conflicts.length > 0) {
            return errorResponse(`Conflict detected: Employee already has ${conflicts.length} shift(s) rostered during this period.`, 409);
        }

        const leaveData: LeaveRequestInsert = {
            business_id: authUser.business_id,
            employee_id: targetEmployeeId,
            leave_type_id,
            start_date,
            end_date,
            total_hours: hours,
            status: 'pending',
            reason: reason || null,
            reviewed_by: null,
            reviewed_at: null,
            rejection_reason: null,
            document_url: documentRef
        };

        const { data, error } = await supabase
            .from('LeaveRequest')
            .insert(leaveData)
            .select()
            .single();

        if (error) return errorResponse(error.message);
        return successResponse(data, 'Leave request submitted successfully', 201);
    } catch (err: any) {
        return errorResponse(err.message, 500);
    }
}
