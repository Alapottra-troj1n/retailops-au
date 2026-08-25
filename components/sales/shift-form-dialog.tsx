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
 * Add or correct one shift, in a dialog.
 *
 * Form only. Listing, editing and deleting live on the saved-shifts table on
 * the page behind it — putting them here meant saving a shift dropped you into
 * a management screen you had not asked for.
 *
 * Saving closes the dialog and returns you to the page, where the new row is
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
            <DialogContent variant="sheet" className="sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>{editing ? "Edit shift" : "Add shift"}</DialogTitle>
                    <DialogDescription>
                        {shift
                            ? `${shift.operator_label} · ${humanDate(shift.trading_date)}`
                            : tradingDate
                                ? humanDate(tradingDate)
                                : ""}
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
