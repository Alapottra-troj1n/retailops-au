import { NextRequest } from 'next/server';
import { afterResponse } from '@/lib/after-response';
import { createNotification } from '@/lib/notifications';
import { finaliseShiftOfOpenClockIn } from '@/lib/forgotten-clock-out';
import { createClient } from '@/lib/supabase/server';
import { getAuthUser, getBusinessTimezone } from '@/lib/auth';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { getNextAttendanceEvent, validateAttendanceTransition } from '@/lib/attendance-logic';
import { EventType } from '@/types/database';
import { notifyAttendanceEvent } from '@/lib/attendance-notifications';
import { groupAttendanceIntoSessions } from '@/lib/attendance-grouper';
import { getTodayRangeInTimezone, getDateInTimezone } from '@/lib/timezone-utils';
import { createAdminClient } from '@/lib/supabase/admin';
import { checklistBlockedMessage, getShiftChecklistProgress, validateClockOutChecklist, notifyChecklistStatus, validateClockOutOrdering } from '@/lib/checklist-engine';
import { validateClockOutSales, notifySalesEntryRequired, lockShiftSales } from '@/lib/sales-entry-server';
import { detectShiftHasOrdering, notifyOrderStatus } from '@/lib/order-guide-engine';

export async function GET(request: NextRequest) {
    try {
        const authUser = await getAuthUser();
        if (!authUser || !authUser.employee_id) {
            return errorResponse('Valid employee profile required.', 401);
        }

        const supabase = await createClient();

        // Get today's date range in the business timezone
        const timezone = await getBusinessTimezone(authUser.business_id);
        const { searchParams } = new URL(request.url);
        const from = searchParams.get('from');
        const to = searchParams.get('to');

        let query = supabase
            .from('AttendanceLog')
            .select('*, Employee:employee_id(first_name, last_name, role_title)')
            .eq('employee_id', authUser.employee_id)
            .eq('business_id', authUser.business_id);

        if (from || to) {
            if (from) query = query.gte('timestamp', `${from}T00:00:00Z`);
            if (to) query = query.lte('timestamp', `${to}T23:59:59Z`);
        } else {
            const { start, end } = getTodayRangeInTimezone(timezone);
            query = query.gte('timestamp', start).lte('timestamp', end);
        }

        const { data: logs, error } = await query.order('timestamp', { ascending: false });

        if (error) return errorResponse(error.message, 400);

        // Group logs into sessions
        const grouped = groupAttendanceIntoSessions(logs || [], timezone);
        
        // Flatten sessions for the employee
        const allSessions = grouped.flatMap(g => g.sessions.map(s => ({
            ...s,
            total_hours: (s.duration_minutes || 0) / 60
        })));

        // Also get the most recent log to determine current status
        const currentStatus = logs && logs.length > 0 ? logs[0].event_type : null;

        // Check if employee has a published shift on the specified date (or today) with ordering responsibilities
        let hasOrderingResponsibility = false;
        try {
            const todayStr = getDateInTimezone(new Date().toISOString(), timezone);
            const targetDate = searchParams.get('date') || todayStr;
            const cleanDate = targetDate.includes('T') ? targetDate.split('T')[0] : targetDate;
            const shiftIdOverride = searchParams.get('shift_id');

            if (shiftIdOverride) {
                // Directly check the specified shift without resolving by time
                hasOrderingResponsibility = await detectShiftHasOrdering(shiftIdOverride, supabase);
            } else {
                const { data: shifts } = await supabase
                    .from('Shift')
                    .select('shift_id, start_time, end_time')
                    .eq('employee_id', authUser.employee_id)
                    .or(`shift_date.eq.${cleanDate},shift_date.eq.${cleanDate}T00:00:00`)
                    .eq('shift_status', 'published');

                const { resolveActiveOrClosestShift } = await import('@/lib/shift-utils');
                const shift = resolveActiveOrClosestShift(shifts || [], timezone);

                if (shift) {
                    hasOrderingResponsibility = await detectShiftHasOrdering(shift.shift_id, supabase);
                }
            }
        } catch (err) {
            console.error('[My Attendance GET] Error checking ordering responsibility:', err);
        }

        return successResponse({
            logs,
            sessions: allSessions,
            current_status: currentStatus,
            has_ordering_responsibility: hasOrderingResponsibility,
        });
    } catch (err) {
        console.error('My attendance error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * POST /api/attendance/me
 * 
 * Employee self-service clock in/out (no kiosk device required)
 * Auto-determines next event type (CLOCK_IN → CLOCK_OUT → BREAK_START, etc.)
 * Access: Employee only
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await getAuthUser();
        if (!authUser || !authUser.employee_id) {
            return errorResponse('Valid employee profile required.', 401);
        }

        if (authUser.role !== 'employee') {
            return errorResponse('Only employees can use self-service clock in/out.', 403);
        }

        const supabase = await createClient();

        // Get the most recent log to determine next event
        const { data: lastLog } = await supabase
            .from('AttendanceLog')
            .select('event_type, timestamp')
            .eq('employee_id', authUser.employee_id)
            .order('timestamp', { ascending: false })
            .limit(1)
            .maybeSingle();

        // Get the business timezone
        const tz = await getBusinessTimezone(authUser.business_id);

        // Auto-determine next event type
        const now = new Date().toISOString();
        const nextEventType = getNextAttendanceEvent(
            lastLog as { event_type: EventType; timestamp: string } | null,
            now,
            tz
        );

        // Validate the transition
        const transitionError = validateAttendanceTransition(
            lastLog as { event_type: EventType; timestamp: string } | null,
            nextEventType,
            now
        );

        if (transitionError) {
            console.error('[CLOCK ME] Transition error:', transitionError);
            return errorResponse(`Cannot clock: ${transitionError}`, 400);
        }

        // The shift being clocked out of, so its sales entry can be locked once the log is written.
        let clockOutShiftId: string | null = null;

        // Checklist check for CLOCK_OUT
        if (nextEventType === 'CLOCK_OUT') {
            let targetDate = getDateInTimezone(now, tz);
            if (lastLog && lastLog.event_type !== 'CLOCK_OUT' && lastLog.timestamp) {
                targetDate = getDateInTimezone(lastLog.timestamp, tz);
            }
            
            const { data: shifts } = await supabase
                .from('Shift')
                .select('*')
                .eq('employee_id', authUser.employee_id)
                .eq('shift_date', targetDate)
                .eq('shift_status', 'published');

            // The shift they clocked IN for — not the one starting soonest
            // (lib/shift-utils.ts resolveClockOutShift: two shifts in a day).
            const { resolveClockOutShift } = await import('@/lib/shift-utils');
            const openClockIn = lastLog && lastLog.event_type !== 'CLOCK_OUT' ? lastLog.timestamp : null;
            const shift = resolveClockOutShift(shifts || [], tz, openClockIn);

            if (shift) {
                clockOutShiftId = shift.shift_id;
                // 0. Sales Entry task — its own pop-up, ahead of the generic
                //    checklist message (lib/sales-entry-server.ts). No skip.
                const salesGate = await validateClockOutSales(shift.shift_id, createAdminClient());
                if (salesGate.blocked) {
                    if (authUser.user_id) {
                        await afterResponse('sales entry required notification', () => notifySalesEntryRequired({ userId: authUser.user_id, businessId: authUser.business_id, shiftId: shift.shift_id, rejected: salesGate.rejected, rejectionReason: salesGate.rejectionReason }));
                    }
                    return errorResponse(salesGate.message, 422, {
                        blocked: true,
                        sales_required: true,
                        sales_rejected: salesGate.rejected,
                        rejection_reason: salesGate.rejectionReason,
                        shift_id: shift.shift_id,
                        pending_tasks: salesGate.pendingTasks,
                    });
                }

                // 1. Regular checklist
                const { blocked, pendingCount, pendingTasks } = await validateClockOutChecklist(shift.shift_id, supabase);
                if (blocked) {
                    // Send blocked notification
                    if (authUser.user_id) {
                        await afterResponse('checklist blocked notification', () => notifyChecklistStatus(
                            authUser.user_id,
                            authUser.business_id,
                            'CLOCK_OUT_BLOCKED',
                            shift.shift_type,
                            pendingCount,
                            shift.shift_id,
                            pendingTasks
                        ));
                    }

                    // Names the tasks left (a bare count let someone walk away
                    // with one undone, 2026-11-24). `details` reaches the client.
                    return errorResponse(
                        checklistBlockedMessage(pendingTasks, pendingCount),
                        422,
                        { blocked: true, pending_count: pendingCount, pending_tasks: pendingTasks, details: pendingTasks }
                    );
                }

                // 2. Ordering checklist
                const { blocked: orderBlocked, pendingCount: orderPendingCount, pendingCategories, systemError } = await validateClockOutOrdering(shift.shift_id, authUser.business_id, targetDate, supabase);
                if (orderBlocked) {
                    // A system fault is not something the employee can resolve by
                    // finishing tasks — say so plainly and point them at a manager,
                    // rather than reporting phantom outstanding work.
                    if (systemError) {
                        return errorResponse(
                            'Could not verify your ordering tasks right now, so clock-out is on hold. ' +
                            'Please ask a manager to record your clock-out manually.',
                            503,
                            { blocked: true, system_error: true }
                        );
                    }

                    if (authUser.user_id) {
                         await afterResponse('order clock out notification', () => notifyOrderStatus(
                            authUser.user_id,
                            authUser.business_id,
                            'clock_out',
                            { pendingCount: orderPendingCount, categories: pendingCategories, shiftId: shift.shift_id }
                        ));
                    }

                    return errorResponse(
                        `Incomplete Orders Checklist: Please complete your ordering tasks for today before clocking out. You have ${orderPendingCount} pending item(s) in category: ${pendingCategories.join(', ')}.`,
                        422,
                        { blocked: true, pending_count: orderPendingCount }
                    );
                }
            }
        }

        // Create the attendance log
        const { data: log, error: logError } = await supabase
            .from('AttendanceLog')
            .insert({
                business_id: authUser.business_id,
                employee_id: authUser.employee_id,
                event_type: nextEventType,
                device_info: 'Employee App',
                timestamp: now,
            })
            .select()
            .single();

        if (logError) {
            return errorResponse(logError.message, 400);
        }

        // Clocked out: the sales entry for that shift can no longer be changed.
        if (nextEventType === 'CLOCK_OUT' && clockOutShiftId) {
            await lockShiftSales(clockOutShiftId);
        }

        // A new clock-in while the last one was never closed: that shift's
        // clock-out was forgotten (lib/forgotten-clock-out.ts).
        if (nextEventType === 'CLOCK_IN' && lastLog && lastLog.event_type !== 'CLOCK_OUT' && lastLog.timestamp && authUser.employee_id) {
            const employeeId = authUser.employee_id;
            const openClockIn = { timestamp: lastLog.timestamp };
            await afterResponse('forgotten clock-out', () => finaliseShiftOfOpenClockIn(createAdminClient(), createNotification, {
                employeeId,
                businessId: authUser.business_id,
                employeeName: [authUser.first_name, authUser.last_name].filter(Boolean).join(' ') || 'A staff member',
                userId: authUser.user_id ?? null,
                openClockIn,
                tz,
            }));
        }

        // Notify managers/owners of the clock event
        // After the response: the app answers at once, and the push still goes out.
        const clockedEmployeeId = authUser.employee_id;
        if (clockedEmployeeId) await afterResponse('attendance notification', () => notifyAttendanceEvent(
            clockedEmployeeId,
            nextEventType,
            now,
            authUser.business_id,
            'Employee App'
        ));

        // --- CLOCK_IN: Checklist Reminder Notification ---
        // If the employee just clocked in and has a rostered shift with tasks, notify them.
        if (nextEventType === 'CLOCK_IN' && authUser.user_id) {
            await (async () => {
                try {
                    const tz = await getBusinessTimezone(authUser.business_id);
                    const today = getDateInTimezone(now, tz);
                    const { data: shifts } = await supabase
                        .from('Shift')
                        .select('*')
                        .eq('employee_id', authUser.employee_id)
                        .eq('shift_date', today)
                        .eq('shift_status', 'published');

                    const { resolveActiveOrClosestShift } = await import('@/lib/shift-utils');
                    const shift = resolveActiveOrClosestShift(shifts || [], tz);

                    if (shift) {
                        // 1. Regular checklist reminder
                        const { total } = await getShiftChecklistProgress(shift.shift_id, supabase);
                        if (total > 0) {
                            await notifyChecklistStatus(
                                authUser.user_id!,
                                authUser.business_id,
                                'CLOCK_IN_REMINDER',
                                shift.shift_type,
                                total,
                                shift.shift_id
                            );
                        }

                        // 2. Ordering checklist notification
                        const hasOrdering = await detectShiftHasOrdering(shift.shift_id, supabase);
                        if (hasOrdering) {
                            // Notify employee
                            await notifyOrderStatus(
                                authUser.user_id!,
                                authUser.business_id,
                                'clock_in',
                                { shiftId: shift.shift_id }
                            );
                        }
                    }
                } catch (err) {
                    console.error('[CLOCK ME] Failed to send checklist reminder notification:', err);
                }
            })();
        }

        return successResponse(
            { log, event_type: nextEventType },
            `Successfully ${nextEventType.replace('_', ' ').toLowerCase()}!`
        );
    } catch (err) {
        console.error('Employee clock error:', err);
        return errorResponse('Internal server error', 500);
    }
}
