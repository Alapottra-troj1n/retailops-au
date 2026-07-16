import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { createNotification } from '@/lib/notifications';
import { getDateInTimezone, getTimeInTimezone, createBusinessTimestamp } from '@/lib/timezone-utils';

async function handleReminders(request: NextRequest) {
    // Validate cron secret
    const authHeader = request.headers.get('Authorization');
    const xCronSecret = request.headers.get('x-cron-secret');
    const secret = xCronSecret || (authHeader?.startsWith('Bearer ') ? authHeader.substring(7) : authHeader);
    
    if (process.env.CRON_SECRET && secret !== process.env.CRON_SECRET) {
        return errorResponse('Unauthorized', 401);
    }

    try {
        const supabase = createAdminClient();
        const now = new Date();

        // 1. Fetch all businesses to process them timezone-by-timezone
        const { data: businesses, error: bizError } = await supabase
            .from('Business')
            .select('business_id, timezone');

        if (bizError) throw bizError;
        if (!businesses || businesses.length === 0) {
            return successResponse({ notifiedClockIn: 0, notifiedClockOut: 0 }, 'No businesses found');
        }

        let notifiedClockIn = 0;
        let notifiedClockOut = 0;

        for (const business of businesses) {
            const tz = business.timezone || 'Australia/Sydney';

            // Calculate shift start/end windows in local business timezone:
            // shifts starting/ending between now + 2 mins and now + 8 mins.
            const minTime = new Date(now.getTime() + 2 * 60 * 1000);
            const maxTime = new Date(now.getTime() + 8 * 60 * 1000);

            const getLocalTimestampStr = (d: Date) => {
                const dateStr = getDateInTimezone(d.toISOString(), tz);
                const timeStr = getTimeInTimezone(d.toISOString(), tz);
                return `${dateStr}T${timeStr}:00`;
            };

            const localRangeStart = getLocalTimestampStr(minTime);
            const localRangeEnd = getLocalTimestampStr(maxTime);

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

                    // Check duplicate
                    const { data: existingNotif } = await supabase
                        .from('notifications')
                        .select('id')
                        .eq('type', 'SHIFT_CLOCK_IN_REMINDER')
                        .eq('entity_id', shift.shift_id)
                        .limit(1)
                        .maybeSingle();

                    if (existingNotif) continue;

                    // Parse start time as local time and calculate absolute UTC boundaries
                    const cleanDateStr = shift.shift_date.split('T')[0];
                    const timePart = shift.start_time.includes('T') ? shift.start_time.split('T')[1] : shift.start_time.split(' ')[1];
                    const localStartTimeStr = timePart.substring(0, 5);
                    const startUtc = createBusinessTimestamp(cleanDateStr, localStartTimeStr, tz);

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

                    // Check duplicate
                    const { data: existingNotif } = await supabase
                        .from('notifications')
                        .select('id')
                        .eq('type', 'SHIFT_CLOCK_OUT_REMINDER')
                        .eq('entity_id', shift.shift_id)
                        .limit(1)
                        .maybeSingle();

                    if (existingNotif) continue;

                    // Parse start/end as local times and get absolute UTC boundaries
                    const cleanDateStr = shift.shift_date.split('T')[0];
                    const startTimePart = shift.start_time.includes('T') ? shift.start_time.split('T')[1] : shift.start_time.split(' ')[1];
                    const endTimePart = shift.end_time.includes('T') ? shift.end_time.split('T')[1] : shift.end_time.split(' ')[1];
                    
                    const localStartTimeStr = startTimePart.substring(0, 5);
                    const localEndTimeStr = endTimePart.substring(0, 5);
                    
                    const startUtc = createBusinessTimestamp(cleanDateStr, localStartTimeStr, tz);
                    const endUtc = createBusinessTimestamp(cleanDateStr, localEndTimeStr, tz);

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

        return successResponse({ notifiedClockIn, notifiedClockOut }, 'Reminders check complete');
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
