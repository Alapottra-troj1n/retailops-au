"use client";

import * as React from "react";
import { AlertTriangle, ChevronRight, Clock, ClipboardCheck, Loader2, PenLine, User } from "lucide-react";
import { cn } from "@/lib/utils";

/* ============================================
   A submitted compliance log, at a glance.

   The compliance counterpart of SalesEntryCompact / OrderTaskCompact, for the
   attendance shift view. Under a compliance task row it says whether the log
   was submitted, by whom, when, and whether any reading was out of range;
   "View details" opens the full log (ComplianceReportDetailDialog, opened by
   the page). Also used for logs with no task row — a manual log, or one filled
   in from the app — where `title` names the form, since there is no task text
   above it.

   Takes the row shape GET /api/compliance-reports returns.
   ============================================ */

const TIME = { hour: "numeric", minute: "2-digit" } as const;

const STATUS: Record<string, { label: string; cls: string }> = {
    approved: { label: "Approved", cls: "bg-[hsl(var(--success-light))] text-[hsl(var(--success))]" },
    rejected: { label: "Rejected", cls: "bg-[hsl(var(--danger-light))] text-[hsl(var(--danger))]" },
    pending_approval: { label: "Pending sign-off", cls: "bg-[hsl(var(--warning-light))] text-[hsl(var(--warning-fg))]" },
    completed: { label: "Completed", cls: "bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))]" },
};

/* eslint-disable @typescript-eslint/no-explicit-any -- the reports API row is untyped across the app */
export function ComplianceLogCompact({
    report,
    isLoading,
    isError,
    onView,
    title,
    badge,
    className,
}: {
    /** The submitted log, or null when none was found for the task. */
    report: any | null;
    isLoading?: boolean;
    /** The logs could not be read (no Compliance access): say nothing rather than "not submitted". */
    isError?: boolean;
    onView: (report: any) => void;
    /** Shown above the details when the card stands on its own (no task row above it). */
    title?: string;
    /** A small label beside the title, e.g. "Manual entry" or "No task". */
    badge?: string;
    className?: string;
}) {
    if (isLoading) {
        return (
            <p className={cn("mt-1.5 flex items-center gap-1.5 text-xs text-[hsl(var(--muted-foreground))]", className)}>
                <Loader2 size={12} className="animate-spin text-[hsl(var(--brand))]" aria-hidden="true" /> Loading log…
            </p>
        );
    }
    if (isError) return null;

    if (!report) {
        return (
            <p className={cn("mt-1.5 inline-flex items-center gap-1.5 self-start rounded-full bg-[hsl(var(--muted))]/60 px-2.5 py-1 text-xs font-medium text-[hsl(var(--muted-foreground))]", className)}>
                <Clock size={12} aria-hidden="true" /> Log not submitted yet
            </p>
        );
    }

    const readings: any[] = report.values ?? [];
    const outOfRange = readings.filter(v => v?.is_valid === false).length;
    const status = STATUS[report.status] ?? null;
    const at = report.submitted_at ? new Date(report.submitted_at).toLocaleTimeString("en-AU", TIME) : null;

    return (
        <div className={cn("mt-2 w-full", className)} onClick={e => e.stopPropagation()}>
            <div className="rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-3 py-2.5">
                {title && (
                    <p className="mb-1 flex flex-wrap items-center gap-1.5 text-[13px] font-bold text-[hsl(var(--foreground))]">
                        <ClipboardCheck size={14} className="shrink-0 text-[hsl(var(--brand))]" aria-hidden="true" />
                        <span className="min-w-0">{title}</span>
                        {badge && (
                            <span className="rounded bg-[hsl(var(--brand-light))] px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[hsl(var(--brand))]">
                                {badge}
                            </span>
                        )}
                    </p>
                )}
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
                    <p className="flex min-w-0 items-center gap-1.5 text-[13px] font-semibold text-[hsl(var(--foreground))]">
                        <User size={13} className="shrink-0 text-[hsl(var(--muted-foreground))]" aria-hidden="true" />
                        <span className="truncate">{report.submitted_by_name || "Unknown"}</span>
                    </p>
                    <div className="flex flex-wrap items-center gap-1.5">
                        {status && (
                            <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-semibold", status.cls)}>{status.label}</span>
                        )}
                        {outOfRange > 0 && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-[hsl(var(--warning-light))] px-2 py-0.5 text-[11px] font-semibold text-[hsl(var(--warning-fg))]">
                                <AlertTriangle size={11} aria-hidden="true" />
                                {outOfRange} out of range
                            </span>
                        )}
                    </div>
                </div>

                <div className="mt-1.5 flex flex-wrap items-end justify-between gap-x-3 gap-y-2">
                    <div className="min-w-0 space-y-0.5">
                        <p className="text-xs font-medium text-[hsl(var(--foreground))]">
                            {readings.length} {readings.length === 1 ? "reading" : "readings"}
                            {at && <span className="text-[hsl(var(--muted-foreground))]"> · {report.is_manual ? "Reading at" : "Submitted"} {at}</span>}
                        </p>
                        {report.is_manual && (
                            <p className="flex items-center gap-1 text-xs text-[hsl(var(--muted-foreground))]">
                                <PenLine size={11} aria-hidden="true" />
                                Entered by hand{report.entered_by_name ? ` by ${report.entered_by_name}` : ""}
                            </p>
                        )}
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
