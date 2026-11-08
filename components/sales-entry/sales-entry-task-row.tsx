"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Receipt } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { SALES_ENTRY_ROW_CLASS, SalesEntryChip, SalesMismatchBadge } from "./sales-entry-badges";
import { SalesEntryDialog } from "./sales-entry-dialog";
import { salesTaskQueryKey, useSalesTask } from "./sales-entry-summary";
import { SalesApprovalBadge } from "./sales-approval-actions";

/* ============================================
   A Sales Entry task in the person's own shift list (My Shifts).

   Replaces the Done / Not Done / N/A buttons: this task is finished only by
   submitting the docket figures, and cannot be skipped. One button opens the
   upload-and-check dialog, and stays available to edit until clock-out.
   ============================================ */

export function SalesEntryTaskRow({
    shiftId,
    task,
    className,
}: {
    shiftId: string;
    task: { checklist_item_id: string; task_text: string; instructions?: string | null; status: string };
    className?: string;
}) {
    const queryClient = useQueryClient();
    const [open, setOpen] = React.useState(false);
    const { data } = useSalesTask(shiftId, task.checklist_item_id);

    const sale = data?.sale;
    // Done only when every clerk the shift needs is entered AND approved (2026-11-08).
    const progress = data?.progress;
    const done = !!sale && (progress ? progress.done : task.status === "done");
    const canEdit = !!data?.can_edit;
    const approval = data?.approval?.status;
    const rejected = approval === "rejected";
    const enteredNames = (data?.clerks ?? []).map((c) => c.operator_label).filter(Boolean).join(", ");
    const missing = progress?.missing ?? 0;

    return (
        <div className={cn("flex flex-col gap-3 p-3.5 sm:flex-row sm:items-center sm:justify-between", !done && SALES_ENTRY_ROW_CLASS, className)}>
            <div className="flex min-w-0 flex-1 items-start gap-2.5">
                <div className="mt-0.5 shrink-0">
                    {done
                        ? <CheckCircle2 className="h-4.5 w-4.5 text-[hsl(var(--success))]" aria-hidden="true" />
                        : <Receipt className="h-4.5 w-4.5 text-[hsl(var(--brand))]" aria-hidden="true" />}
                </div>
                <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                        <p className={cn("text-xs font-bold", done ? "text-[hsl(var(--muted-foreground))]" : "text-[hsl(var(--foreground))]")}>{task.task_text}</p>
                        <SalesEntryChip />
                        {!done && (!sale || missing > 0 || rejected) && (
                            <span className="inline-flex items-center rounded-full bg-[hsl(var(--warning-light))] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[hsl(var(--warning-fg))]">
                                Required
                            </span>
                        )}
                        {sale?.variance_flagged && data?.variance && <SalesMismatchBadge amount={data.variance.drawer_variance} />}
                        {sale && approval && <SalesApprovalBadge status={approval} />}
                    </div>
                    {task.instructions && <p className="text-[11px] text-[hsl(var(--muted-foreground))]">{task.instructions}</p>}
                    {rejected ? (
                        <p className="text-[11px] font-medium text-[hsl(var(--danger-fg))]">
                            The owner sent this back{data?.approval?.rejection_reason ? `: “${data.approval.rejection_reason}”` : "."} Fix it and resubmit.
                        </p>
                    ) : (
                        <p className={cn("text-[11px] font-medium", done ? "text-[hsl(var(--success-fg))]" : "text-[hsl(var(--foreground))]")}>
                            {!sale
                                ? `Not submitted — enter ${progress && progress.needed > 1 ? `all ${progress.needed} clerks` : "your sales"} before you clock out.`
                                : missing > 0
                                    ? `${enteredNames} entered · enter ${missing === 1 ? "1 more clerk" : `${missing} more clerks`} before you clock out.`
                                    : done
                                        ? `All ${progress?.entered ?? ""} clerk${progress?.entered === 1 ? "" : "s"} approved${canEdit ? " · you can still change them until you clock out" : ""}.`
                                        : `${enteredNames} submitted · waiting for the owner to approve. You can clock out.`}
                        </p>
                    )}
                </div>
            </div>

            <Button
                size="sm"
                variant={sale && missing === 0 && !rejected ? "outline" : "default"}
                onClick={() => {
                    // Clock-in decides whether this can be edited, and it may have
                    // changed since the row loaded (clocked in a moment ago, or at
                    // the kiosk), so ask the server again rather than trust the cache.
                    queryClient.invalidateQueries({ queryKey: salesTaskQueryKey(shiftId, task.checklist_item_id) });
                    setOpen(true);
                }}
                className="h-10 shrink-0 self-end sm:h-8 sm:self-center"
            >
                {rejected ? "Fix sales" : !sale ? "Enter sales" : missing > 0 && canEdit ? "Add next clerk" : canEdit ? "View or edit" : "View"}
            </Button>

            <SalesEntryDialog
                open={open}
                onOpenChange={setOpen}
                shiftId={shiftId}
                itemId={task.checklist_item_id}
                taskText={task.task_text}
                onSaved={() => queryClient.invalidateQueries({ queryKey: ["shift-checklist", shiftId] })}
            />
        </div>
    );
}
