"use client";

import React from "react";
import {
    Dialog,
    DialogContent,
    DialogBody,
    DialogHeader,
    DialogTitle,
    DialogDescription,
} from "@/components/ui/dialog";
import { ShiftFormPanel, type ShiftRecord } from "./shift-form-panel";

/**
 * Add a day's clerks, or correct one of them, in a dialog.
 *
 * Form only. Listing, editing and deleting live on the saved-shifts table on
 * the page behind it — putting them here meant saving a shift dropped you into
 * a management screen you had not asked for.
 *
 * Saving closes the dialog and returns you to the page, where the new rows are
 * already in the table.
 */

function humanDate(dateKey: string): string {
    const [y, m, d] = dateKey.split("-").map(Number);
    return new Date(y, m - 1, d).toLocaleDateString("en-AU", {
        weekday: "long",
        day: "numeric",
        month: "long",
        year: "numeric",
    });
}

interface ShiftFormDialogProps {
    /** Non-null while open. For a new shift, the date to start on. */
    tradingDate: string | null;
    /** Present when correcting an existing shift. */
    shift?: ShiftRecord | null;
    onClose: () => void;
}

export function ShiftFormDialog({ tradingDate, shift, onClose }: ShiftFormDialogProps) {
    const open = !!tradingDate;
    const editing = !!shift;

    return (
        <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
            {/* Wider while adding: that form is a row per clerk across six
                columns, and squeezing it into the edit form's width turns the
                money inputs into boxes too narrow to read a total in. */}
            <DialogContent variant="sheet" className={editing ? "sm:max-w-2xl" : "sm:max-w-4xl"}>
                <DialogHeader>
                    <DialogTitle>{editing ? "Edit sales" : "Add Daily Sales"}</DialogTitle>

                    {/* When adding, the date is an editable field a few lines
                        down — printing it here as well said the same thing
                        twice, and the copy could not be changed while the field
                        could. Kept for screen readers, which need a described-by
                        target on the dialog. Editing still shows it: there the
                        heading has to say WHICH saved shift is open. */}
                    <DialogDescription className={editing ? undefined : "sr-only"}>
                        {shift
                            ? `${shift.operator_label} · ${humanDate(shift.trading_date)}`
                            : "Record each clerk's takings for one trading day."}
                    </DialogDescription>
                </DialogHeader>

                <DialogBody>
                    {tradingDate && (
                        <ShiftFormPanel
                            // Remounts between shifts so the form never opens
                            // showing the previous record's figures.
                            key={shift?.shift_sale_id ?? `new-${tradingDate}`}
                            tradingDate={tradingDate}
                            shift={shift ?? null}
                            onSaved={onClose}
                            onCancel={onClose}
                        />
                    )}
                </DialogBody>
            </DialogContent>
        </Dialog>
    );
}
