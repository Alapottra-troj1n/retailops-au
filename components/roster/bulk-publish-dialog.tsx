"use client";

import React from "react";
import { Bell } from "lucide-react";

import {
    Dialog, DialogContent, DialogBody, DialogHeader, DialogTitle, DialogDescription,
    DialogFooter, Button, sheetHeaderClass,
} from "@/components/ui";

interface SelectedShift {
    shift_id: string;
    shift_status?: string | null;
    shift_date: string;
    start_time: string;
    end_time: string;
    employee_id?: string | null;
    Employee?: { first_name?: string | null; last_name?: string | null } | null;
}

interface BulkPublishDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    shifts: SelectedShift[];
    busy?: boolean;
    /** Receives exactly the draft ids listed in the dialog, so the action matches what was shown. */
    onConfirm: (draftIds: string[]) => void;
}

const timeOf = (iso: string) => iso?.split("T")[1]?.substring(0, 5) ?? "";
const dayOf = (iso: string) => {
    const d = new Date((iso?.split("T")[0] ?? iso) + "T00:00:00");
    return isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" });
};
const whoOf = (s: SelectedShift) =>
    `${s.Employee?.first_name ?? ""} ${s.Employee?.last_name ?? ""}`.trim() || "Unassigned";

/** Confirmation for publishing every selected draft shift at once. */
export function BulkPublishDialog({ open, onOpenChange, shifts, busy, onConfirm }: BulkPublishDialogProps) {
    const drafts = shifts.filter(s => s.shift_status !== "published");
    const alreadyPublished = shifts.length - drafts.length;
    const notified = drafts.filter(s => s.employee_id).length;
    const unassigned = drafts.length - notified;

    return (
        <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
            <DialogContent variant="sheet" className="sm:max-w-md">
                <DialogHeader className={sheetHeaderClass}>
                    <DialogTitle className="flex items-center gap-2 text-lg font-bold text-slate-800">
                        <Bell size={18} className="text-[hsl(var(--brand))]" />
                        Publish {drafts.length} draft shift{drafts.length === 1 ? "" : "s"}?
                    </DialogTitle>
                    <DialogDescription className="text-xs text-slate-500">
                        {notified > 0
                            ? `${notified} employee shift${notified === 1 ? "" : "s"} will be sent to the rostered staff.`
                            : "Nothing here is assigned yet, so no one will be notified."}
                        {unassigned > 0 && notified > 0 && ` ${unassigned} unassigned shift${unassigned === 1 ? "" : "s"} will simply go live.`}
                    </DialogDescription>
                </DialogHeader>

                <DialogBody className="space-y-3 text-sm text-slate-600">
                    <ul className="max-h-56 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-100 bg-slate-50/60 text-xs">
                        {drafts.map((s) => (
                            <li key={s.shift_id} className="flex items-center justify-between gap-3 px-3 py-2">
                                <span className="min-w-0 truncate font-semibold text-slate-700">{whoOf(s)}</span>
                                <span className="shrink-0 tabular-nums text-slate-500">
                                    {dayOf(s.shift_date)} · {timeOf(s.start_time)}–{timeOf(s.end_time)}
                                </span>
                            </li>
                        ))}
                    </ul>
                    {alreadyPublished > 0 && (
                        <p className="text-xs text-slate-500">
                            {alreadyPublished} of the selected shift{alreadyPublished === 1 ? " is" : "s are"} already published and will be left as is.
                        </p>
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
                        disabled={busy || drafts.length === 0}
                        loading={busy}
                        onClick={() => onConfirm(drafts.map(s => s.shift_id))}
                        className="h-11 sm:h-10 w-full sm:w-auto rounded-xl bg-[hsl(var(--brand))] text-white hover:bg-[hsl(var(--brand-hover))]"
                    >
                        <Bell size={14} /> Publish {drafts.length} shift{drafts.length === 1 ? "" : "s"}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
