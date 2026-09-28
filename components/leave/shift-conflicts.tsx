"use client";

import { AlertTriangle, CalendarClock, CheckCircle } from "lucide-react";
import {
    Dialog, DialogContent, DialogBody, DialogHeader, DialogTitle, DialogDescription,
    DialogFooter, sheetHeaderClass,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/badge";
import { dateKey, formatLeaveDay, formatLeaveRange } from "@/lib/leave-dates";
import type { ShiftConflict } from "@/lib/leave-logic";

/**
 * The roster impact of a leave request, shown to the reviewer.
 *
 * Shared by the owner and manager Leave pages so the two twins say the same
 * thing (DESIGN.md: a change to one belongs on both). The type import from
 * lib/leave-logic is type-only — that module reaches the server Supabase
 * client and must not be pulled into a client bundle; the date wording comes
 * from lib/leave-dates, which is pure.
 */

/** "Mon 7 Sep, Tue 8 Sep" — distinct dates only. */
export function conflictDates(shifts: ShiftConflict[]): string {
    const dates = [...new Set(shifts.map(s => dateKey(s.shift_date)))].sort();
    return dates.map(d => formatLeaveDay(d, { weekday: true })).join(", ");
}

/** "09:00–17:00" from the naive business-local timestamps a shift stores. */
function timeSpan(s: ShiftConflict): string {
    const t = (v: string) => String(v ?? "").slice(11, 16);
    const a = t(s.start_time);
    const b = t(s.end_time);
    return a && b ? `${a}–${b}` : "";
}

/** The one-line warning on a pending request card. */
export function ShiftConflictNote({
    shifts,
    rosterChecked = true,
}: {
    shifts: ShiftConflict[] | undefined;
    rosterChecked?: boolean;
}) {
    if (rosterChecked === false) {
        return (
            <p className="mt-1 flex items-start gap-1.5 text-xs font-medium text-[hsl(var(--warning-fg))]">
                <AlertTriangle size={13} className="mt-px shrink-0" aria-hidden="true" />
                <span>Roster could not be checked — approving will check it again.</span>
            </p>
        );
    }
    if (!shifts || shifts.length === 0) return null;

    return (
        <p className="mt-1 flex items-start gap-1.5 text-xs font-medium text-[hsl(var(--warning-fg))]">
            <CalendarClock size={13} className="mt-px shrink-0" aria-hidden="true" />
            <span>
                Rostered on {conflictDates(shifts)} — approving releases{" "}
                {shifts.length === 1 ? "that shift" : `those ${shifts.length} shifts`}.
            </span>
        </p>
    );
}

export interface ApproveOverShiftsRequest {
    start_date: string;
    end_date: string;
    conflicting_shifts?: ShiftConflict[];
    LeaveType?: { name: string } | null;
}

/**
 * "Approve over rostered shifts?" — the decision, made with the shifts in view.
 *
 * A bottom sheet on phones and a centred panel on desktop, like every other
 * dialog on these pages. It says who, which leave, which shifts, and exactly
 * what pressing Approve does to the roster, so nothing is decided blind.
 */
export function ApproveOverShiftsDialog({
    request,
    personName,
    onClose,
    onConfirm,
    isPending = false,
}: {
    request: ApproveOverShiftsRequest | null;
    personName: string;
    onClose: () => void;
    onConfirm: () => void;
    isPending?: boolean;
}) {
    const shifts = request?.conflicting_shifts ?? [];
    const n = shifts.length;
    const one = n === 1;

    return (
        <Dialog open={!!request} onOpenChange={(next) => { if (!next && !isPending) onClose(); }}>
            <DialogContent variant="sheet" className="sm:max-w-md">
                <DialogHeader className={sheetHeaderClass}>
                    <DialogTitle className="flex items-center gap-2">
                        <CalendarClock size={18} aria-hidden="true" className="shrink-0 text-[hsl(var(--warning-fg))]" />
                        Approve over rostered {one ? "shift" : "shifts"}?
                    </DialogTitle>
                    {request && (
                        <DialogDescription className="text-xs">
                            <span className="font-semibold text-[hsl(var(--foreground))]">{personName}</span>
                            <span className="mx-1.5">·</span>
                            {request.LeaveType?.name ?? "Leave"}
                            <span className="mx-1.5">·</span>
                            {formatLeaveRange(request.start_date, request.end_date)}
                        </DialogDescription>
                    )}
                </DialogHeader>

                <DialogBody className="space-y-4 py-4">
                    <p className="text-sm text-[hsl(var(--muted-foreground))]">
                        {personName || "This person"} is rostered on{" "}
                        <span className="font-semibold text-[hsl(var(--foreground))]">
                            {one ? "1 shift" : `${n} shifts`}
                        </span>{" "}
                        during this leave. Approving takes them off {one ? "it" : "these shifts"} and leaves{" "}
                        {one ? "it" : "them"} unassigned on the roster for you to fill.
                    </p>

                    <ul className="divide-y divide-[hsl(var(--border))] rounded-lg border border-[hsl(var(--border))]">
                        {shifts.map(s => (
                            <li key={s.shift_id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                                <div className="min-w-0">
                                    <p className="text-sm font-semibold text-[hsl(var(--foreground))]">
                                        {formatLeaveDay(s.shift_date, { weekday: true, year: true })}
                                    </p>
                                    <p className="text-xs tabular-nums text-[hsl(var(--muted-foreground))]">
                                        {timeSpan(s) || "Time not set"}
                                    </p>
                                </div>
                                <StatusBadge status={s.shift_status ?? "draft"} />
                            </li>
                        ))}
                    </ul>

                    <p className="text-xs text-[hsl(var(--muted-foreground))]">
                        The {one ? "shift stays" : "shifts stay"} on the roster, unassigned — {one ? "it appears" : "they appear"} in
                        the roster&rsquo;s &ldquo;Open shifts&rdquo; row, where you can assign someone else. Rejecting leaves the
                        roster as it is.
                    </p>
                </DialogBody>

                <DialogFooter className="border-t border-[hsl(var(--border))] pt-3">
                    <Button variant="outline" className="h-11" onClick={onClose} disabled={isPending}>
                        Go back
                    </Button>
                    <Button variant="success" className="h-11 gap-1.5" onClick={onConfirm} loading={isPending}>
                        <CheckCircle size={15} aria-hidden="true" />
                        Approve and release {one ? "shift" : `${n} shifts`}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
