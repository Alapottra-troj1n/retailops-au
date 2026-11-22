"use client";

import * as React from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { MoreVertical, Pencil, Trash2 } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import {
    Dialog,
    DialogBody,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ConfirmationModal } from "@/components/ui/confirmation-modal";
import { useCanDecideSales } from "@/components/sales-entry/sales-approval-actions";
import { apiDelete, apiPut } from "@/lib/api-client";
import { cn, formatCurrency } from "@/lib/utils";
import { tradingDateSentence } from "@/lib/calendar-period";
import { salesTaskQueryKey } from "@/components/sales-entry/sales-entry-summary";
import type { ApprovalEntry } from "./sales-approvals";

/* ============================================
   ⋮ on a SENT-BACK staff sales entry — the owner's Edit and Delete.

   Owner's rules (2026-11-13):
     Edit & approve — correct the figures and approve in one step: they count
       in the totals straight away and the employee's task closes.
     Delete — discard the sent-back figures; the employee is asked to enter
       them again.

   Owner only (the server checks too). Shown on the phone agenda and on the
   larger table and calendar, wherever a sent-back entry appears.
   ============================================ */

type Clerk = ApprovalEntry["clerks"][number];

/** Owner, on a sent-back entry: who may act, which clerks, and how to refresh after. */
function useSentBack(entry: ApprovalEntry) {
    const canDecide = useCanDecideSales();
    const queryClient = useQueryClient();
    const refresh = () => {
        queryClient.invalidateQueries({ queryKey: ["sales-approvals"] });
        queryClient.invalidateQueries({ queryKey: ["sales-shifts"] });
        queryClient.invalidateQueries({ queryKey: ["sales-summary"] });
        queryClient.invalidateQueries({ queryKey: ["sales"] });
        queryClient.invalidateQueries({ queryKey: salesTaskQueryKey(entry.shift_id, entry.checklist_item_id) });
    };
    const active = canDecide && entry.approval_status === "rejected";
    const sentBack = entry.clerks.filter((c) => !c.approval_status || c.approval_status === "rejected");
    return { active, sentBack, refresh };
}

/**
 * The main way out of a sent-back entry, in plain sight: correct the figures
 * and approve. (It was inside the ⋮ menu, where an owner looking at the card
 * to fix it could miss it.)
 */
export function FixAndApproveButton({ entry, className }: { entry: ApprovalEntry; className?: string }) {
    const { active, sentBack, refresh } = useSentBack(entry);
    const [editing, setEditing] = React.useState(false);
    if (!active) return null;
    return (
        <>
            <Button variant="outline" size="sm" className={cn("h-11 sm:h-9", className)} onClick={() => setEditing(true)}>
                <Pencil size={14} aria-hidden="true" /> Fix &amp; approve
            </Button>
            {editing && (
                <FixAndApproveSheet
                    entry={entry}
                    clerks={sentBack}
                    onClose={() => setEditing(false)}
                    onDone={() => { setEditing(false); refresh(); }}
                />
            )}
        </>
    );
}

/**
 * Edit before approving (2026-11-22): on a WAITING entry, correct the figures
 * and approve in one step. The owner, or someone with Sales Full access.
 * Approve / Reject stay beside it for when the figures are right.
 */
export function EditAndApproveButton({ entry, className }: { entry: ApprovalEntry; className?: string }) {
    const canDecide = useCanDecideSales();
    const queryClient = useQueryClient();
    const [editing, setEditing] = React.useState(false);
    if (!canDecide || entry.approval_status !== "pending") return null;
    const waiting = entry.clerks.filter((c) => !c.approval_status || c.approval_status === "pending");
    if (waiting.length === 0) return null;
    const refresh = () => {
        queryClient.invalidateQueries({ queryKey: ["sales-approvals"] });
        queryClient.invalidateQueries({ queryKey: ["sales-shifts"] });
        queryClient.invalidateQueries({ queryKey: ["sales-summary"] });
        queryClient.invalidateQueries({ queryKey: ["sales"] });
        queryClient.invalidateQueries({ queryKey: salesTaskQueryKey(entry.shift_id, entry.checklist_item_id) });
    };
    return (
        <>
            <Button variant="outline" size="sm" className={cn("h-11 sm:h-9", className)} onClick={() => setEditing(true)}>
                <Pencil size={14} aria-hidden="true" /> Edit
            </Button>
            {editing && (
                <FixAndApproveSheet
                    entry={entry}
                    clerks={waiting}
                    mode="pending"
                    onClose={() => setEditing(false)}
                    onDone={() => { setEditing(false); refresh(); }}
                />
            )}
        </>
    );
}

/** ⋮ on a sent-back entry: Delete (used less, and destructive, so tucked away). */
export function SentBackMenu({ entry }: { entry: ApprovalEntry }) {
    const { active, sentBack, refresh } = useSentBack(entry);
    const [confirmDelete, setConfirmDelete] = React.useState(false);

    const remove = useMutation({
        mutationFn: () => apiDelete(`/shift/${entry.shift_id}/checklist/${entry.checklist_item_id}/sales/sent-back`),
        onSuccess: () => {
            toast.success("Removed. The employee has been asked to enter the sales again.");
            setConfirmDelete(false);
            refresh();
        },
        onError: (err: Error) => toast.error(err?.message || "Could not remove the sales."),
    });

    if (!active) return null;

    return (
        <>
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <button
                        type="button"
                        aria-label={`Actions for the sent-back sales on ${tradingDateSentence(entry.trading_date)}`}
                        className="-my-2 -mr-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--muted))] hover:text-[hsl(var(--foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]/30 data-[state=open]:bg-[hsl(var(--muted))] data-[state=open]:text-[hsl(var(--foreground))]"
                    >
                        <MoreVertical size={18} aria-hidden="true" />
                    </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-52">
                    <DropdownMenuItem
                        onSelect={() => setConfirmDelete(true)}
                        className="min-h-11 text-[hsl(var(--danger-fg))] focus:bg-[hsl(var(--danger-light))] focus:text-[hsl(var(--danger-fg))]"
                    >
                        <Trash2 size={15} aria-hidden="true" /> Delete
                    </DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>

            <ConfirmationModal
                isOpen={confirmDelete}
                onClose={() => setConfirmDelete(false)}
                onConfirm={() => remove.mutate()}
                isLoading={remove.isPending}
                variant="danger"
                title="Delete the sent-back sales?"
                description={
                    <>
                        {sentBack.map((c) => c.operator_label || "Clerk").join(", ")} on {tradingDateSentence(entry.trading_date)} ({formatCurrency(entry.total)}) will be removed.
                        {" "}{entry.entered_by_name || "The employee"} will be asked to enter them again.
                    </>
                }
                confirmLabel="Delete"
            />
        </>
    );
}

/** Correct the sent-back clerks' figures and approve them in one step. */
function FixAndApproveSheet({
    entry,
    clerks,
    mode = "rejected",
    onClose,
    onDone,
}: {
    entry: ApprovalEntry;
    clerks: Clerk[];
    /** rejected: Fix & approve a sent-back entry. pending: Edit a waiting one before approving. */
    mode?: "rejected" | "pending";
    onClose: () => void;
    onDone: () => void;
}) {
    const waitingMode = mode === "pending";
    const [rows, setRows] = React.useState(() =>
        clerks.map((c) => ({ id: c.shift_sale_id ?? "", label: c.operator_label || "Clerk", cash: String(c.cash_sales ?? ""), card: String(c.eftpos_sales ?? "") })),
    );
    const set = (id: string, field: "cash" | "card", value: string) =>
        setRows((r) => r.map((row) => (row.id === id ? { ...row, [field]: value } : row)));

    const amount = (v: string) => (v.trim() === "" ? 0 : Number(v));
    const invalid = rows.find((r) => [r.cash, r.card].some((v) => v.trim() !== "" && (!Number.isFinite(Number(v)) || Number(v) < 0)) || (r.cash.trim() === "" && r.card.trim() === ""));
    const total = rows.reduce((s, r) => s + amount(r.cash) + amount(r.card), 0);
    // Any figure different from what the employee entered (to the cent).
    const changed = rows.some((r) => {
        const c = clerks.find((k) => k.shift_sale_id === r.id);
        return !c || Math.abs(amount(r.cash) - (Number(c.cash_sales) || 0)) >= 0.005 || Math.abs(amount(r.card) - (Number(c.eftpos_sales) || 0)) >= 0.005;
    });

    const save = useMutation({
        mutationFn: () => apiPut(`/shift/${entry.shift_id}/checklist/${entry.checklist_item_id}/sales/${waitingMode ? "decision" : "sent-back"}`, {
            clerks: rows.map((r) => ({ shift_sale_id: r.id, cash_sales: r.cash, eftpos_sales: r.card })),
        }),
        onSuccess: () => {
            toast.success(
                waitingMode && !changed
                    ? "Approved. It now counts in your totals."
                    : "Corrected and approved. It now counts in your totals.",
            );
            onDone();
        },
        onError: (err: Error) => toast.error(err?.message || "Could not save."),
    });

    const moneyInput = "pl-7 text-right tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none";

    return (
        <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
            <DialogContent variant="sheet" className="sm:max-w-md" onOpenAutoFocus={(e) => e.preventDefault()}>
                <DialogHeader className="text-left">
                    <DialogTitle>{waitingMode ? "Edit & approve" : "Fix & approve"}</DialogTitle>
                    <DialogDescription>
                        {tradingDateSentence(entry.trading_date)} · {entry.entered_by_name || "Staff"}
                    </DialogDescription>
                </DialogHeader>

                <DialogBody className="space-y-4 pb-4">
                    {waitingMode && (
                        <p className="rounded-lg bg-[hsl(var(--muted))] px-3 py-2 text-sm text-[hsl(var(--muted-foreground))]">
                            Correct anything that is wrong, then approve. {entry.entered_by_name || "The employee"} sees that the figures were corrected, and what they entered.
                        </p>
                    )}
                    {!waitingMode && entry.rejection_reason && (
                        <p className="rounded-lg bg-[hsl(var(--danger-light))] px-3 py-2 text-sm text-[hsl(var(--danger-fg))]">
                            You sent it back: “{entry.rejection_reason}”
                        </p>
                    )}

                    <ul className="space-y-4">
                        {rows.map((r) => (
                            <li key={r.id} className="space-y-2">
                                <p className="text-sm font-semibold">{r.label}</p>
                                <div className="grid grid-cols-2 gap-3">
                                    {(["cash", "card"] as const).map((field) => (
                                        <div key={field}>
                                            <Label htmlFor={`${r.id}-${field}`} className="text-xs">{field === "cash" ? "Cash sales" : "Card sales"}</Label>
                                            <div className="relative mt-1">
                                                <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-[hsl(var(--muted-foreground))]">$</span>
                                                <Input
                                                    id={`${r.id}-${field}`}
                                                    type="number"
                                                    inputMode="decimal"
                                                    step="0.01"
                                                    min="0"
                                                    className={moneyInput}
                                                    value={r[field]}
                                                    onChange={(e) => set(r.id, field, e.target.value)}
                                                    onWheel={(e) => e.currentTarget.blur()}
                                                />
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </li>
                        ))}
                    </ul>

                    <p className="text-xs text-[hsl(var(--muted-foreground))]">
                        Saving approves these sales: they count in your totals straight away, and {entry.entered_by_name || "the employee"} is told there is nothing more to do.
                        {waitingMode && !changed && " Nothing changed yet, so this is the same as Approve."}
                    </p>
                </DialogBody>

                <DialogFooter className="flex-col sm:flex-row sm:items-center sm:justify-between">
                    <p className="text-sm tabular-nums">
                        <span className="text-[hsl(var(--muted-foreground))]">Total </span>
                        <span className="font-bold">{formatCurrency(total)}</span>
                    </p>
                    <div className="flex flex-col-reverse gap-2.5 sm:flex-row">
                        <Button variant="outline" className="h-11 sm:h-10" onClick={onClose}>Cancel</Button>
                        <Button className="h-11 sm:h-10" loading={save.isPending} disabled={!!invalid} onClick={() => save.mutate()}>
                            {waitingMode && !changed ? "Approve" : "Save & approve"}
                        </Button>
                    </div>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
