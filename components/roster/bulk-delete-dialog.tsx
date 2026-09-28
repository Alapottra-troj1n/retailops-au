"use client";

import React from "react";
import { AlertTriangle, Trash2 } from "lucide-react";

import {
    Dialog, DialogContent, DialogBody, DialogHeader, DialogTitle, DialogDescription,
    DialogFooter, Button, sheetHeaderClass,
} from "@/components/ui";
import { cn } from "@/lib/utils";
import { businessNow, hasShiftStarted } from "@/lib/business-time";
import { useBusinessTimezone } from "@/lib/timezone-context";

interface SelectedShift {
    shift_id: string;
    shift_status?: string | null;
    shift_date: string;
    start_time: string;
    end_time: string;
    Employee?: { first_name?: string | null; last_name?: string | null } | null;
}

const timeOf = (iso: string) => iso?.split("T")[1]?.substring(0, 5) ?? "";
const dayOf = (iso: string) => {
    const [y, m, dd] = String(iso ?? "").slice(0, 10).split("-").map(Number);
    const d = new Date(y, (m || 1) - 1, dd || 1);
    return isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" });
};
const whoOf = (s: SelectedShift) =>
    `${s.Employee?.first_name ?? ""} ${s.Employee?.last_name ?? ""}`.trim() || "Unassigned";

interface BulkDeleteDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    shifts: SelectedShift[];
    busy?: boolean;
    /** Receives exactly the ids listed in the dialog, so the action matches what was shown. */
    onConfirm: (shiftIds: string[]) => void;
}

/** Confirmation for deleting every selected shift at once. */
export function BulkDeleteDialog({ open, onOpenChange, shifts, busy, onConfirm }: BulkDeleteDialogProps) {
    const { businessTimezone } = useBusinessTimezone();
    // Shift times are the business's wall clock, so "started" is judged on
    // that clock, not the viewer's (ROSTER_AUDIT.md 9.11).
    const nowLocal = businessNow(businessTimezone);
    const published = shifts.filter(s => s.shift_status === "published");
    // Mirrors the API guard so the count shown matches what will actually happen.
    const started = published.filter(s => hasShiftStarted(s, nowLocal));
    const deletable = shifts.length - started.length;

    return (
        <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
            <DialogContent variant="sheet" className="sm:max-w-md">
                <DialogHeader className={sheetHeaderClass}>
                    <DialogTitle className="flex items-center gap-2 text-lg font-bold text-red-600">
                        <AlertTriangle size={18} />
                        Delete {shifts.length} selected shift{shifts.length === 1 ? "" : "s"}?
                    </DialogTitle>
                    <DialogDescription className="text-xs text-slate-500">
                        This cannot be undone.
                    </DialogDescription>
                </DialogHeader>

                <DialogBody className="space-y-3 text-sm text-slate-600">
                    {/* Name every shift so a look-alike duplicate is never confused with the original. */}
                    <ul className="max-h-56 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-100 bg-slate-50/60 text-xs">
                        {shifts.map((s) => {
                            const isStarted = started.includes(s);
                            return (
                                <li key={s.shift_id} className={cn("flex items-center justify-between gap-3 px-3 py-2", isStarted && "opacity-50 line-through")}>
                                    <span className="min-w-0 truncate font-semibold text-slate-700">{whoOf(s)}</span>
                                    <span className="shrink-0 tabular-nums text-slate-500">
                                        {dayOf(s.shift_date)} · {timeOf(s.start_time)}–{timeOf(s.end_time)}
                                    </span>
                                    <span className={cn(
                                        "shrink-0 rounded-full px-1.5 py-0.5 text-[9px] font-black uppercase tracking-wider",
                                        s.shift_status === "published" ? "bg-emerald-100 text-emerald-700" : "bg-amber-100 text-amber-700"
                                    )}>
                                        {s.shift_status === "published" ? "Published" : "Draft"}
                                    </span>
                                </li>
                            );
                        })}
                    </ul>
                    {published.length > 0 && (
                        <p>
                            <span className="font-semibold text-slate-800">{published.length}</span> of these{" "}
                            {published.length === 1 ? "is" : "are"} published — the rostered employee{published.length === 1 ? "" : "s"} will be notified that the shift was removed.
                        </p>
                    )}
                    {started.length > 0 && (
                        <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-medium text-amber-700">
                            {started.length} published shift{started.length === 1 ? " has" : "s have"} already started and will be skipped, not deleted.
                        </p>
                    )}
                    {deletable === 0 && (
                        <p className="text-xs font-semibold text-slate-500">Nothing here can be deleted.</p>
                    )}
                </DialogBody>

                <DialogFooter>
                    <Button
                        type="button"
                        variant="outline"
                        disabled={busy}
                        onClick={() => onOpenChange(false)}
                        className="h-11 sm:h-10 w-full sm:w-auto rounded-xl"
                    >
                        Cancel
                    </Button>
                    <Button
                        type="button"
                        variant="danger"
                        disabled={busy || deletable === 0}
                        loading={busy}
                        onClick={() => onConfirm(shifts.filter(s => !started.includes(s)).map(s => s.shift_id))}
                        className="h-11 sm:h-10 w-full sm:w-auto rounded-xl"
                    >
                        <Trash2 size={14} /> Delete {deletable} shift{deletable === 1 ? "" : "s"}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
