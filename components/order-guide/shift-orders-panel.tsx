"use client";

import * as React from "react";
import { ChevronDown, ChevronRight, PackageCheck } from "lucide-react";
import { cn } from "@/lib/utils";
import type { OrderReportRow } from "./order-report-detail-dialog";

/* ============================================
   ShiftOrdersPanel — the orders placed from a shift, under its task list

   Sits pinned below the tasks list in the Edit Shift dialog. It is listed on
   its own, not only on ordering tasks: the daily order is usually placed from
   the ordering screen with the shift attached, and the shift may carry no
   ordering task row at all — so the tasks list alone would never show it.

   Folded by default. The tasks are why the dialog opened, and the checklist
   tab has a fixed height: four orders laid out in full left a fourteen-task
   list two rows tall on a phone. The folded strip keeps the count and the
   category names in view so nothing is hidden silently; one tap unfolds the
   list, which is capped and scrolls on its own rather than pushing the tasks
   further up. Each order is one full-width row, so the tap target on a phone
   is the row rather than a ten-pixel link at its edge.
   ============================================ */

/** Past this many rows the unfolded list scrolls inside its own box. */
const LIST_MAX_CLASS = "max-h-56";

const TIME = { hour: "numeric", minute: "2-digit" } as const;

export function ShiftOrdersPanel({
    reports,
    onView,
    className,
}: {
    reports: OrderReportRow[];
    onView: (report: OrderReportRow) => void;
    className?: string;
}) {
    const [open, setOpen] = React.useState(false);
    const listId = React.useId();

    if (reports.length === 0) return null;

    // Task orders first, then manual ones; newest first within each. A manual
    // order and a task order of the same category are separate records
    // (migration 067), so the label is what tells the two apart.
    const sorted = [...reports].sort((a, b) =>
        Number(!!a.manual) - Number(!!b.manual) || Date.parse(b.confirmedAt) - Date.parse(a.confirmedAt)
    );
    const manualCount = reports.filter(r => r.manual).length;
    const names = sorted.map(r => (r.manual ? `${r.categoryName} (manual)` : r.categoryName)).join(", ");

    return (
        <div className={cn("overflow-hidden rounded-2xl border border-slate-100 bg-white shadow-sm", className)}>
            <button
                type="button"
                onClick={() => setOpen(v => !v)}
                aria-expanded={open}
                aria-controls={listId}
                className={cn(
                    "flex min-h-11 w-full items-center gap-3 px-4 py-2 text-left transition-colors hover:bg-slate-50 active:bg-slate-100",
                    open && "border-b border-slate-100 bg-slate-50/50",
                )}
            >
                <PackageCheck size={14} aria-hidden="true" className="shrink-0 text-[hsl(var(--brand))]" />
                <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                        <span className="text-xs font-black uppercase tracking-wider text-slate-700">Orders placed</span>
                        <span className="rounded-md bg-slate-200/50 px-1.5 py-0.5 text-[10px] font-black tracking-tight text-slate-600">
                            {reports.length}
                        </span>
                        {manualCount > 0 && (
                            <span className="rounded-md bg-[hsl(var(--brand-light))] px-1.5 py-0.5 text-[10px] font-black tracking-tight text-[hsl(var(--brand))]">
                                {manualCount} manual
                            </span>
                        )}
                    </span>
                    {/* The names stay readable while folded: a manager scanning
                        the shift should not need to unfold to learn that the
                        meat order went out. */}
                    {!open && (
                        <span className="mt-0.5 block truncate text-[10px] font-medium text-slate-400">{names}</span>
                    )}
                </span>
                <span className="inline-flex shrink-0 items-center gap-1 text-[10px] font-bold text-[hsl(var(--brand))]">
                    {open ? "Hide" : "Show"}
                    <ChevronDown
                        size={14}
                        aria-hidden="true"
                        className={cn("transition-transform duration-200", open && "rotate-180")}
                    />
                </span>
            </button>

            {open && (
                <ul id={listId} className={cn("divide-y divide-slate-50 overflow-y-auto overscroll-contain", LIST_MAX_CLASS)}>
                    {sorted.map(r => {
                        const sent = r.items.filter(i => i.completed && i.quantity > 0).length;
                        const at = new Date(r.confirmedAt).toLocaleTimeString("en-AU", TIME);
                        return (
                            <li key={r.id}>
                                <button
                                    type="button"
                                    onClick={() => onView(r)}
                                    className="flex min-h-13 w-full items-center gap-3 px-4 py-2 text-left transition-colors hover:bg-slate-50 active:bg-slate-100"
                                >
                                    <span className="min-w-0 flex-1">
                                        <span className="flex min-w-0 items-center gap-1.5">
                                            <span className="truncate text-xs font-bold text-slate-700">{r.categoryName}</span>
                                            <span
                                                className={cn(
                                                    "shrink-0 rounded px-1.5 py-0.5 text-[9px] font-black uppercase tracking-wider",
                                                    r.manual
                                                        ? "bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))]"
                                                        : "bg-slate-100 text-slate-500"
                                                )}
                                            >
                                                {r.manual ? "Manual order" : "Task order"}
                                            </span>
                                        </span>
                                        <span className="block text-[10px] text-slate-400">
                                            {at}
                                            {" · "}{sent} of {r.items.length} products
                                            {r.confirmedByUserName ? ` · ${r.confirmedByUserName}` : ""}
                                        </span>
                                    </span>
                                    <span className="inline-flex shrink-0 items-center gap-0.5 text-[10px] font-bold text-[hsl(var(--brand))]">
                                        View
                                        <ChevronRight size={14} aria-hidden="true" />
                                    </span>
                                </button>
                            </li>
                        );
                    })}
                </ul>
            )}
        </div>
    );
}
