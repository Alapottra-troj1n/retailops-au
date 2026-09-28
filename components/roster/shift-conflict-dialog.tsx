"use client";

import React from "react";
import { format } from "date-fns";
import { AlertTriangle } from "lucide-react";

import { Dialog, DialogContent, DialogBody, DialogHeader, DialogTitle, DialogDescription, Button } from "@/components/ui";
import { toLocalDate, timeOfDay } from "@/lib/roster-view";

export interface ShiftConflict {
    shift_id?: string;
    shift_date?: string | null;
    start_time?: string | null;
    end_time?: string | null;
    shift_type?: string | null;
}

/** A 200 `{ status: 'conflict' }` reply from POST/PUT /api/shift — an overlap the user may override. */
export function isConflictResponse(data: unknown): data is { status: "conflict"; conflict?: ShiftConflict; message?: string } {
    return !!data && typeof data === "object" && (data as { status?: unknown }).status === "conflict";
}

interface ShiftConflictDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    employeeName: string;
    conflict: ShiftConflict | null;
    busy?: boolean;
    /** Re-send with force: true. Overrides the overlap only — approved leave is still refused by the API. */
    onContinue: () => void;
}

/**
 * "This person already has an overlapping shift — continue anyway?"
 * Shared by the owner and manager rosters for create, edit and drag-move, so
 * all three paths answer an overlap the same way (ROSTER_AUDIT.md 7.1, 7.9).
 */
export function ShiftConflictDialog({ open, onOpenChange, employeeName, conflict, busy, onContinue }: ShiftConflictDialogProps) {
    const day = conflict?.shift_date ? toLocalDate(conflict.shift_date) : null;
    return (
        <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
            <DialogContent variant="sheet" className="sm:max-w-md">
                <DialogBody className="space-y-4 px-4 sm:px-6 py-5 sm:py-6">
                    <div className="w-12 h-12 rounded-2xl bg-amber-100 flex items-center justify-center mx-auto">
                        <AlertTriangle className="w-6 h-6 text-amber-600" />
                    </div>

                    <DialogHeader className="text-center space-y-2 pr-0">
                        <DialogTitle className="text-lg font-bold text-gray-900">Overlapping Shift Conflict</DialogTitle>
                        <DialogDescription className="text-sm text-gray-500 leading-relaxed px-2">
                            <span className="font-semibold text-gray-800">{employeeName}</span> already has an overlapping shift.
                        </DialogDescription>
                    </DialogHeader>

                    {conflict && (
                        <div className="bg-slate-50 border border-slate-100 rounded-xl p-4 space-y-2 text-sm text-left">
                            <div className="flex justify-between text-slate-500">
                                <span>Date:</span>
                                <span className="font-medium text-slate-800">
                                    {day && !isNaN(day.getTime()) ? format(day, "EEEE, d MMMM yyyy") : conflict.shift_date}
                                </span>
                            </div>
                            <div className="flex justify-between text-slate-500">
                                <span>Shift Time:</span>
                                <span className="font-medium text-slate-800">
                                    {timeOfDay(conflict.start_time)} - {timeOfDay(conflict.end_time)}
                                </span>
                            </div>
                            <div className="flex justify-between text-slate-500">
                                <span>Type:</span>
                                <span className="capitalize font-semibold text-amber-700 bg-amber-50 px-2 py-0.5 rounded border border-amber-100 text-xs">
                                    {conflict.shift_type || "Standard"}
                                </span>
                            </div>
                        </div>
                    )}

                    <div className="text-xs text-amber-600 bg-amber-50 border border-amber-100 rounded-lg p-3 text-center font-medium">
                        Continuing will give this employee overlapping roster hours. It does not override approved leave.
                    </div>

                    <div className="grid grid-cols-2 gap-3 pt-2">
                        <Button variant="outline" className="rounded-xl h-11 font-bold border-gray-200" disabled={busy} onClick={() => onOpenChange(false)}>
                            Cancel
                        </Button>
                        <Button
                            variant="default"
                            className="rounded-xl h-11 font-bold bg-amber-600 hover:bg-amber-700 text-white shadow-lg shadow-amber-100"
                            loading={busy}
                            disabled={busy}
                            onClick={onContinue}
                        >
                            Continue Anyway
                        </Button>
                    </div>
                </DialogBody>
            </DialogContent>
        </Dialog>
    );
}
