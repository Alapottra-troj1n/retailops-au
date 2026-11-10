import type { SupabaseClient } from '@supabase/supabase-js';
import type { AuthUser } from '@/lib/auth';
import { createNotification } from '@/lib/notifications';
import { actionFail, actionOk, type ActionResult } from '@/lib/action-result';

/**
 * Attendance changes — the rules, outside the routes: approving or rejecting
 * an edit request, correcting a clock entry, deleting one.
 *
 * Moved from app/api/attendance/requests/[id]/route.ts and
 * app/api/attendance/[id]/route.ts so the owner's WhatsApp
 * assistant applies corrections through exactly the same steps (see
 * lib/action-result.ts). Every query is scoped to the actor's business: the
 * route passes the session client, the assistant the admin client.
 * Caller has already been authorised for Attendance write.
 */
export async function decideAttendanceEditRequest(
    supabase: SupabaseClient,
    authUser: AuthUser,
    id: string,
    input: { status: 'approved' | 'rejected' | string; manager_note?: string | null }
): Promise<ActionResult<null>> {
    const { status, manager_note } = input;

    if (!['approved', 'rejected'].includes(status)) {
        return actionFail(400, 'Invalid status. Must be approved or rejected.');
    }

    // 1. Fetch the request
    const { data: editReq, error: fetchErr } = await supabase
        .from('AttendanceEditRequest')
        .select('*')
        .eq('request_id', id)
        .eq('business_id', authUser.business_id)
        .single();

    if (fetchErr || !editReq) return actionFail(404, 'Edit request not found.');

    if (editReq.status !== 'pending') {
        return actionFail(400, 'This request has already been processed.');
    }

    // An Attendance grant lets someone decide other people's corrections,
    // never their own.
    if (
        authUser.role !== 'owner' &&
        authUser.role !== 'manager' &&
        authUser.employee_id &&
        editReq.employee_id === authUser.employee_id
    ) {
        return actionFail(403, 'You cannot approve or reject your own edit request.');
    }

    // 2. Apply changes if approved
    if (status === 'approved') {
        // Handle Start Time Change (CLOCK_IN)
        if (editReq.requested_actual_start) {
            // If it's an edit of an existing log
            if (editReq.attendance_log_id) {
                const { error: updateInErr } = await supabase
                    .from('AttendanceLog')
                    .update({
                        timestamp: editReq.requested_actual_start,
                        override_by: authUser.user_id,
                        override_reason: `Approved Edit Request: ${editReq.reason}`,
                        updated_at: new Date().toISOString()
                    })
                    .eq('log_id', editReq.attendance_log_id)
                    .eq('business_id', authUser.business_id);
                
                if (updateInErr) console.error('Failed to update start log:', updateInErr);
            } else {
                // This case might be rare (requesting a start time without a log_id)
                // But if needed, we could insert a new CLOCK_IN here.
            }
        }

        // Handle End Time Change (CLOCK_OUT)
        if (editReq.requested_actual_end) {
            // Check if a CLOCK_OUT already exists for this session
            // Usually, if they missed it, they won't have a log_id for it.
            
            // If it's an edit of an existing log (e.g. they clocked out at wrong time)
            // We'd need to know WHICH log is the clock out. 
            // In our current simple model, let's look for the CLOCK_OUT log 
            // that follows the CLOCK_IN log (if any).
            
            // For simplicity, let's assume if they provide requested_actual_end, 
            // and there's no log_id or the log_id is for a CLOCK_IN, 
            // we should check if a CLOCK_OUT exists.
            
            const { data: existingOut } = await supabase
                .from('AttendanceLog')
                .select('log_id')
                .eq('business_id', authUser.business_id)
                .eq('employee_id', editReq.employee_id)
                .eq('event_type', 'CLOCK_OUT')
                .gte('timestamp', editReq.requested_actual_start || editReq.created_at.split('T')[0])
                .order('timestamp', { ascending: true })
                .limit(1)
                .maybeSingle();

            if (existingOut) {
                await supabase
                    .from('AttendanceLog')
                    .update({
                        timestamp: editReq.requested_actual_end,
                        override_by: authUser.user_id,
                        override_reason: `Approved Edit Request: ${editReq.reason}`,
                        updated_at: new Date().toISOString()
                    })
                    .eq('log_id', existingOut.log_id)
                    .eq('business_id', authUser.business_id);
            } else {
                // Insert new CLOCK_OUT
                await supabase
                    .from('AttendanceLog')
                    .insert({
                        business_id: editReq.business_id,
                        employee_id: editReq.employee_id,
                        event_type: 'CLOCK_OUT',
                        timestamp: editReq.requested_actual_end,
                        override_by: authUser.user_id,
                        override_reason: `Approved Edit Request (Missing Clock Out): ${editReq.reason}`,
                        device_info: 'Manager Approved Edit'
                    });
            }
        }
    }

    // 3. Update the request status
    const { error: finalError } = await supabase
        .from('AttendanceEditRequest')
        .update({
            status,
            manager_note,
            reviewed_by: authUser.user_id,
            reviewed_at: new Date().toISOString(),
            updated_at: new Date().toISOString()
        })
        .eq('request_id', id)
        .eq('business_id', authUser.business_id);

    if (finalError) return actionFail(400, finalError.message);

    // 4. Notify Employee
    try {
        const { data: employeeData } = await supabase
            .from('Employee')
            .select('user_id')
            .eq('employee_id', editReq.employee_id)
            .eq('business_id', authUser.business_id)
            .single();

        if (employeeData?.user_id) {
            await createNotification({
                business_id: authUser.business_id,
                user_ids: [employeeData.user_id],
                actor_id: authUser.user_id,
                type: 'ATTENDANCE_REQUESTED',
                title: `Attendance Edit ${status === 'approved' ? 'Approved' : 'Rejected'}`,
                message: `Your attendance edit request for ${new Date(editReq.requested_actual_start || editReq.created_at).toLocaleDateString()} was ${status}.`,
                entity_id: id,
                entity_type: 'attendance_edit_request'
            });
        }
    } catch (notifyErr) {
        console.error('Failed to notify employee of request status:', notifyErr);
    }

    return actionOk(null, `Request ${status === 'approved' ? 'approved and applied' : 'rejected'} successfully.`);
}

/**
 * Correct one clock entry (a manual override). Caller has already been
 * authorised for Attendance write; supervisors may only correct their own.
 */
export async function updateAttendanceLog(
    supabase: SupabaseClient,
    authUser: AuthUser,
    log_id: string,
    body: { timestamp?: string; event_type?: string; override_reason?: string | null }
): Promise<ActionResult> {
    const { timestamp, event_type, override_reason } = body;


    // 1. Verify existence and business_id
    const { data: existingLog, error: fetchError } = await supabase
        .from('AttendanceLog')
        .select('business_id, employee_id, timestamp')
        .eq('log_id', log_id)
        .single();

    if (fetchError || !existingLog) {
        return actionFail(404, 'Attendance record not found');
    }

    if (existingLog.business_id !== authUser.business_id) {
        return actionFail(403, 'Unauthorized access to this record');
    }

    // Supervisors can only edit their own attendance records
    if (authUser.role === 'supervisor' && existingLog.employee_id !== authUser.employee_id) {
        return actionFail(403, 'Forbidden. Supervisors can only edit their own attendance records.');
    }

    // 2. Prepare update data
    const updateData: any = {
        updated_at: new Date().toISOString(),
    };


    if (timestamp) {
        updateData.timestamp = timestamp;

    }
    if (event_type) updateData.event_type = event_type;
    if (override_reason) updateData.override_reason = override_reason;

    // Always track who performed the override (Foreign Key to auth.users)
    updateData.override_by = authUser.user_id;
    // 3. Perform update
    const { data: updatedLog, error: updateError } = await supabase
        .from('AttendanceLog')
        .update(updateData)
        .eq('log_id', log_id)
        .eq('business_id', authUser.business_id)
        .select()
        .single();

    if (updateError) {
        console.error('Failed to update attendance:', {
            error: updateError.message,
            code: updateError.code,
            log_id,
            updateData
        });
        return actionFail(400, updateError.message);
    }

    // Verify update was applied
    const { data: verification, error: verifyError } = await supabase
        .from('AttendanceLog')
        .select('*')
        .eq('log_id', log_id)
        .single();

    if (verifyError) {
        console.error('Failed to verify updated attendance:', verifyError);
    } else {

    }

    return actionOk(updatedLog, 'Attendance record updated successfully');
}

/** Delete one clock entry. Caller has already been authorised (Attendance, delete — owner). */
export async function deleteAttendanceLog(
    supabase: SupabaseClient,
    authUser: AuthUser,
    log_id: string
): Promise<ActionResult<null>> {
    // 1. Verify existence and business_id
    const { data: existingLog, error: fetchError } = await supabase
        .from('AttendanceLog')
        .select('business_id')
        .eq('log_id', log_id)
        .single();

    if (fetchError || !existingLog) {
        return actionFail(404, 'Attendance record not found');
    }

    if (existingLog.business_id !== authUser.business_id) {
        return actionFail(403, 'Unauthorized access to this record');
    }

    // 2. Perform delete
    const { error: deleteError } = await supabase
        .from('AttendanceLog')
        .delete()
        .eq('log_id', log_id)
        .eq('business_id', authUser.business_id);

    if (deleteError) return actionFail(400, deleteError.message);

    return actionOk(null, 'Attendance record deleted successfully');
}
