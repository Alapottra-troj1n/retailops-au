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
import { SalesApprovalActions, useCanDecideSales } from "@/components/sales-entry/sales-approval-actions";
import type { ApprovalEntry } from "./sales-approvals";
import { EditAndApproveButton, FixAndApproveButton, SentBackMenu } from "./sent-back-menu";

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

/** "8:06 pm" when sent on the trading day, else "9 Nov at 7:10 am". */
function submittedLabel(entry: ApprovalEntry): string | null {
    if (!entry.submitted_at) return null;
    const at = new Date(entry.submitted_at);
    const local = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
    return local === entry.trading_date
        ? at.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" })
        : formatWhen(entry.submitted_at);
}

export function WaitingEntry({
    entry,
    className,
    layout = "default",
    dateLabel,
}: {
    entry: ApprovalEntry;
    className?: string;
    /**
     * default — the table and calendar on a larger screen.
     * agenda — a phone day with nothing else on it: the entry IS the card,
     *   with `dateLabel` in its first line (no empty day wrapper around it).
     * agenda-inline — a phone day card that also has approved sales: a flat,
     *   tinted section of that card, never a card inside a card.
     */
    layout?: "default" | "agenda" | "agenda-inline";
    dateLabel?: string;
}) {
    const [open, setOpen] = React.useState(false);
    // A Sales viewer (not the owner) sees the same card without the buttons,
    // and "for the owner" rather than "for you".
    const canDecide = useCanDecideSales();
    const waiting = entry.approval_status === "pending";
    const clerks = entry.clerks;

    if (layout !== "default") {
        const inline = layout === "agenda-inline";
        const when = submittedLabel(entry);
        return (
            <div
                className={cn(
                    inline
                        ? cn("border-t px-4 py-3", waiting ? "border-[hsl(var(--warning))]/30 bg-[hsl(var(--warning-light))]/50" : "border-[hsl(var(--danger))]/20 bg-[hsl(var(--danger-light))]/50")
                        : cn("rounded-xl border bg-[hsl(var(--card))] px-4 py-3", waiting ? "border-[hsl(var(--warning))]/50" : "border-[hsl(var(--danger))]/35"),
                    className,
                )}
            >
                {/* Status, day, and what it is worth — one line. */}
                <div className="flex items-center gap-2">
                    <span
                        className={cn(
                            "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium",
                            waiting
                                ? "bg-[hsl(var(--warning-light))] text-[hsl(var(--warning-fg))]"
                                : "bg-[hsl(var(--danger-light))] text-[hsl(var(--danger-fg))]",
                            inline && "bg-[hsl(var(--card))]",
                        )}
                    >
                        {waiting ? <Clock size={12} aria-hidden="true" /> : <AlertTriangle size={12} aria-hidden="true" />}
                        {waiting ? (canDecide ? "Waiting for you" : "Waiting for owner") : "Sent back"}
                    </span>
                    {dateLabel && <span className="min-w-0 truncate text-[15px] font-semibold tabular-nums">{dateLabel}</span>}
                    <span className="ml-auto shrink-0 text-base font-bold tabular-nums">{formatCurrency(entry.total)}</span>
                    {/* Sent back: the owner's Edit & approve / Delete. */}
                    <SentBackMenu entry={entry} />
                </div>

                {/* Who and when; the total is not counted yet. */}
                <p className="mt-1 flex items-baseline justify-between gap-3 text-xs text-[hsl(var(--muted-foreground))]">
                    <span className="min-w-0 truncate">
                        <span className="font-medium text-[hsl(var(--foreground))]">{entry.entered_by_name || "Staff"}</span>
                        {when && <> · {when}</>}
                    </span>
                    <span className="shrink-0">Not in totals yet</span>
                </p>

                {/* One line per clerk: name, cash, card. */}
                <ul className="mt-2 space-y-1">
                    {clerks.map((c, i) => (
                        <li key={c.shift_sale_id ?? i} className="flex items-baseline gap-3 text-sm tabular-nums">
                            <span className="min-w-0 flex-1 truncate font-medium">
                                {c.operator_label || "Clerk"}
                                {c.mismatch && (
                                    <AlertTriangle size={12} className="ml-1 inline text-[hsl(var(--danger-fg))]" aria-label="Safe-drop mismatch" />
                                )}
                            </span>
                            <span className="shrink-0"><span className="text-[hsl(var(--muted-foreground))]">Cash </span>{formatCurrency(c.cash_sales)}</span>
                            <span className="shrink-0"><span className="text-[hsl(var(--muted-foreground))]">Card </span>{formatCurrency(c.eftpos_sales)}</span>
                        </li>
                    ))}
                </ul>

                {!waiting && entry.rejection_reason && (
                    <p className="mt-2 text-sm text-[hsl(var(--danger-fg))]">
                        “{entry.rejection_reason}” <span className="text-xs">· with the employee to fix</span>
                    </p>
                )}

                <div className={cn("mt-2 flex items-center gap-2", waiting && "flex-wrap")}>
                    <Button variant="ghost" size="sm" className="-ml-2 h-11 text-[hsl(var(--brand))] sm:h-9" onClick={() => setOpen(true)}>
                        <Eye size={15} aria-hidden="true" /> View entry
                    </Button>
                    {/* Sent back: fixing it is the usual next step, so it is a button, not a menu item. */}
                    <FixAndApproveButton entry={entry} className="ml-auto" />
                    {/* Waiting: correct the figures before approving. */}
                    <EditAndApproveButton entry={entry} className="ml-auto" />
                    {waiting && (
                        <SalesApprovalActions
                            shiftId={entry.shift_id}
                            itemId={entry.checklist_item_id}
                            waiting={clerks.length}
                        />
                    )}
                </div>

                <EntryDialog entry={entry} open={open} onOpenChange={setOpen} />
            </div>
        );
    }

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
                            {waiting ? (canDecide ? "Waiting for your approval" : "Waiting for owner approval") : "Sent back"}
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
                        <FixAndApproveButton entry={entry} />
                        <EditAndApproveButton entry={entry} />
                        <SentBackMenu entry={entry} />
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

            <EntryDialog entry={entry} open={open} onOpenChange={setOpen} />
        </div>
    );
}

/** The whole entry — receipts, POS check, notes — in its own sheet. */
function EntryDialog({ entry, open, onOpenChange }: { entry: ApprovalEntry; open: boolean; onOpenChange: (open: boolean) => void }) {
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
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
                        onDecided={() => onOpenChange(false)}
                    />
                </DialogBody>
            </DialogContent>
        </Dialog>
    );
}
