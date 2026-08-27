"use client";

import React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { apiGet, apiPost, apiDelete } from "@/lib/api-client";
import type { ShiftRecord } from "./shift-form-panel";

/**
 * The saved sales records behind the grid and the calendar, and the one place
 * that deletes them.
 *
 * WHY THIS EXISTS
 *   Both views now edit and delete in place — a grid row and a calendar cell are
 *   handles on the same records — and there used to be a third surface, the
 *   saved-sales table under the page, that owned all of it. Two copies of "which
 *   ids does this cell cover, and what do I invalidate afterwards" is how one
 *   view ends up showing a record the other has already deleted.
 *
 *   The summary API returns money rolled up per clerk BUCKET, which has no id
 *   and cannot be deleted. So the records are fetched alongside it and indexed
 *   by trading date, which is the unit both views hang their actions off — a
 *   grid row and a calendar cell are both a day.
 */

export function money(value: unknown): number {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
}

/** Cash plus card for one record, rounded once. */
export function recordTotal(record: ShiftRecord): number {
    return Math.round((money(record.cash_sales) + money(record.eftpos_sales)) * 100) / 100;
}

/** Sum of a set of records, rounded once — never a sum of rounded values. */
export function recordsTotal(records: ShiftRecord[]): number {
    const cash = records.reduce((sum, r) => sum + money(r.cash_sales), 0);
    const card = records.reduce((sum, r) => sum + money(r.eftpos_sales), 0);
    return Math.round((cash + card) * 100) / 100;
}

export interface SalesRecords {
    isLoading: boolean;
    /** Every record in the window, as the API ordered them. */
    shifts: ShiftRecord[];
    /** trading_date -> its records. Empty dates are simply absent. */
    byDate: Map<string, ShiftRecord[]>;
    /** Non-null while a delete is waiting to be confirmed. */
    pending: ShiftRecord[] | null;
    requestDelete: (records: ShiftRecord[]) => void;
    cancelDelete: () => void;
    confirmDelete: () => void;
    isDeleting: boolean;
}

export function useSalesRecords(from: string, to: string): SalesRecords {
    const queryClient = useQueryClient();
    const [pending, setPending] = React.useState<ShiftRecord[] | null>(null);

    const { data: shifts = [], isLoading } = useQuery({
        queryKey: ["sales-shifts", from, to],
        queryFn: () => apiGet<ShiftRecord[]>(`/sales/shifts?from=${from}&to=${to}`),
    });

    // A pending delete only means anything for records still on screen. Moving
    // to another week must not leave a confirmation armed against ids the user
    // can no longer see.
    React.useEffect(() => {
        setPending(null);
    }, [from, to]);

    const byDate = React.useMemo(() => {
        const map = new Map<string, ShiftRecord[]>();
        for (const shift of shifts) {
            const existing = map.get(shift.trading_date);
            if (existing) existing.push(shift);
            else map.set(shift.trading_date, [shift]);
        }
        return map;
    }, [shifts]);

    const remove = useMutation({
        mutationFn: (records: ShiftRecord[]) => {
            const ids = records.map((r) => r.shift_sale_id);
            // One record goes through the single-delete route; several through
            // the bulk one, which reads the dates back before deleting so the
            // daily rollup can be recomputed for every day involved.
            return ids.length === 1
                ? apiDelete(`/sales/shifts/${ids[0]}`)
                : apiPost("/sales/shifts/bulk", { shift_sale_ids: ids });
        },
        onSuccess: (_data, records) => {
            toast.success(
                records.length === 1 ? "Sales entry deleted" : `Deleted ${records.length} entries`,
            );
            // The rolled-up summary, the record list and anything reading raw
            // sales all go stale together.
            queryClient.invalidateQueries({ queryKey: ["sales-summary"] });
            queryClient.invalidateQueries({ queryKey: ["sales-shifts"] });
            queryClient.invalidateQueries({ queryKey: ["sales"] });
            setPending(null);
        },
        onError: (err: Error) => {
            toast.error(err.message || "Could not delete the entry");
            setPending(null);
        },
    });

    return {
        isLoading,
        shifts,
        byDate,
        pending,
        requestDelete: setPending,
        cancelDelete: () => setPending(null),
        confirmDelete: () => {
            if (pending) remove.mutate(pending);
        },
        isDeleting: remove.isPending,
    };
}
