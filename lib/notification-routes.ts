import { NotificationType } from '@/lib/notifications';
import type { UserRole as DatabaseUserRole } from '@/types/database';

/**
 * The effective role a notification is being routed for.
 *
 * This was previously a local `UserRole` redeclaration that shadowed the real
 * one in types/database.ts and had already drifted — it was missing
 * 'supervisor'. Aliasing the canonical union instead means adding a role can
 * never silently skip this file again.
 *
 * Custom roles route through the /manager pages, which is where the shared
 * (non-owner) versions of these screens live.
 */
export type UserRole = DatabaseUserRole | 'employee';

/**
 * Determines the route to navigate to based on notification type, entity ID, and user role.
 * Centralizes all notification → route mappings for easy maintenance.
 * 
 * @param type - The notification type
 * @param entityId - The related entity (employee_id, shift_id, etc.)
 * @param userRole - The current user's role
 * @returns The route to navigate to, or null if no specific route defined
 */
export function getNotificationRoute(
  type: NotificationType,
  entityId: string | null,
  userRole: UserRole
): string | null {
  // Every branch below splits manager/owner from everyone-else, and
  // "everyone else" resolves to an /employee/* page. A custom role cannot open
  // those — /employee is gated to role === 'employee' — so it is routed to the
  // /manager variants, which are the shared non-owner versions of these screens.
  // If the role was not granted that module the middleware redirects them to
  // their landing page, which is the correct fail-closed outcome.
  if (userRole === 'custom') {
    userRole = 'manager';
  }

  // Attendance notifications
  if (type === 'ATTENDANCE_CLOCK_EVENT') {
    if (!entityId) return null;
    if (userRole === 'owner') {
      return `/owner/attendance?employee_id=${entityId}`;
    }
    if (userRole === 'manager') {
      return `/manager/attendance?employee_id=${entityId}`;
    }
    return null;
  }

  if (type === 'ATTENDANCE_REQUESTED') {
    if (userRole === 'manager' || userRole === 'owner') {
      return '/manager/approvals?tab=attendance_edits';
    }
    return '/employee/attendance';
  }

  // A swap/transfer waiting for a manager's decision: Approvals is the only
  // page that can act on pending_approval.
  if (type === 'SHIFT_SWAP_APPROVAL_NEEDED') {
    if (userRole === 'manager' || userRole === 'owner') {
      return '/manager/approvals?tab=swaps';
    }
    return null;
  }

  // Someone offered this person a shift (a swap or a direct transfer), or a
  // request of theirs moved on: their own My Shifts, where the Accept /
  // Decline buttons live. Approvals only acts on pending_approval, so sending
  // a manager or custom role there for an offer made TO them left them with
  // nothing to click. Owners and custom roles use /manager/shifts too (the
  // link resolver sends supervisors to their roster).
  if (type === 'SHIFT_SWAP_REQUESTED' || type === 'SHIFT_SWAP_ACCEPTED' ||
      type === 'SHIFT_SWAP_REJECTED' || type === 'SHIFT_SWAP_APPROVED') {
    if (userRole === 'manager' || userRole === 'owner') {
      return '/manager/shifts?tab=swaps';
    }
    return '/employee/shifts?tab=swaps';
  }

  // A shift left without anyone (leave, deactivation): the roster's Open
  // shifts row is where it gets reassigned.
  if (type === 'SHIFT_RELEASED') {
    if (userRole === 'owner') return '/owner/roster';
    if (userRole === 'manager') return '/manager/roster';
    return null;
  }

  // Shift transfer notifications
  if (type === 'SHIFT_TRANSFER_OFFERED' || type === 'SHIFT_TRANSFER_ACCEPTED' ||
      type === 'SHIFT_TRANSFER_APPROVED') {
    if (userRole === 'manager' || userRole === 'owner') {
      return '/manager/shifts?tab=transfers';
    }
    return '/employee/shifts?tab=transfers';
  }

  // Timesheet notifications
  if (type === 'TIMESHEET_SUBMITTED' || type === 'TIMESHEET_APPROVED' || 
      type === 'TIMESHEET_REJECTED') {
    if (userRole === 'manager' || userRole === 'owner') {
      return '/manager/timesheets';
    }
    return '/employee/timesheets';
  }

  // Shift published/updated/deleted notifications
  if (type === 'SHIFT_PUBLISHED' || type === 'SHIFT_UPDATED' || type === 'SHIFT_DELETED') {
    if (userRole === 'manager' || userRole === 'owner') {
      return '/manager/shifts';
    }
    return '/employee/shifts';
  }

  // A leave request lands on the Leave page, where it is decided; an outcome
  // lands on the employee's own Leave page. (The comment "Leave request
  // notifications" used to sit above the EMPLOYEE_JOINED block below — a
  // leftover from when this was planned and not built.)
  if (type === 'LEAVE_REQUESTED') {
    if (userRole === 'owner') return '/owner/leave';
    if (userRole === 'manager') return '/manager/leave';
    return null;
  }
  if (type === 'LEAVE_APPROVED' || type === 'LEAVE_REJECTED') {
    if (userRole === 'owner') return '/owner/leave';
    if (userRole === 'manager') return '/manager/leave';
    return '/employee/leave';
  }

  // New team member notifications
  if (type === 'EMPLOYEE_JOINED') {
    if (userRole === 'owner' || userRole === 'manager') {
      return '/manager/team';
    }
    return '/employee/dashboard';
  }

  // Broadcast notifications (links to dashboard)
  if (type === 'BROADCAST') {
    return '/dashboard';
  }

  // A staff message opens on the reader's dashboard, on top (the bell reads
  // ?message=<id> on any page). Used for the push link; in-app the bell opens it directly.
  if (type === 'STAFF_MESSAGE' && entityId) {
    return `/dashboard?message=${entityId}`;
  }

  if (type === 'SHIFT_POOL_AVAILABLE') {
    if (userRole === 'manager' || userRole === 'owner') return '/manager/shifts?tab=pool';
    return '/employee/shifts?tab=pool';
  }

  if (type === 'ORDER_CONFIRMED') {
    if (userRole === 'owner' || userRole === 'manager') {
      return '/manager/order-guide/reports';
    }
    return '/employee/orders';
  }

  if (type === 'CHECKLIST_TASK_NOT_DONE' || type === 'CHECKLIST_TASK_NA') {
    if (!entityId) return null;
    const parts = entityId.split(':');
    const shiftId = parts[0];
    if (userRole === 'owner') {
      return `/owner/attendance?shift_id=${shiftId}`;
    }
    if (userRole === 'manager') {
      return `/manager/attendance?shift_id=${shiftId}`;
    }
    return null;
  }

  if (type === 'SHIFT_CLOCK_IN_REMINDER' || type === 'SHIFT_CLOCK_OUT_REMINDER') {
    return '/employee/shifts?tab=upcoming';
  }

  // A submitted compliance log lands on the reports tab, where the readings,
  // photos and signatures are reviewed. Only owners and managers hold that page.
  if (type === 'COMPLIANCE_SUBMITTED') {
    if (userRole === 'owner') return '/owner/compliance?tab=reports';
    if (userRole === 'manager') return '/manager/compliance?tab=reports';
    return null;
  }

  // Training: staff open their own list; owners and managers the hub's
  // Progress tab. A manager's or supervisor's own training is the hub's
  // "My training" tab, so their own reminders land on the hub too.
  if (type === 'TRAINING_ASSIGNED' || type === 'TRAINING_DUE' || type === 'TRAINING_OVERDUE_SUMMARY') {
    if (userRole === 'owner') return '/owner/training';
    if (userRole === 'manager') return '/manager/training';
    if (userRole === 'supervisor') return '/supervisor/training';
    return '/employee/training';
  }

  // Sales Entry task: the person on the shift goes to their shift's tasks; a
  // variance takes the owner to the shift in Attendance, where the sales task
  // card shows who entered what and when.
  // A forgotten clock-out: owners correct the hours in Attendance; the person sees the shift.
  if (type === 'FORGOT_CLOCK_OUT' && (userRole === 'owner' || userRole === 'manager')) {
    return entityId ? `/${userRole}/attendance?shift_id=${entityId}` : `/${userRole}/attendance`;
  }
  if (type === 'SALES_ENTRY_REMINDER' || type === 'SALES_ENTRY_REQUIRED' || type === 'SALES_APPROVED' || type === 'SALES_REJECTED' || type === 'SHIFT_STILL_CLOCKED_IN' || type === 'FORGOT_CLOCK_OUT') {
    return entityId ? `/employee/shifts?shiftId=${entityId}` : '/employee/shifts';
  }
  // The owner lands on the Sales page with that entry open to approve or reject.
  if (type === 'SALES_VARIANCE' || type === 'SALES_SUBMITTED') {
    if (!entityId) return null;
    if (userRole === 'owner') return `/owner/sales?review=${entityId}`;
    if (userRole === 'manager') return `/manager/attendance?shift_id=${entityId}`;
    return null;
  }

  // Someone is now unavailable on a day: the roster is where that matters.
  if (type === 'AVAILABILITY_UNAVAILABLE') {
    if (userRole === 'owner') return '/owner/roster';
    if (userRole === 'manager') return '/manager/roster';
    return null;
  }

  return null;
}
