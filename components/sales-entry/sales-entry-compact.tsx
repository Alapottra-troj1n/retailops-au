"use client";

import * as React from "react";
import { ChevronRight, Clock, Loader2, Receipt, User } from "lucide-react";
import {
    Dialog,
    DialogBody,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { cn, formatCurrency } from "@/lib/utils";
import { tradingDateSentence } from "@/lib/calendar-period";
import { SalesMismatchBadge } from "./sales-entry-badges";
import { SalesApprovalBadge } from "./sales-approval-actions";
import { SalesEntrySummary, formatWhen, useSalesTask } from "./sales-entry-summary";

/* ============================================
   A Sales Entry under a shift task, at a glance.

   The task lists (Edit Shift → Checklist on the roster, the attendance shift
   view) are narrow rows; the full entry — every clerk's figures, the POS
   check, notes, receipts, Approve / Reject — was squeezed into them. Here
   the row carries only what is scanned (who, status, total, clerks, a
   mismatch) and "View details" opens the whole entry in its own dialog.
   ============================================ */

function money(v: unknown): number {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
}

export function SalesEntryCompact({
    shiftId,
    itemId,
    onOpenImage,
    className,
}: {
    shiftId: string;
    itemId: string;
    /** Open a receipt in the page's own image viewer (passed through to the details). */
    onOpenImage?: (url: string) => void;
    className?: string;
}) {
    const [open, setOpen] = React.useState(false);
    const { data, isLoading, isError } = useSalesTask(shiftId, itemId);

    if (isLoading) {
        return (
            <p className={cn("mt-1.5 flex items-center gap-1.5 text-xs text-[hsl(var(--muted-foreground))]", className)}>
                <Loader2 size={12} className="animate-spin text-[hsl(var(--brand))]" aria-hidden="true" /> Loading sales entry…
            </p>
        );
    }
    if (isError || !data) return null;

    const sale = data.sale;
    if (!sale) {
        return (
            <p className={cn("mt-1.5 inline-flex items-center gap-1.5 self-start rounded-full bg-[hsl(var(--warning-light))] px-2.5 py-1 text-xs font-medium text-[hsl(var(--warning-fg))]", className)}>
                <Clock size={12} aria-hidden="true" /> Not submitted yet — clock-out is blocked until it is
            </p>
        );
    }

    const clerks = data.clerks ?? [];
    const total = clerks.reduce((sum, c) => sum + money(c.cash_sales) + money(c.eftpos_sales), 0);
    const name = data.entered_by_name || "Unknown";
    // The clerks by name, never a bare count: "1 clerk" read as "Clerk 1"
    // to owners, who then saw Clerk 2 in the details and thought it was wrong.
    const clerkNames = clerks.map((c) => c.operator_label || "Clerk").join(", ");
    const missing = data.progress?.missing ?? 0;

    // A click inside the row or the dialog must not reach the task row underneath
    // (React events bubble through portals to their React parent).
    const stop = (e: React.SyntheticEvent) => e.stopPropagation();

    return (
        <div className={cn("mt-2 w-full", className)} onClick={stop}>
            <div className="rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-3 py-2.5">
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
                    <p className="flex min-w-0 items-center gap-1.5 text-[13px] font-semibold text-[hsl(var(--foreground))]">
                        <User size={13} className="shrink-0 text-[hsl(var(--muted-foreground))]" aria-hidden="true" />
                        <span className="truncate">{name}</span>
                    </p>
                    <div className="flex flex-wrap items-center gap-1.5">
                        {data.approval && <SalesApprovalBadge status={data.approval.status} />}
                        {sale.variance_flagged && data.variance && <SalesMismatchBadge amount={data.variance.drawer_variance} />}
                    </div>
                </div>

                <div className="mt-1.5 flex flex-wrap items-end justify-between gap-x-3 gap-y-2">
                    <div className="min-w-0 space-y-0.5">
                        {data.can_see_figures && (
                            <p className="text-base font-bold tabular-nums tracking-tight text-[hsl(var(--foreground))]">
                                {formatCurrency(total)}
                                <span className="ml-1.5 text-xs font-medium text-[hsl(var(--muted-foreground))]">
                                    from {clerkNames}
                                </span>
                            </p>
                        )}
                        {!data.can_see_figures && clerkNames && (
                            <p className="text-xs font-medium text-[hsl(var(--foreground))]">Entered: {clerkNames}</p>
                        )}
                        {missing > 0 && (
                            <p className="text-xs font-medium text-[hsl(var(--warning-fg))]">
                                {missing === 1 ? "1 more clerk" : `${missing} more clerks`} still to enter
                            </p>
                        )}
                        <p className="text-xs text-[hsl(var(--muted-foreground))]">
                            Submitted {formatWhen(sale.submitted_at)}
                            {sale.edit_count > 0 && <> · edited {sale.edit_count}×</>}
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={(e) => { stop(e); setOpen(true); }}
                        className="inline-flex h-9 shrink-0 items-center gap-1 rounded-md px-2 -mr-2 text-[13px] font-semibold text-[hsl(var(--brand))] transition-colors hover:bg-[hsl(var(--brand-light))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]/30"
                    >
                        View details <ChevronRight size={15} aria-hidden="true" />
                    </button>
                </div>
            </div>

            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent variant="sheet" className="sm:max-w-2xl" onClick={stop} onPointerDown={stop}>
                    <DialogHeader className="text-left">
                        <DialogTitle className="flex items-center gap-2">
                            <Receipt size={18} className="text-[hsl(var(--brand))]" aria-hidden="true" /> Sales entry
                        </DialogTitle>
                        <DialogDescription>
                            {name}
                            {data.entered_by_employee_id ? ` · Employee ID ${data.entered_by_employee_id}` : ""}
                            {/* shift_date is stored as a timestamp ("2026-11-08T00:00:00"):
                                appending another "T00:00:00" made "Invalid Date". Date part only. */}
                            {data.shift?.shift_date && /^\d{4}-\d{2}-\d{2}/.test(data.shift.shift_date)
                                ? ` · ${tradingDateSentence(data.shift.shift_date.slice(0, 10))}`
                                : ""}
                        </DialogDescription>
                    </DialogHeader>
                    <DialogBody className="pb-5">
                        <SalesEntrySummary
                            shiftId={shiftId}
                            itemId={itemId}
                            showLoadError
                            onOpenImage={onOpenImage ? (url) => { setOpen(false); onOpenImage(url); } : undefined}
                            onDecided={() => setOpen(false)}
                        />
                    </DialogBody>
                </DialogContent>
            </Dialog>
        </div>
    );
}
