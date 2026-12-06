"use client";

import * as React from "react";
import { ChevronRight, Clock, Hash, Loader2, PackageCheck, User } from "lucide-react";
import { cn } from "@/lib/utils";
import type { OrderReportRow } from "./order-report-detail-dialog";

/* ============================================
   An ordering task's placed order, at a glance.

   The order counterpart of SalesEntryCompact, for the attendance shift view.
   An ordering task row there showed only "Done" — nothing said what was
   actually sent. Here the row carries who placed it, when, how many products
   went out and the reference, and "View details" opens the full order
   (OrderReportDetailDialog, opened by the page so one dialog serves every row).
   ============================================ */

const TIME = { hour: "numeric", minute: "2-digit" } as const;

export function OrderTaskCompact({
    report,
    isLoading,
    isError,
    onView,
    title,
    badge,
    className,
}: {
    /** The order this task produced, or null when none was placed from the shift. */
    report: OrderReportRow | null;
    isLoading?: boolean;
    /** The reports could not be read (e.g. no Order Guide access): say nothing rather than "not placed". */
    isError?: boolean;
    onView: (report: OrderReportRow) => void;
    /** Shown above the details when the card stands on its own (no task row above it). */
    title?: string;
    /** A small label beside the title, e.g. "Manual order". */
    badge?: string;
    className?: string;
}) {
    if (isLoading) {
        return (
            <p className={cn("mt-1.5 flex items-center gap-1.5 text-xs text-[hsl(var(--muted-foreground))]", className)}>
                <Loader2 size={12} className="animate-spin text-[hsl(var(--brand))]" aria-hidden="true" /> Loading order…
            </p>
        );
    }
    if (isError) return null;

    if (!report) {
        return (
            <p className={cn("mt-1.5 inline-flex items-center gap-1.5 self-start rounded-full bg-[hsl(var(--muted))]/60 px-2.5 py-1 text-xs font-medium text-[hsl(var(--muted-foreground))]", className)}>
                <Clock size={12} aria-hidden="true" /> Order not placed from this shift
            </p>
        );
    }

    const sent = report.items.filter(i => i.completed && i.quantity > 0).length;
    const at = new Date(report.confirmedAt).toLocaleTimeString("en-AU", TIME);

    return (
        <div className={cn("mt-2 w-full", className)} onClick={e => e.stopPropagation()}>
            <div className="rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-3 py-2.5">
                {title && (
                    <p className="mb-1 flex flex-wrap items-center gap-1.5 text-[13px] font-bold text-[hsl(var(--foreground))]">
                        <PackageCheck size={14} className="shrink-0 text-[hsl(var(--brand))]" aria-hidden="true" />
                        <span className="min-w-0">{title}</span>
                        {badge && (
                            <span className="rounded bg-[hsl(var(--brand-light))] px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[hsl(var(--brand))]">
                                {badge}
                            </span>
                        )}
                    </p>
                )}
                {!title && badge && (
                    <p className="mb-1">
                        <span className="rounded bg-[hsl(var(--brand-light))] px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[hsl(var(--brand))]">
                            {badge}
                        </span>
                    </p>
                )}
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
                    <p className="flex min-w-0 items-center gap-1.5 text-[13px] font-semibold text-[hsl(var(--foreground))]">
                        <User size={13} className="shrink-0 text-[hsl(var(--muted-foreground))]" aria-hidden="true" />
                        <span className="truncate">{report.confirmedByUserName || "Unknown"}</span>
                    </p>
                    {report.orderReference && (
                        <span className="inline-flex items-center gap-1 font-mono text-xs text-[hsl(var(--muted-foreground))]">
                            <Hash size={12} aria-hidden="true" />
                            {report.orderReference}
                        </span>
                    )}
                </div>

                <div className="mt-1.5 flex flex-wrap items-end justify-between gap-x-3 gap-y-2">
                    <div className="min-w-0 space-y-0.5">
                        <p className="flex items-center gap-1.5 text-sm font-bold tabular-nums text-[hsl(var(--foreground))]">
                            <PackageCheck size={14} className="shrink-0 text-[hsl(var(--brand))]" aria-hidden="true" />
                            {sent} of {report.items.length} products ordered
                        </p>
                        <p className="text-xs text-[hsl(var(--muted-foreground))]">
                            Placed at {at}
                            {report.date && <> · {new Date(`${String(report.date).slice(0, 10)}T00:00:00`).toLocaleDateString("en-AU", { day: "numeric", month: "short" })}</>}
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={e => { e.stopPropagation(); onView(report); }}
                        className="inline-flex h-9 shrink-0 items-center gap-1 rounded-md px-2 -mr-2 text-[13px] font-semibold text-[hsl(var(--brand))] transition-colors hover:bg-[hsl(var(--brand-light))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]/30"
                    >
                        View details <ChevronRight size={15} aria-hidden="true" />
                    </button>
                </div>
            </div>
        </div>
    );
}
