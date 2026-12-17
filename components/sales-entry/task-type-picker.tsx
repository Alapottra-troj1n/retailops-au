"use client";

import { Check, ClipboardCheck, ListChecks, Receipt } from "lucide-react";
import { cn } from "@/lib/utils";
import { NewFeatureBadge } from "./sales-entry-badges";
import type { NewFeature } from "@/lib/new-features";

/* ============================================
   The "Task Type" choice in Task Management's Add Task dialog.

   A radio list rather than a <select>, so each type can say what it does
   and Sales Entry can carry its New badge. Theme tokens only: the selected
   row is the selected-tab treatment (Roster Blue Wash, a Roster Blue edge,
   a filled blue check); unselected rows are plain cards with a hairline.
   Stacked rows, not columns: the dialog is 512px at most, and three columns
   left the descriptions wrapping one word per line.
   ============================================ */

export type PickableTaskType = "task" | "compliance_log" | "sales_entry";

const OPTIONS: Array<{
    value: PickableTaskType;
    label: string;
    description: string;
    icon: typeof Receipt;
    /** Shows a NEW badge for 30 days after this feature's release. */
    newFeature?: NewFeature;
}> = [
    { value: "task", label: "Standard task", description: "Tick it off on the shift, with an optional photo.", icon: ListChecks },
    { value: "compliance_log", label: "Compliance log", description: "Opens a compliance form for the person to fill in.", icon: ClipboardCheck },
    {
        value: "sales_entry",
        label: "Sales entry",
        description: "Photograph the end-of-shift docket and safe-drop slip; the figures are read automatically. Required before clock-out.",
        icon: Receipt,
        newFeature: "sales_entry",
    },
];

export function TaskTypePicker({
    value,
    onChange,
    disabledTypes = [],
    disabledReason,
}: {
    value: PickableTaskType;
    onChange: (value: PickableTaskType) => void;
    /** Types that cannot be chosen here, e.g. Sales entry on an order template. */
    disabledTypes?: PickableTaskType[];
    disabledReason?: string;
}) {
    return (
        <div className="space-y-2" role="radiogroup" aria-label="Task type">
            {OPTIONS.map((o) => {
                const active = value === o.value;
                const disabled = disabledTypes.includes(o.value);
                const Icon = o.icon;
                return (
                    <button
                        key={o.value}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        aria-disabled={disabled || undefined}
                        disabled={disabled}
                        title={disabled ? disabledReason : undefined}
                        onClick={() => onChange(o.value)}
                        className={cn(
                            "flex w-full items-center gap-3 rounded-xl border px-3 py-3 text-left transition-colors duration-150",
                            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--brand))]/20 focus-visible:ring-offset-2",
                            active
                                ? "border-[hsl(var(--brand))] bg-[hsl(var(--brand-light))]"
                                : "border-[hsl(var(--border))] bg-[hsl(var(--card))] hover:border-[hsl(var(--brand))]/40 hover:bg-[hsl(var(--muted))]/50",
                            disabled && "cursor-not-allowed opacity-50 hover:border-[hsl(var(--border))] hover:bg-[hsl(var(--card))]",
                        )}
                    >
                        <span
                            className={cn(
                                "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg",
                                active
                                    ? "bg-[hsl(var(--brand))] text-white"
                                    : "bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))]",
                            )}
                        >
                            <Icon size={18} aria-hidden="true" />
                        </span>

                        <span className="min-w-0 flex-1">
                            <span className="flex items-center gap-1.5">
                                <span className={cn(
                                    "text-sm font-semibold",
                                    active ? "text-[hsl(var(--brand))]" : "text-[hsl(var(--foreground))]",
                                )}>
                                    {o.label}
                                </span>
                                {o.newFeature && <NewFeatureBadge feature={o.newFeature} />}
                            </span>
                            <span className="mt-0.5 block text-xs leading-snug text-[hsl(var(--muted-foreground))]">
                                {disabled && disabledReason ? disabledReason : o.description}
                            </span>
                        </span>

                        {/* Radio mark: a filled blue check when chosen, a hairline ring when not. */}
                        <span
                            aria-hidden="true"
                            className={cn(
                                "flex h-5 w-5 shrink-0 items-center justify-center rounded-full border",
                                active
                                    ? "border-[hsl(var(--brand))] bg-[hsl(var(--brand))] text-white"
                                    : "border-[hsl(var(--border))] bg-[hsl(var(--card))]",
                            )}
                        >
                            {active && <Check size={12} strokeWidth={3} />}
                        </span>
                    </button>
                );
            })}
        </div>
    );
}
