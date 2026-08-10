"use client";

import { VisitorLogView } from "@/components/visitor/visitor-log-view";

/**
 * All three roles share one implementation. The views differ only in the role
 * and the owner-only Void action, which the component takes as a prop — the
 * same approach ComplianceHub and ApprovalsHub use.
 */
export default function OwnerVisitorLogPage() {
    return <VisitorLogView role="owner" />;
}
