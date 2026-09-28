"use client";

/**
 * Team profile "Shifts" tab for managers and supervisors.
 *
 * This used to be its own list: every shift the person ever had in one
 * request (/api/shift?employee_id=…), drafts included with no way to tell
 * them apart, and a status line reading `shift.status` — a column that doesn't
 * exist — so every row said "(undefined)" (ROSTER_AUDIT 9.8). It now renders
 * the owner profile's component: the same /api/employees/[id]/roster periods
 * (week / fortnight / month), a published / draft chip and attendance per
 * shift, and live refresh when shifts, clock-ins or tasks change.
 */
import { EmployeeShifts as EmployeeRosterPeriods } from "@/app/owner/employees/[id]/components/employee-shifts";

export function EmployeeShifts({ employeeId }: { employeeId: string }) {
    return <EmployeeRosterPeriods employeeId={employeeId} rosterHref="/manager/roster" />;
}
