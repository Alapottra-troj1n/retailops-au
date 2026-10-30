import { createAdminClient } from '@/lib/supabase/admin';
import { createNotification } from '@/lib/notifications';
import { getBusinessTimezone } from '@/lib/auth';
import { EventType } from '@/types/database';

/**
 * Sends notifications to owner and (optionally) managers when an employee clocks in/out
 * or starts/ends a break
 * 
 * @param employeeId - The employee who clocked in/out
 * @param eventType - The attendance event (CLOCK_IN, CLOCK_OUT, etc.)
 * @param timestamp - When the event occurred
 * @param businessId - The business this employee belongs to
 * @param deviceInfo - Optional device info (e.g., "Kiosk", "Mobile")
 * @param isManualAdminAction - If true, skip ALL notifications (admin/owner manually clocked out the employee)
 */
export async function notifyAttendanceEvent(
  employeeId: string,
  eventType: EventType,
  timestamp: string,
  businessId: string,
  deviceInfo?: string | null,
  isManualAdminAction?: boolean
) {
  // If this is a manual admin/owner clock action, suppress all notifications
  if (isManualAdminAction) {
    return;
  }

  const EVENT_LABELS: Record<EventType, string> = {
    CLOCK_IN: 'clocked in',
    CLOCK_OUT: 'clocked out',
    BREAK_START: 'started a break',
    BREAK_END: 'ended a break',
  };
  const eventLabel = EVENT_LABELS[eventType];
  if (!eventLabel) {
    return;
  }

  try {
    const supabase = createAdminClient();

    // 1. Fetch employee details
    const { data: employee, error: empError } = await supabase
      .from('Employee')
      .select('employee_id, first_name, last_name, role_title, business_id')
      .eq('employee_id', employeeId)
      .single();

    if (empError || !employee) {
      console.error(`[Attendance Notifications] Employee not found: ${employeeId}`, empError);
      return;
    }

    // 2. Fetch the business setting: should managers get attendance notifications?
    const { data: business } = await supabase
      .from('Business')
      .select('notify_managers_attendance')
      .eq('business_id', businessId)
      .single();

    const notifyManagers = business?.notify_managers_attendance ?? false;

    // 3. Fetch recipients based on settings:
    //    - Always include owners.
    //    - Include managers/supervisors only if they have explicitly enabled (is_enabled = true) preferences for ATTENDANCE_CLOCK_EVENT AND global notifyManagers is true.
    const { data: owners, error: ownerError } = await supabase
      .from('User')
      .select('user_id')
      .eq('business_id', businessId)
      .eq('role', 'owner');

    if (ownerError) {
      console.error(`[Attendance Notifications] Failed to fetch owners`, ownerError);
      return;
    }

    let managerIds: string[] = [];
    if (notifyManagers) {
      const { data: managers, error: managerError } = await supabase
        .from('User')
        .select('user_id')
        .eq('business_id', businessId)
        .in('role', ['manager', 'supervisor']);

      if (managerError) {
        console.warn(`[Attendance Notifications] Failed to fetch managers/supervisors`, managerError);
      } else if (managers) {
        managerIds = managers.map((m: { user_id: string }) => m.user_id);
      }
    }

    const ownerIds = owners?.map((o: { user_id: string }) => o.user_id) || [];
    const recipientUserIds = Array.from(new Set([...ownerIds, ...managerIds]));

    if (recipientUserIds.length === 0) {
      console.warn(`[Attendance Notifications] No recipients found for business ${businessId}`);
      return;
    }

    // 4. Get timezone
    const tz = await getBusinessTimezone(businessId);

    // 5. Format timestamp using business timezone
    const eventDate = new Date(timestamp);
    const timeStr = eventDate.toLocaleTimeString('en-AU', {
      timeZone: tz,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    });
    const dateStr = eventDate.toLocaleDateString('en-AU', { timeZone: tz });

    // 6. Build detailed message
    const employeeName = `${employee.first_name || ''} ${employee.last_name || ''}`.trim();
    const roleInfo = employee.role_title ? ` | ${employee.role_title}` : '';
    const deviceMsg = deviceInfo ? ` (${deviceInfo})` : '';

    const title = `Employee ${eventLabel.toUpperCase()}`;
    const message = `${employee.employee_id} | ${employeeName}${roleInfo} ${eventLabel} at ${timeStr} on ${dateStr}${deviceMsg}`;

    // 7. Create notification with explicit link_url instead of entity_id
    // This avoids UUID parsing errors if entity_id in the DB is strictly a UUID column.
    await createNotification({
      business_id: businessId,
      user_ids: recipientUserIds,
      actor_id: null,
      type: 'ATTENDANCE_CLOCK_EVENT',
      title,
      message,
      entity_id: null,
      entity_type: 'attendance',
      link_url: `/attendance?employee_id=${employeeId}`,
      supabaseClient: supabase
    });


  } catch (err) {
    console.error('[Attendance Notifications] Unexpected error:', err);
  }
}
