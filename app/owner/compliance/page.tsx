"use client";

import { Suspense } from "react";
import { ComplianceHub } from "@/components/compliance/compliance-hub";

/**
 * Suspense boundary: ComplianceHub calls useSearchParams() to read ?tab=,
 * which opts the subtree into client rendering and needs a boundary above it.
 */
export default function OwnerCompliancePage() {
    return (
        <Suspense fallback={null}>
            <ComplianceHub role="owner" />
        </Suspense>
    );
}
