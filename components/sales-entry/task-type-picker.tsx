"use client";

import { Check, ClipboardCheck, ListChecks, Receipt } from "lucide-react";
import { cn } from "@/lib/utils";
import { NewFeatureBadge } from "./sales-entry-badges";

/* ============================================
   The "Task Type" choice in Task Management's Add Task dialog.

   Cards rather than a <select> so the Sales Entry type can carry its NEW
   badge and its own colour — a native <option> can show neither.
   ============================================ */

export type PickableTaskType = "task" | "compliance_log" | "sales_entry";

const OPTIONS: Array<{
    value: PickableTaskType;
    label: string;
    description: string;
    icon: typeof Receipt;
}> = [
    { value: "task", label: "Standard Task", description: "Tick it off, with an optional photo.", icon: ListChecks },
    { value: "compliance_log", label: "Compliance Log", description: "Opens a compliance form to fill in.", icon: ClipboardCheck },
    {
        value: "sales_entry",
        label: "Sales Entry",
        description: "Photo of the end-of-shift docket — AI reads the sales. Required before clock-out.",
        icon: Receipt,
    },
];

export function TaskTypePicker({
    value,
    onChange,
}: {
    value: PickableTaskType;
    onChange: (value: PickableTaskType) => void;
}) {
    return (
        <div className="grid gap-2.5 sm:grid-cols-3" role="radiogroup" aria-label="Task type">
            {OPTIONS.map((o) => {
                const active = value === o.value;
                const isSales = o.value === "sales_entry";
                const Icon = o.icon;
                return (
                    <button
                        key={o.value}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        onClick={() => onChange(o.value)}
                        className={cn(
                            "relative flex flex-col items-start gap-2 rounded-xl border-2 p-3 text-left transition-all",
                            "focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[hsl(var(--card))]",
                            // Selected = a solid fill with white text, so the choice reads at a
                            // glance in light and dark. Unselected = the plain card surface.
                            active
                                ? isSales
                                    ? "border-violet-600 bg-violet-600 text-white shadow-md shadow-violet-600/25 focus-visible:ring-violet-400"
                                    : "border-[hsl(var(--brand))] bg-[hsl(var(--brand))] text-white shadow-md shadow-[hsl(var(--brand))]/25 focus-visible:ring-[hsl(var(--brand))]/50"
                                : isSales
                                    ? "border-violet-300 bg-[hsl(var(--card))] text-[hsl(var(--foreground))] hover:border-violet-500 hover:bg-violet-50 focus-visible:ring-violet-400 dark:border-violet-500/50 dark:hover:bg-violet-500/10"
                                    : "border-[hsl(var(--border))] bg-[hsl(var(--card))] text-[hsl(var(--foreground))] hover:border-[hsl(var(--brand))]/60 hover:bg-[hsl(var(--muted))]/40 focus-visible:ring-[hsl(var(--brand))]/50",
                        )}
                    >
                        <div className="flex w-full items-center justify-between gap-2">
                            {/* Icon chip: white on the filled card, tinted on the plain one. */}
                            <span
                                className={cn(
                                    "flex h-7 w-7 items-center justify-center rounded-lg",
                                    active
                                        ? "bg-white/20 text-white"
                                        : isSales
                                            ? "bg-violet-100 text-violet-700 dark:bg-violet-500/20 dark:text-violet-200"
                                            : "bg-[hsl(var(--muted))] text-[hsl(var(--foreground))]/70",
                                )}
                            >
                                <Icon size={16} />
                            </span>
                            {/* Radio mark: a check when chosen, an empty ring when not. */}
                            <span
                                aria-hidden
                                className={cn(
                                    "flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2",
                                    active
                                        ? "border-white bg-white"
                                        : "border-[hsl(var(--border))] dark:border-slate-500",
                                )}
                            >
                                {active && <Check size={12} strokeWidth={3.5} className={isSales ? "text-violet-600" : "text-[hsl(var(--brand))]"} />}
                            </span>
                        </div>

                        <span className="flex flex-wrap items-center gap-1.5 text-sm font-black leading-tight">
                            {o.label}
                            {isSales && <NewFeatureBadge className={active ? "bg-none bg-white text-violet-700 shadow-none" : undefined} />}
                        </span>
                        <span className={cn(
                            "text-[11px] font-medium leading-snug",
                            active ? "text-white/90" : "text-[hsl(var(--foreground))]/70",
                        )}>
                            {o.description}
                        </span>
                    </button>
                );
            })}
        </div>
    );
}
