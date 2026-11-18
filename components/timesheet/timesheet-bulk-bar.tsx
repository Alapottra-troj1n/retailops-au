"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { CheckCircle, XCircle, X, CalendarCheck } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Bulk action bar for the timesheet views.
 *
 * Floats over the page at EVERY width rather than only on a phone.
 *
 * It used to be `fixed` below `lg` and `lg:static` above it, which meant that on
 * a desktop it was a block in the normal flow: ticking the first checkbox
 * inserted a ~56px panel above the table and pushed every row down, so the row
 * under the pointer was no longer the row you had just clicked — and clearing
 * the selection yanked it all back up. A control that exists only because rows
 * were selected must not move the rows it is describing.
 *
 * Being out of flow at all widths is also what lets the calendar view use it:
 * the grid there has no room to insert a bar between the controls and the
 * header without shifting the whole grid sideways in its scroll container.
 */
export function TimesheetBulkBar({
    selectedCount,
    selectableCount,
    onApprove,
    onReject,
    onMatchRoster,
    onSelectAll,
    onClear,
    pending,
}: {
    selectedCount: number;
    /** How many rows in the current view could be selected at all. */
    selectableCount: number;
    onApprove: () => void;
    onReject: () => void;
    /** Replace the worked hours with the rostered shift. Omit to hide it. */
    onMatchRoster?: () => void;
    /**
     * Select every selectable row in view. Omit where the view has its own
     * select-all (the list table's header checkbox) so there is one, not two.
     */
    onSelectAll?: () => void;
    onClear: () => void;
    pending?: boolean;
}) {
    if (selectedCount === 0) return null;

    const allSelected = selectedCount >= selectableCount;

    return (
        // A full-width, non-interactive rail that only centres the panel. The
        // rail itself must not swallow clicks — it spans the viewport, and
        // everything under it (the last table rows, the calendar's horizontal
        // scrollbar) has to stay usable while a selection is open.
        <div
            aria-hidden={false}
            className={cn(
                "pointer-events-none fixed inset-x-0 z-40 flex justify-center px-3",
                /**
                 * Sits ABOVE the mobile bottom nav, not under it.
                 *
                 * This was pinned to `bottom-0` at `z-40` while the nav sits at
                 * `z-50` — so the nav painted straight over it and Approve and
                 * Reject could not be pressed at all on a phone. The offset
                 * clears the docked nav (~3.5rem of tabs plus whatever the home
                 * indicator claims) and leaves a small gap. There is no nav to
                 * clear on a desktop, so it sits closer to the edge there.
                 */
                "bottom-[calc(4.25rem+env(safe-area-inset-bottom))] lg:bottom-6"
            )}
        >
            <div
                role="region"
                aria-label={`${selectedCount} timesheets selected`}
                className={cn(
                    "pointer-events-auto flex max-w-[calc(100%-1.5rem)] flex-wrap items-center justify-center gap-1.5 sm:gap-2",
                    // Wraps rather than overflows. Five controls plus a count do
                    // not fit across a 390px phone, and every one of them is
                    // shrink-0 — so without this the panel ran off both edges
                    // and Approve went with it.

                    // Rounded card rather than a full-bleed bar so it stays
                    // legible as a temporary layer sitting on top of the list.
                    "rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-2.5 shadow-lg",
                    // Rises into place instead of appearing. The panel is the
                    // only feedback that a checkbox did anything, so it has to
                    // be noticed — but it is also covering the page, so it
                    // arrives quickly and quietly.
                    "animate-in fade-in slide-in-from-bottom-2 duration-150"
                )}
            >
                <span
                    // Announced as a whole phrase rather than a bare number, and
                    // without stealing focus from the list.
                    role="status"
                    aria-atomic="true"
                    className="shrink-0 pl-1 text-sm font-bold"
                >
                    {selectedCount} selected
                </span>

                {onSelectAll && !allSelected && selectableCount > selectedCount && (
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={onSelectAll}
                        aria-label={`Select all ${selectableCount} timesheets`}
                        className="h-11 shrink-0 px-2 text-xs"
                    >
                        {/* "All 47" on a phone, spelled out from `sm` up. The
                            count is the part worth the pixels — it is what tells
                            you how much bigger the selection is about to get. */}
                        <span className="hidden sm:inline">Select all&nbsp;</span>
                        <span className="sm:hidden">All&nbsp;</span>
                        {selectableCount}
                    </Button>
                )}

                {/*
                  Correcting the hours sits BEFORE deciding on them, because that
                  is the order the work happens in: a fortnight is matched to the
                  roster where attendance was missed, and then approved. Putting
                  it after Approve would put the fix on the far side of the
                  button that locks the record against being fixed.

                  Ghost, not filled: it overwrites recorded hours, so it should
                  not be the thing the eye lands on first in a bar whose main job
                  is approving.
                */}
                {onMatchRoster && (
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={onMatchRoster}
                        loading={pending}
                        aria-label={`Match ${selectedCount} selected timesheet${selectedCount === 1 ? "" : "s"} to the rostered hours`}
                        title="Replace the worked hours with the rostered shift"
                        className="h-11 min-w-11 shrink-0 gap-1.5"
                    >
                        <CalendarCheck size={16} aria-hidden="true" />
                        <span className="hidden sm:inline">Match roster</span>
                    </Button>
                )}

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
                    className="h-11 min-w-11 shrink-0 gap-1.5 text-[hsl(var(--danger))]"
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
                    className="h-11 shrink-0 gap-1.5"
                >
                    <CheckCircle size={16} aria-hidden="true" />
                    Approve
                </Button>

                {/* Dismiss is inside the panel now, at every width. The old
                    mobile version hung above the top-right corner as a separate
                    absolutely-positioned button, which only worked because the
                    panel was right-aligned; centred, it floated over the page
                    with nothing under it. */}
                <Button
                    variant="ghost"
                    size="icon"
                    onClick={onClear}
                    aria-label="Clear selection"
                    className="h-11 w-11 shrink-0 text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                >
                    <X size={16} aria-hidden="true" />
                </Button>
            </div>
        </div>
    );
}
