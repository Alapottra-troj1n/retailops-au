"use client";

import { useQuery } from "@tanstack/react-query";
import { apiGet } from "@/lib/api-client";
import { useCanDecideSales } from "@/components/sales-entry/sales-approval-actions";

/**
 * How many staff sales entries are waiting for the owner to approve (054).
 * Drives the badge on Sales in the menu and the count on the Waiting tab.
 *
 * For whoever decides staff sales (the owner, or Sales "Full access" since
 * 2026-11-20); anyone else gets 0 without a request. Under the "sales-approvals" key, so approving or rejecting (which
 * invalidates that key) updates the badge at once; otherwise it checks every
 * minute and when the window regains focus.
 */
export function usePendingSalesApprovals(role: string | null | undefined): number {
    const canDecide = useCanDecideSales() || role === "owner";
    const { data } = useQuery({
        queryKey: ["sales-approvals", "count"],
        queryFn: () => apiGet<{ count?: number }>("/sales/approvals?count=1"),
        enabled: canDecide,
        staleTime: 30_000,
        refetchInterval: 60_000,
        refetchOnWindowFocus: true,
    });
    return canDecide ? data?.count ?? 0 : 0;
}

/** "9+" past nine, so the badge stays a small circle. */
export function badgeLabel(count: number): string {
    return count > 9 ? "9+" : String(count);
}
