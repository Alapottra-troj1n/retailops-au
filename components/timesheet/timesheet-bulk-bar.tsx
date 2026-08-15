"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { CheckCircle, XCircle, X } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Bulk action bar for the timesheet list.
 *
 * Appears only once something is selected, so it costs no space the rest of the
 * time. On mobile it is fixed to the bottom of the viewport — the selection is
 * made by scrolling a long list, and a bar at the top would be off-screen by the
 * time the operator is ready to act on it.
 */
export function TimesheetBulkBar({
    selectedCount,
    selectableCount,
    onApprove,
    onReject,
    onSelectAll,
    onClear,
    pending,
}: {
    selectedCount: number;
    /** How many rows in the current view could be selected at all. */
    selectableCount: number;
    onApprove: () => void;
    onReject: () => void;
    onSelectAll: () => void;
    onClear: () => void;
    pending?: boolean;
}) {
    if (selectedCount === 0) return null;

    const allSelected = selectedCount >= selectableCount;

    return (
        <div
            role="region"
            aria-label={`${selectedCount} timesheets selected`}
            className={cn(
                /**
                 * Sits ABOVE the mobile bottom nav, not under it.
                 *
                 * This was pinned to `bottom-0` at `z-40` while the nav sits at
                 * `z-50` — so the nav painted straight over it and Approve and
                 * Reject could not be pressed at all on a phone. The offset
                 * below clears the docked nav (~3.5rem of tabs plus whatever
                 * the home indicator claims) and leaves a small gap.
                 *
                 * Rounded card rather than a full-bleed bar so it stays legible
                 * as a temporary layer sitting on top of the list.
                 */
                // Right-aligned and content-width on a phone rather than a
                // full-bleed bar, so it covers as little of the list as it can
                // while staying under the thumb. `max-w` keeps it inside the
                // viewport once the count and both actions are in it.
                "fixed right-3 z-40 max-w-[calc(100%-1.5rem)] rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-3 shadow-lg",
                "bottom-[calc(4.25rem+env(safe-area-inset-bottom))]",
                // No `relative` here: it and `fixed` both set `position`, and
                // Tailwind emits `relative` later, so adding it silently dropped
                // the bar out of fixed positioning and into the page flow. The
                // corner dismiss does not need it — `fixed` is already a
                // positioned ancestor, and it is `lg:hidden`, so it never has to
                // anchor to the static desktop layout.
                "lg:static lg:right-auto lg:bottom-auto lg:z-auto lg:mb-3 lg:max-w-none lg:rounded-xl lg:p-2.5 lg:shadow-sm"
            )}
        >
            {/* Dismiss sits OUTSIDE the panel, above its top-right corner, so it
                takes none of the action row's width — at 390px that row has none
                to spare with Reject and Approve in it.
                No `relative` needed on the parent: the panel is already `fixed`,
                which is a positioned ancestor. */}
            <Button
                variant="ghost"
                size="icon"
                onClick={onClear}
                aria-label="Clear selection"
                className={cn(
                    // -top-12 not -top-11: `top` is measured from the padding box,
                    // so a 44px button at -44px still lapped the panel's 1px
                    // border. This leaves a clean gap above it.
                    "absolute -top-12 right-0 z-10 h-11 w-11",
                    "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
                    "lg:hidden"
                )}
            >
                <X size={18} aria-hidden="true" />
            </Button>

            <div className="flex items-center gap-2">
                <span
                    // Announced as a whole phrase rather than a bare number, and
                    // without stealing focus from the list.
                    role="status"
                    aria-atomic="true"
                    className="shrink-0 text-sm font-bold"
                >
                    {selectedCount} selected
                </span>

                {!allSelected && selectableCount > selectedCount && (
                    <Button variant="ghost" size="sm" onClick={onSelectAll} className="h-11 shrink-0 px-2 text-xs">
                        Select all {selectableCount}
                    </Button>
                )}

                <div className="flex-1" />

                {/* The label is display:none below `sm`, which removes it from the
                    accessibility tree — so on a phone this was an unnamed icon
                    button that rejects timesheets. The aria-label is what a
                    screen reader actually announces here, and min-w-11 keeps it
                    a legal touch target once the text is gone. */}
                <Button
                    variant="ghost"
                    size="sm"
                    onClick={onReject}
                    loading={pending}
                    aria-label={`Reject ${selectedCount} selected timesheet${selectedCount === 1 ? "" : "s"}`}
                    className="h-11 min-w-11 gap-1.5 text-[hsl(var(--danger))]"
                >
                    <XCircle size={16} aria-hidden="true" />
                    <span className="hidden sm:inline">Reject</span>
                </Button>

                <Button
                    size="sm"
                    variant="success"
                    onClick={onApprove}
                    loading={pending}
                    aria-label={`Approve ${selectedCount} selected timesheet${selectedCount === 1 ? "" : "s"}`}
                    className="h-11 gap-1.5"
                >
                    <CheckCircle size={16} aria-hidden="true" />
                    Approve
                </Button>

                {/* Desktop counterpart of the corner dismiss above — only one of
                    the two is ever displayed, so only one is in the a11y tree. */}
                <Button
                    variant="ghost"
                    size="icon"
                    onClick={onClear}
                    aria-label="Clear selection"
                    className="hidden h-11 w-11 shrink-0 text-[hsl(var(--muted-foreground))] lg:inline-flex"
                >
                    <X size={16} aria-hidden="true" />
                </Button>
            </div>
        </div>
    );
}
