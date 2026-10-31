"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Receipt } from "lucide-react";
import { cn } from "@/lib/utils";
import { SALES_ENTRY_ROW_CLASS, SalesEntryChip, SalesMismatchBadge } from "./sales-entry-badges";
import { SalesEntryDialog } from "./sales-entry-dialog";
import { formatWhen, useSalesTask } from "./sales-entry-summary";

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
    const done = task.status === "done" && !!sale;
    const canEdit = !!data?.can_edit;

    return (
        <div className={cn("flex flex-col gap-3 border-l-4 border-l-violet-500 p-3.5 sm:flex-row sm:items-center sm:justify-between", SALES_ENTRY_ROW_CLASS, className)}>
            <div className="flex min-w-0 flex-1 items-start gap-2.5">
                <div className="mt-0.5 shrink-0">
                    {done
                        ? <CheckCircle2 className="h-4.5 w-4.5 text-emerald-500" />
                        : <Receipt className="h-4.5 w-4.5 text-violet-500" />}
                </div>
                <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                        <p className="text-xs font-bold text-violet-900 dark:text-violet-100">{task.task_text}</p>
                        <SalesEntryChip />
                        <span className="inline-flex items-center rounded border border-[hsl(var(--warning))]/30 bg-[hsl(var(--warning-light))] px-1 py-0.5 text-[10px] font-black uppercase text-[hsl(var(--warning-fg))]">
                            Required
                        </span>
                        {sale?.variance_flagged && data?.variance && <SalesMismatchBadge amount={data.variance.drawer_variance} />}
                    </div>
                    {task.instructions && <p className="text-[10px] text-slate-500">{task.instructions}</p>}
                    <p className={cn("text-[10px] font-semibold", done ? "text-emerald-600" : "text-violet-600")}>
                        {done
                            ? <>Submitted {formatWhen(sale?.submitted_at)}{sale?.edit_count ? ` · edited ${sale.edit_count}×` : ""}{sale?.locked_at ? " · locked" : canEdit ? " · you can still edit until you clock out" : ""}</>
                            : "Not submitted — you cannot clock out until you do."}
                    </p>
                </div>
            </div>

            <button
                type="button"
                onClick={() => setOpen(true)}
                className={cn(
                    "shrink-0 self-end rounded-lg px-3 py-1.5 text-[11px] font-black uppercase tracking-wider shadow-sm transition-all sm:self-center",
                    done
                        ? "border border-violet-300 bg-white text-violet-700 hover:bg-violet-50"
                        : "bg-violet-600 text-white hover:bg-violet-700",
                )}
            >
                {done ? (canEdit ? "View / Edit" : "View") : "Enter Sales"}
            </button>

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
