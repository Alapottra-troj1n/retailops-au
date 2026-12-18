import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { createNotification } from '@/lib/notifications';
import { createBusinessTimestamp } from '@/lib/timezone-utils';
import { businessNow, normalizeLocalTimestamp } from '@/lib/business-time';
import { assertCronRequest } from '@/lib/cron-auth';
import { dispatchDueMessages } from '@/lib/staff-messages';
import { sendTaskReminders } from '@/lib/task-reminders';
import { sendSharedTaskReminders } from '@/lib/scheduled-task-reminders';
import { resyncTemplateShifts } from '@/lib/checklist-engine';
import { sendSalesEntryReminders } from '@/lib/sales-entry-server';
import { sendTrainingReminders } from '@/lib/training-reminders';
import { sweepForgottenClockOuts } from '@/lib/forgotten-clock-out';

/** A stored business-local timestamp as a UTC ISO instant, using its own date part. */
function localToUtc(value: string, tz: string): string {
    const local = normalizeLocalTimestamp(value);
    return createBusinessTimestamp(local.slice(0, 10), local.slice(11, 16), tz);
}

/**
 * Was this reminder already sent for this occurrence of the shift?
 *
 * Same type, same shift, same recipient, and sent in the last hour before
 * the moment it is about (the cron sends it ~5 minutes before). A reminder
 * for the shift's OLD time, or to its PREVIOUS holder, does not count.
 */
async function alreadyReminded(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    supabase: any,
    type: 'SHIFT_CLOCK_IN_REMINDER' | 'SHIFT_CLOCK_OUT_REMINDER',
    shiftId: string,
    userId: string,
    momentUtc: string
): Promise<boolean> {
    const since = new Date(new Date(momentUtc).getTime() - 60 * 60 * 1000).toISOString();
    const { data } = await supabase
        .from('notifications')
        .select('id')
        .eq('type', type)
        .eq('entity_id', shiftId)
        .eq('user_id', userId)
        .gte('created_at', since)
        .limit(1)
        .maybeSingle();
    return !!data;
}

async function handleReminders(request: NextRequest) {
    const unauthorized = assertCronRequest(request);
    if (unauthorized) return unauthorized;

    try {
        const supabase = createAdminClient();
        const now = new Date();

        // Scheduled staff messages ride on this 5-minute tick (migration 045),
        // so they need no pg_cron job of their own. Isolated: a failure here
        // must not stop the clock-in/out reminders below.
        let staffMessages: { sent: number; failed: number } | { error: string } = { sent: 0, failed: 0 };
        try {
            staffMessages = await dispatchDueMessages(supabase, now);
        } catch (msgErr) {
            console.error('[shift-reminders] Scheduled staff messages failed:', msgErr);
            staffMessages = { error: msgErr instanceof Error ? msgErr.message : String(msgErr) };
        }

        // Repeat reminders for unfinished tasks on shifts under way
        // (migration 049, lib/task-reminders.ts). Isolated like the staff
        // messages above: a failure here must not stop clock-in/out reminders.
        let taskReminders: { sent: number; checked: number } | { error: string } = { sent: 0, checked: 0 };
        try {
            taskReminders = await sendTaskReminders(supabase, createNotification, now);
        } catch (taskErr) {
            console.error('[shift-reminders] Task reminders failed:', taskErr);
            taskReminders = { error: taskErr instanceof Error ? taskErr.message : String(taskErr) };
        }

        // Shared timed checks (migration 069, lib/scheduled-task-reminders.ts):
        // everyone on shift every N minutes from the due time until done, one
        // overdue alert to the owner and managers, one at the end of the day.
        // Isolated like the others.
        let sharedChecks: { staff: number; overdue: number; final: number; monthly: number } | { error: string } = { staff: 0, overdue: 0, final: 0, monthly: 0 };
        try {
            // A monthly task that just went overdue is carried onto upcoming shifts.
            sharedChecks = await sendSharedTaskReminders(supabase, createNotification, now,
                (businessId, templateId) => resyncTemplateShifts([templateId], businessId, supabase).then(() => undefined));
        } catch (sharedErr) {
            console.error('[shift-reminders] Shared check reminders failed:', sharedErr);
            sharedChecks = { error: sharedErr instanceof Error ? sharedErr.message : String(sharedErr) };
        }

        // "Enter your sales" push, 30 minutes before a shift with an
        // unsubmitted Sales Entry task ends (migration 051). Isolated likewise.
        let salesReminders: { sent: number } | { error: string } = { sent: 0 };
        try {
            salesReminders = await sendSalesEntryReminders(supabase, createNotification, now);
        } catch (salesErr) {
            console.error('[shift-reminders] Sales entry reminders failed:', salesErr);
            salesReminders = { error: salesErr instanceof Error ? salesErr.message : String(salesErr) };
        }

        // Overdue / refresher-due training and auto-assign packs (migration 055,
        // lib/training-reminders.ts). Acts once an hour in each business's
        // daytime; other ticks return at once. Isolated like the others.
        let trainingReminders: Awaited<ReturnType<typeof sendTrainingReminders>> | { error: string } = { businesses: 0, staff: 0, managers: 0, autoAssigned: 0 };
        try {
            trainingReminders = await sendTrainingReminders(supabase, now);
        } catch (trainingErr) {
            console.error('[shift-reminders] Training reminders failed:', trainingErr);
            trainingReminders = { error: trainingErr instanceof Error ? trainingErr.message : String(trainingErr) };
        }

        let forgottenClockOuts: { reminded: number; finalised: number } | { error: string } = { reminded: 0, finalised: 0 };

        // 1. Fetch all businesses to process them timezone-by-timezone
        const { data: businesses, error: bizError } = await supabase
            .from('Business')
            .select('business_id, timezone');

        if (bizError) throw bizError;
        if (!businesses || businesses.length === 0) {
            return successResponse({ notifiedClockIn: 0, notifiedClockOut: 0, staffMessages, taskReminders, sharedChecks, salesReminders, trainingReminders, forgottenClockOuts }, 'No businesses found');
        }

        let notifiedClockIn = 0;
        let notifiedClockOut = 0;

        for (const business of businesses) {
            const tz = business.timezone || 'Australia/Sydney';

            // Calculate shift start/end windows in local business timezone:
            // shifts starting/ending between now + 2 mins and now + 8 mins.
            const minTime = new Date(now.getTime() + 2 * 60 * 1000);
            const maxTime = new Date(now.getTime() + 8 * 60 * 1000);

            // Business wall-clock bounds, compared with the stored local times.
            const localRangeStart = businessNow(tz, minTime);
            const localRangeEnd = businessNow(tz, maxTime);

            // Fetch shifts starting in this local range
            const { data: startingShifts } = await supabase
                .from('Shift')
                .select(`
                    *,
                    Employee:employee_id (
                        employee_id,
                        user_id,
                        first_name,
                        last_name
                    )
                `)
                .eq('business_id', business.business_id)
                .eq('shift_status', 'published')
                .gte('start_time', localRangeStart)
                .lte('start_time', localRangeEnd);

            // Fetch shifts ending in this local range
            const { data: endingShifts } = await supabase
                .from('Shift')
                .select(`
                    *,
                    Employee:employee_id (
                        employee_id,
                        user_id,
                        first_name,
                        last_name
                    )
                `)
                .eq('business_id', business.business_id)
                .eq('shift_status', 'published')
                .gte('end_time', localRangeStart)
                .lte('end_time', localRangeEnd);

            // --- Process Clock In Reminders ---
            if (startingShifts && startingShifts.length > 0) {
                for (const shift of startingShifts) {
                    if (!shift.employee_id || !shift.Employee?.user_id) continue;

                    // Parse start time as local time and calculate absolute UTC boundaries
                    const startUtc = localToUtc(shift.start_time, tz);
                    const localStartTimeStr = normalizeLocalTimestamp(shift.start_time).slice(11, 16);

                    // Check duplicate — for THIS occurrence (5.9): same shift,
                    // same person, sent for this start time. Keyed on the shift
                    // alone, a shift reassigned to someone else or moved to
                    // another day never got a reminder again.
                    if (await alreadyReminded(supabase, 'SHIFT_CLOCK_IN_REMINDER', shift.shift_id, shift.Employee.user_id, startUtc)) continue;

                    // Check if already clocked in (4 hours before shift start to 15 minutes after)
                    const checkStart = new Date(new Date(startUtc).getTime() - 4 * 60 * 60 * 1000).toISOString();
                    const checkEnd = new Date(new Date(startUtc).getTime() + 15 * 60 * 1000).toISOString();

                    const { data: clockInLogs } = await supabase
                        .from('AttendanceLog')
                        .select('log_id')
                        .eq('employee_id', shift.employee_id)
                        .eq('event_type', 'CLOCK_IN')
                        .gte('timestamp', checkStart)
                        .lte('timestamp', checkEnd)
                        .limit(1);

                    if (clockInLogs && clockInLogs.length > 0) continue;

                    // Send reminder
                    await createNotification({
                        business_id: shift.business_id,
                        user_ids: [shift.Employee.user_id],
                        type: 'SHIFT_CLOCK_IN_REMINDER',
                        title: '⏰ Shift Starting Soon',
                        message: `Your shift starts in 5 minutes (at ${localStartTimeStr}). Remember to clock in!`,
                        entity_type: 'shift',
                        entity_id: shift.shift_id,
                        link_url: '/employee/shifts?tab=upcoming',
                        supabaseClient: supabase
                    });

                    notifiedClockIn++;
                }
            }

            // --- Process Clock Out Reminders ---
            if (endingShifts && endingShifts.length > 0) {
                for (const shift of endingShifts) {
                    if (!shift.employee_id || !shift.Employee?.user_id) continue;

                    // Parse start/end as local times and get absolute UTC boundaries.
                    // Each from its OWN stored date (5.8): building the end from
                    // `shift_date` put an overnight shift's 06:00 finish on the
                    // evening it started, before the clock-in, so the "has clocked
                    // in" window was empty and no clock-out reminder ever fired.
                    const localEndTimeStr = normalizeLocalTimestamp(shift.end_time).slice(11, 16);
                    const startUtc = localToUtc(shift.start_time, tz);
                    const endUtc = localToUtc(shift.end_time, tz);

                    // Check duplicate for this occurrence (5.9).
                    if (await alreadyReminded(supabase, 'SHIFT_CLOCK_OUT_REMINDER', shift.shift_id, shift.Employee.user_id, endUtc)) continue;

                    const checkStart = new Date(new Date(startUtc).getTime() - 4 * 60 * 60 * 1000).toISOString();

                    const { data: logs } = await supabase
                        .from('AttendanceLog')
                        .select('event_type')
                        .eq('employee_id', shift.employee_id)
                        .gte('timestamp', checkStart)
                        .lte('timestamp', endUtc)
                        .order('timestamp', { ascending: true });

                    const hasClockedIn = logs?.some(l => l.event_type === 'CLOCK_IN');
                    const hasClockedOut = logs?.some(l => l.event_type === 'CLOCK_OUT');

                    if (!hasClockedIn || hasClockedOut) continue;

                    // Send reminder
                    await createNotification({
                        business_id: shift.business_id,
                        user_ids: [shift.Employee.user_id],
                        type: 'SHIFT_CLOCK_OUT_REMINDER',
                        title: '⏰ Shift Ending Soon',
                        message: `Your shift ends in 5 minutes (at ${localEndTimeStr}). Remember to clock out!`,
                        entity_type: 'shift',
                        entity_id: shift.shift_id,
                        link_url: '/employee/shifts?tab=upcoming',
                        supabaseClient: supabase
                    });

                    notifiedClockOut++;
                }
            }
        }

        // Last, after the regular reminders. Shift ended but still clocked in: remind the person (15 min, 2 h), and
        // once the task window has closed, record the forgotten clock-out —
        // sales marked not submitted, owners and person told
        // (lib/forgotten-clock-out.ts). Isolated like the others.
        try {
            forgottenClockOuts = await sweepForgottenClockOuts(supabase, createNotification, now);
        } catch (forgotErr) {
            console.error('[shift-reminders] Forgotten clock-out sweep failed:', forgotErr);
            forgottenClockOuts = { error: forgotErr instanceof Error ? forgotErr.message : String(forgotErr) };
        }

        return successResponse({ notifiedClockIn, notifiedClockOut, staffMessages, taskReminders, sharedChecks, salesReminders, trainingReminders, forgottenClockOuts }, 'Reminders check complete');
    } catch (err: any) {
        console.error('[cron/shift-reminders] Error:', err);
        return errorResponse(err.message || 'Internal server error', 500);
    }
}

export async function GET(request: NextRequest) {
    return handleReminders(request);
}

export async function POST(request: NextRequest) {
    return handleReminders(request);
}
