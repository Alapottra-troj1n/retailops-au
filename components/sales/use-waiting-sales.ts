"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { apiGet } from "@/lib/api-client";
import type { ApprovalEntry, ApprovalsResponse } from "./sales-approvals";

/**
 * Staff Sales Entries not yet in the totals, by trading date: waiting for the
 * owner, or sent back for the employee to fix.
 *
 * The table, the calendar and the phone agenda show them on their own day so
 * the owner approves where they read the figures, not only in the queue at
 * the top. Same query keys as that queue (SalesApprovals), so a decision made
 * anywhere (SalesApprovalActions invalidates "sales-approvals") updates both.
 * Owner only: anyone else gets an empty map without a request.
 */
export function useWaitingSales(enabled: boolean): Map<string, ApprovalEntry[]> {
    const pending = useQuery({
        queryKey: ["sales-approvals", "pending"],
        queryFn: () => apiGet<ApprovalsResponse>("/sales/approvals?status=pending"),
        enabled,
        staleTime: 15_000,
        // Last resort if Realtime is not delivering: check every minute and on focus.
        refetchInterval: 60_000,
        refetchOnWindowFocus: true,
    });
    const rejected = useQuery({
        queryKey: ["sales-approvals", "rejected"],
        queryFn: () => apiGet<ApprovalsResponse>("/sales/approvals?status=rejected"),
        enabled,
        staleTime: 15_000,
    });

    return React.useMemo(() => {
        const map = new Map<string, ApprovalEntry[]>();
        for (const e of [...(pending.data?.entries ?? []), ...(rejected.data?.entries ?? [])]) {
            const list = map.get(e.trading_date) ?? [];
            list.push(e);
            map.set(e.trading_date, list);
        }
        return map;
    }, [pending.data, rejected.data]);
}
