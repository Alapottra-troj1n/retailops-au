"use client";

import * as React from "react";
import { AlertTriangle, Clock, Eye, Receipt } from "lucide-react";
import {
    Dialog,
    DialogBody,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { cn, formatCurrency } from "@/lib/utils";
import { formatWhen, SalesEntrySummary } from "@/components/sales-entry/sales-entry-summary";
import { SalesApprovalActions } from "@/components/sales-entry/sales-approval-actions";
import type { ApprovalEntry } from "./sales-approvals";

/* ============================================
   A staff Sales Entry on its own day, not yet in the totals.

   Shown inside the table row's day, the calendar's day, and the phone agenda,
   so the owner approves where they read the figures. Waiting: Approve / Send
   back right here (SalesApprovalActions decides the clerks waiting). Sent
   back: the reason, and that it is with the employee. "View" opens the whole
   entry — receipts, POS check, notes — in its own dialog.

   Amber edge for waiting, rose for sent back: the status hues mark status
   only (DESIGN.md); the figures stay ink.
   ============================================ */

export function WaitingEntry({ entry, className }: { entry: ApprovalEntry; className?: string }) {
    const [open, setOpen] = React.useState(false);
    const waiting = entry.approval_status === "pending";
    const clerks = entry.clerks;

    return (
        <div
            className={cn(
                "rounded-xl border bg-[hsl(var(--card))] shadow-[0_1px_2px_0_rgb(0_0_0/0.05)]",
                waiting ? "border-[hsl(var(--warning))]/50" : "border-[hsl(var(--danger))]/40",
                className,
            )}
        >
            <div className="flex flex-col gap-3 p-3 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
                <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span
                            className={cn(
                                "inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium",
                                waiting
                                    ? "bg-[hsl(var(--warning-light))] text-[hsl(var(--warning-fg))]"
                                    : "bg-[hsl(var(--danger-light))] text-[hsl(var(--danger-fg))]",
                            )}
                        >
                            {waiting ? <Clock size={12} aria-hidden="true" /> : <AlertTriangle size={12} aria-hidden="true" />}
                            {waiting ? "Waiting for your approval" : "Sent back"}
                        </span>
                        <span className="text-sm font-semibold">{entry.entered_by_name || "Staff"}</span>
                        {entry.submitted_at && (
                            <span className="text-xs text-[hsl(var(--muted-foreground))]">· {formatWhen(entry.submitted_at)}</span>
                        )}
                    </div>

                    {/* One line per clerk: who, then cash and card. */}
                    <ul className="space-y-1">
                        {clerks.map((c, i) => (
                            <li key={c.shift_sale_id ?? i} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-sm">
                                <span className="min-w-[4.5rem] font-medium">{c.operator_label || "Clerk"}</span>
                                <span className="tabular-nums text-[hsl(var(--muted-foreground))]">
                                    Cash <span className="text-[hsl(var(--foreground))]">{formatCurrency(c.cash_sales)}</span>
                                    {" · "}Card <span className="text-[hsl(var(--foreground))]">{formatCurrency(c.eftpos_sales)}</span>
                                </span>
                                {c.mismatch && (
                                    <span className="inline-flex items-center gap-1 text-xs font-medium text-[hsl(var(--danger-fg))]">
                                        <AlertTriangle size={11} aria-hidden="true" /> Safe-drop mismatch
                                    </span>
                                )}
                            </li>
                        ))}
                    </ul>

                    {!waiting && entry.rejection_reason && (
                        <p className="text-xs text-[hsl(var(--danger-fg))]">“{entry.rejection_reason}” · with the employee to fix</p>
                    )}
                </div>

                <div className="flex shrink-0 flex-col gap-2 sm:items-end">
                    <p className="flex items-baseline justify-between gap-2 sm:justify-end">
                        <span className="text-xs text-[hsl(var(--muted-foreground))]">Not in totals yet</span>
                        <span className="text-base font-bold tabular-nums">{formatCurrency(entry.total)}</span>
                    </p>
                    <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                        <Button variant="ghost" size="sm" className="h-11 sm:h-9" onClick={() => setOpen(true)}>
                            <Eye size={14} aria-hidden="true" /> View
                        </Button>
                        {waiting && (
                            <SalesApprovalActions
                                shiftId={entry.shift_id}
                                itemId={entry.checklist_item_id}
                                waiting={clerks.length}
                                className="flex-1 sm:flex-none"
                            />
                        )}
                    </div>
                </div>
            </div>

            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent variant="sheet" className="sm:max-w-2xl">
                    <DialogHeader className="text-left">
                        <DialogTitle className="flex items-center gap-2">
                            <Receipt size={18} className="text-[hsl(var(--brand))]" aria-hidden="true" /> Sales entry
                        </DialogTitle>
                        <DialogDescription>
                            {entry.entered_by_name || "Staff"}
                            {entry.entered_by_employee_id ? ` · Employee ID ${entry.entered_by_employee_id}` : ""}
                        </DialogDescription>
                    </DialogHeader>
                    <DialogBody className="pb-5">
                        <SalesEntrySummary
                            shiftId={entry.shift_id}
                            itemId={entry.checklist_item_id}
                            showLoadError
                            onDecided={() => setOpen(false)}
                        />
                    </DialogBody>
                </DialogContent>
            </Dialog>
        </div>
    );
}
