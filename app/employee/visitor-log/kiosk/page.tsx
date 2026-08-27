"use client";

import { VisitorKiosk } from "@/components/visitor/visitor-kiosk";

/**
 * Front-of-house visitor sign-in.
 *
 * Deliberately does NOT render DashboardLayout. The person using this screen is
 * a visitor, not staff — a sidebar would hand them the whole app, and the
 * register behind it lists every visitor that day by name and phone number.
 */
export default function EmployeeVisitorKioskPage() {
    return <VisitorKiosk role="employee" />;
}
