"use client";

import { useQuery } from "@tanstack/react-query";
import { apiGet } from "@/lib/api-client";

/**
 * How many staff sales entries are waiting for the owner to approve (054).
 * Drives the badge on Sales in the menu and the count on the Waiting tab.
 *
 * Owner only — approving is the owner's job — so anyone else gets 0 without a
 * request. Under the "sales-approvals" key, so approving or rejecting (which
 * invalidates that key) updates the badge at once; otherwise it checks every
 * minute and when the window regains focus.
 */
export function usePendingSalesApprovals(role: string | null | undefined): number {
    const { data } = useQuery({
        queryKey: ["sales-approvals", "count"],
        queryFn: () => apiGet<{ count?: number }>("/sales/approvals?count=1"),
        enabled: role === "owner",
        staleTime: 30_000,
        refetchInterval: 60_000,
        refetchOnWindowFocus: true,
    });
    return role === "owner" ? data?.count ?? 0 : 0;
}

/** "9+" past nine, so the badge stays a small circle. */
export function badgeLabel(count: number): string {
    return count > 9 ? "9+" : String(count);
}
