"use client";

import React from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import {
    Dialog, DialogContent, DialogBody, DialogHeader, DialogTitle, DialogDescription, sheetHeaderClass,
} from "@/components/ui/dialog";
import { apiGet } from "@/lib/api-client";
import { useAuth } from "@/hooks/use-auth";
import { ordersBasePath } from "@/lib/orders/shift-link";
import { formatInTimezone } from "@/lib/timezone-utils";
import { AlertTriangle, ChevronRight, Loader2 } from "lucide-react";

interface ManualCategory {
    category_id: string;
    category_name: string;
    cutoff_time: string | null;
    on_your_shift: boolean;
    confirmed_by_you_today: boolean;
    ordered_today: { by: string; at: string } | null;
}

interface ManualOrderOptions {
    date: string;
    shift_id: string | null;
    clocked_in: boolean;
    categories: ManualCategory[];
}

/**
 * Pick a category to order by hand: one that is not a task on your shift
 * today (lib/orders/manual-order.ts).
 *
 * A category that IS on the shift is still listed, but opens the normal way,
 * so ordering it ticks the task as it always has. Each row says if someone has
 * already confirmed that category today, so nobody orders the same stock twice
 * by accident.
 *
 * The caller mounts this only while it is open.
 */
export function ManualOrderDialog({ onClose }: { onClose: () => void }) {
    const { user } = useAuth();
    const timezone = user?.business?.timezone || "Australia/Sydney";
    const base = ordersBasePath(user?.role);

    const { data, isLoading, error } = useQuery<ManualOrderOptions, Error>({
        queryKey: ["daily-orders-manual"],
        queryFn: () => apiGet<ManualOrderOptions>("/daily-orders/manual"),
        retry: false,
    });

    const blocker = error?.message
        || (data && !data.shift_id ? "You need a published shift today to place a manual order. Ask a manager to roster it." : null)
        || (data && !data.clocked_in ? "Clock in first. Orders can only be placed while you are on shift." : null);

    const hrefFor = (c: ManualCategory) => {
        const params = new URLSearchParams({ date: data!.date, shift_id: data!.shift_id! });
        if (!c.on_your_shift) params.set("manual", "1");
        return `${base}/${c.category_id}?${params.toString()}`;
    };

    return (
        <Dialog open onOpenChange={(o) => !o && onClose()}>
            <DialogContent variant="sheet" className="sm:max-w-md">
                <DialogHeader className={sheetHeaderClass}>
                    <DialogTitle>Manual order</DialogTitle>
                    <DialogDescription>
                        Order a category that is not on your shift today. It is recorded under your name and does not change any shift task.
                    </DialogDescription>
                </DialogHeader>

                <DialogBody className="space-y-3 py-4">
                    {isLoading ? (
                        <div className="flex justify-center py-8">
                            <Loader2 className="h-6 w-6 animate-spin text-[hsl(var(--brand))]" aria-hidden="true" />
                        </div>
                    ) : blocker ? (
                        <div role="alert" className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50/60 p-3 text-xs font-semibold text-amber-900">
                            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
                            {blocker}
                        </div>
                    ) : (data?.categories.length ?? 0) === 0 ? (
                        <p className="py-6 text-center text-sm text-[hsl(var(--muted-foreground))]">
                            There are no order categories you can order.
                        </p>
                    ) : (
                        <ul className="divide-y divide-[hsl(var(--border))] rounded-xl border border-[hsl(var(--border))]">
                            {data!.categories.map((c) => (
                                <li key={c.category_id}>
                                    <Link
                                        href={hrefFor(c)}
                                        onClick={onClose}
                                        className="flex min-h-14 items-center gap-3 px-3 py-2.5 hover:bg-[hsl(var(--muted))]/40"
                                    >
                                        <div className="min-w-0 flex-1">
                                            <p className="truncate text-sm font-semibold">{c.category_name}</p>
                                            <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                                                {c.on_your_shift
                                                    ? "On your shift: opens your shift task"
                                                    : c.confirmed_by_you_today
                                                        ? "You ordered this today. Open to view or edit"
                                                        : c.ordered_today
                                                            ? `Already ordered today by ${c.ordered_today.by} at ${formatInTimezone(c.ordered_today.at, { hour: "numeric", minute: "2-digit", hour12: true }, timezone)}`
                                                            : c.cutoff_time ? `Cut-off ${c.cutoff_time.slice(0, 5)}` : "Not on your shift"}
                                            </p>
                                        </div>
                                        <ChevronRight className="h-4 w-4 shrink-0 text-[hsl(var(--muted-foreground))]" aria-hidden="true" />
                                    </Link>
                                </li>
                            ))}
                        </ul>
                    )}
                </DialogBody>
            </DialogContent>
        </Dialog>
    );
}
