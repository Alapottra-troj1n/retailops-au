"use client";

import * as React from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { MoreVertical, Trash2 } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ConfirmationModal } from "@/components/ui/confirmation-modal";
import { useCanDecideSales } from "@/components/sales-entry/sales-approval-actions";
import { apiDelete } from "@/lib/api-client";
import { formatCurrency } from "@/lib/utils";
import { ReviewEditButton } from "@/components/sales-entry/review-edit-button";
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
 * The main way out of a sent-back entry, in plain sight: correct it and
 * approve. Opens the full sales form (2026-11-26): every clerk, add another
 * clerk, receipt photos, notes; Save draft or Save & approve.
 */
export function FixAndApproveButton({ entry, className }: { entry: ApprovalEntry; className?: string }) {
    const { active } = useSentBack(entry);
    if (!active) return null;
    return <ReviewEditButton shiftId={entry.shift_id} itemId={entry.checklist_item_id} label="Fix & approve" className={className} />;
}

/**
 * Edit before approving: on a WAITING entry, the owner or someone with Sales
 * Full access opens the full form. Approve / Reject stay beside it for when
 * the figures are right.
 */
export function EditAndApproveButton({ entry, className }: { entry: ApprovalEntry; className?: string }) {
    const canDecide = useCanDecideSales();
    if (!canDecide || entry.approval_status !== "pending") return null;
    return <ReviewEditButton shiftId={entry.shift_id} itemId={entry.checklist_item_id} label="Edit" className={className} />;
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
