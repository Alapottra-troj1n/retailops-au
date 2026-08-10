"use client";

import { VisitorLogView } from "@/components/visitor/visitor-log-view";

/**
 * Employees sign visitors in at the door, so they get the same register —
 * minus the owner-only Void action and the voided-records filter, both of
 * which the shared view gates on `role`.
 */
export default function EmployeeVisitorLogPage() {
    return <VisitorLogView role="employee" />;
}
