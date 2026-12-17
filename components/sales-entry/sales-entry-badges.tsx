"use client";

import { Receipt } from "lucide-react";
import { cn } from "@/lib/utils";
import { isNewFeature, type NewFeature } from "@/lib/new-features";

/* ============================================
   The Sales Entry task's look (migration 051)

   Theme tokens only (DESIGN.md: "The One Blue Rule", "The Token Rule").
   A sales task is marked the way the app marks anything that wants
   attention but is not a status: Roster Blue at a low wash with a 30%
   border — the same treatment as the "next shift" card. Status hues stay
   for status: the mismatch badge is the rejected chip, nothing else is red.
   ============================================ */

/** Row/card highlight for a sales_entry task: a 1px blue edge over a 5% wash. */
export const SALES_ENTRY_ROW_CLASS =
    "border-[hsl(var(--brand))]/30 bg-[hsl(var(--brand))]/[0.04]";

/** "Sales Entry" — the default chip (Roster Blue Wash + Roster Blue). */
export function SalesEntryChip({ className }: { className?: string }) {
    return (
        <span
            className={cn(
                "inline-flex items-center gap-1 rounded-full bg-[hsl(var(--brand-light))] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[hsl(var(--brand))]",
                className,
            )}
        >
            <Receipt size={11} aria-hidden="true" />
            Sales Entry
        </span>
    );
}

/**
 * "New" — a solid Roster Blue pill, like the count badge on a selected tab.
 * Shown for 30 days after the feature's release (lib/new-features.ts), then nothing.
 */
export function NewFeatureBadge({ feature, className }: { feature: NewFeature; className?: string }) {
    if (!isNewFeature(feature)) return null;
    return (
        <span
            className={cn(
                "inline-flex items-center rounded-full bg-[hsl(var(--brand))] px-1.5 py-px text-[9px] font-black uppercase leading-[14px] tracking-wider text-white",
                className,
            )}
        >
            New
        </span>
    );
}

/** "$3.00 mismatch" — the rejected chip: rose wash, rose text tone. */
export function SalesMismatchBadge({ amount, className }: { amount: number; className?: string }) {
    return (
        <span
            className={cn(
                "inline-flex items-center rounded-full bg-[hsl(var(--danger-light))] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider tabular-nums text-[hsl(var(--danger-fg))]",
                className,
            )}
        >
            ${Math.abs(amount).toFixed(2)} mismatch
        </span>
    );
}
