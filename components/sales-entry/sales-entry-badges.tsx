"use client";

import { Receipt, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";

/* ============================================
   The Sales Entry task's look (migration 051)

   One colour — violet — wherever the task appears: Task Management, My
   Shifts, Attendance and the roster. Violet is unused by every other task
   state (blue is brand, green done, red required/failed, amber warning), so a
   sales task reads as its own thing at a glance.
   ============================================ */

/** Row/card highlight for a sales_entry task. */
export const SALES_ENTRY_ROW_CLASS =
    "border-violet-300 bg-gradient-to-r from-violet-50 to-fuchsia-50/40 ring-1 ring-violet-200/60 dark:border-violet-500/40 dark:from-violet-500/10 dark:to-fuchsia-500/5 dark:ring-violet-500/20";

/** "🧾 Sales Entry" — marks a task as the sales task. */
export function SalesEntryChip({ className }: { className?: string }) {
    return (
        <span
            className={cn(
                "inline-flex items-center gap-1 rounded border border-violet-300 bg-violet-100 px-1.5 py-0.5 text-[9px] font-black uppercase tracking-wider text-violet-700 dark:border-violet-500/40 dark:bg-violet-500/20 dark:text-violet-200",
                className,
            )}
        >
            <Receipt size={10} />
            Sales Entry
        </span>
    );
}

/** "NEW" — flags the feature in Task Management while it is fresh. */
export function NewFeatureBadge({ className }: { className?: string }) {
    return (
        <span
            className={cn(
                "inline-flex items-center gap-0.5 rounded-full bg-gradient-to-r from-violet-600 to-fuchsia-500 px-1.5 py-0.5 text-[9px] font-black uppercase tracking-wider text-white shadow-sm",
                className,
            )}
        >
            <Sparkles size={9} />
            New
        </span>
    );
}

/** "$2.00 mismatch" — red when the safe drop is out by the threshold or more. */
export function SalesMismatchBadge({ amount, className }: { amount: number; className?: string }) {
    return (
        <span
            className={cn(
                "inline-flex items-center gap-1 rounded border border-rose-300 bg-rose-100 px-1.5 py-0.5 text-[9px] font-black uppercase tracking-wider text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/20 dark:text-rose-200",
                className,
            )}
        >
            ${Math.abs(amount).toFixed(2)} mismatch
        </span>
    );
}
