"use client";

import { Suspense } from "react";
import { ComplianceHub } from "@/components/compliance/compliance-hub";

export default function ManagerCompliancePage() {
    return (
        <Suspense fallback={null}>
            <ComplianceHub role="manager" />
        </Suspense>
    );
}
