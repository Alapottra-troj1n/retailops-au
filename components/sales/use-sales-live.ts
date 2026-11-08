"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { createClient } from "@/lib/supabase/client";

/**
 * Keeps the owner's Sales page live: a staff Sales Entry submitted, changed,
 * approved or sent back shows without a reload (2026-11-08).
 *
 * Listens to ShiftSale (the figures) and to the Sales Entry task rows
 * (ShiftChecklistItem, whose status changes on every submit and decision),
 * the same Supabase Realtime pattern the roster and attendance pages use.
 * ShiftSale only sends events once it is in the supabase_realtime
 * publication (migration 058); the task rows cover the gap until then, and
 * the waiting lists also poll every minute as a last resort.
 *
 * Bursts (a submit writes several clerk rows) are folded into one refresh.
 */
export function useSalesLive(businessId: string | null | undefined, enabled: boolean): void {
    const queryClient = useQueryClient();

    React.useEffect(() => {
        if (!enabled || !businessId) return;
        const supabase = createClient();
        let timer: ReturnType<typeof setTimeout> | null = null;
        const refresh = () => {
            if (timer) clearTimeout(timer);
            timer = setTimeout(() => {
                queryClient.invalidateQueries({ queryKey: ["sales-approvals"] });
                queryClient.invalidateQueries({ queryKey: ["sales-shifts"] });
                queryClient.invalidateQueries({ queryKey: ["sales-summary"] });
                queryClient.invalidateQueries({ queryKey: ["sales-task"] });
            }, 400);
        };

        const channel = supabase
            .channel(`owner-sales-live-${businessId}`)
            .on('postgres_changes', { event: '*', schema: 'public', table: 'ShiftSale', filter: `business_id=eq.${businessId}` }, refresh)
            .on('postgres_changes', { event: '*', schema: 'public', table: 'ShiftChecklistItem', filter: 'item_type=eq.sales_entry' }, refresh)
            .subscribe();

        return () => {
            if (timer) clearTimeout(timer);
            supabase.removeChannel(channel);
        };
    }, [businessId, enabled, queryClient]);
}
