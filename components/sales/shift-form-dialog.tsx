"use client";

import React from "react";
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogDescription,
    sheetHeaderClass,
} from "@/components/ui/dialog";
import { ShiftFormPanel, type ShiftRecord } from "./shift-form-panel";

/**
 * A trading day's clerks, in a dialog: add them, correct one, or add another.
 *
 * ONE form for both jobs. Editing used to open a single saved record in a
 * different, one-record form, so a day recorded with only "Clerk 1" had no way
 * to gain a "Clerk 2" from Edit — the owner had to close, find the day again
 * and use Add. Now Edit opens the whole day: every saved clerk is a row you can
 * change or remove, and "Add another clerk" sits under them.
 *
 * Saving closes the dialog and returns you to the page, where the rows are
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
    /** Non-null while open: the trading day the form is about. */
    tradingDate: string | null;
    /** The day's saved clerks, if any. */
    records?: ShiftRecord[];
    /** The saved clerk the owner clicked Edit on, to focus and highlight. */
    focusShiftId?: string | null;
    /** True opens with a fresh clerk row ready to type into. */
    startWithNewRow?: boolean;
    /** Whether saved clerks may be removed from this dialog. */
    canDelete?: boolean;
    /** True only from the page-level "Add daily sales" button, which has no day in mind. */
    allowDateChange?: boolean;
    /** What is already recorded on a day, so a blank form can say what it is adding to. */
    existingForDate?: (date: string) => ShiftRecord[];
    onClose: () => void;
}

export function ShiftFormDialog({
    tradingDate,
    records = [],
    focusShiftId = null,
    startWithNewRow = false,
    canDelete = false,
    allowDateChange = false,
    existingForDate,
    onClose,
}: ShiftFormDialogProps) {
    const open = !!tradingDate;
    const editing = records.length > 0;
    // With no date field in the form, the heading is where the day is named.
    const showDate = !allowDateChange;
    const panelRef = React.useRef<HTMLDivElement>(null);

    return (
        <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
            {/* Wide: the form is a row per clerk across six columns, and money
                inputs squeezed narrower than this become boxes too small to
                read a total in. */}
            <DialogContent
                ref={panelRef}
                variant="sheet"
                className="sm:max-w-4xl"
                /*
                  Focus lands on the PANEL, not on the first field.

                  The default is "focus the first tabbable child", which here is
                  the topmost clerk's name — and it arrives selected, one
                  keystroke from being replaced, on a form opened to correct a
                  figure three rows down. The panel keeps focus inside the
                  dialog (Escape and Tab behave), a screen reader reads the
                  title and the day, and the form moves the caret itself when it
                  has a field worth moving it to: the clerk the calendar named,
                  or a blank row waiting for figures.
                */
                onOpenAutoFocus={(event) => {
                    event.preventDefault();
                    panelRef.current?.focus();
                }}
            >
                <DialogHeader className={sheetHeaderClass}>
                    <DialogTitle>{editing ? "Edit daily sales" : "Add daily sales"}</DialogTitle>
                    {/* The heading has to say WHICH day is open. When adding a new
                        day the date is an editable field below, so this stays for
                        screen readers only. */}
                    <DialogDescription className={showDate ? undefined : "sr-only"}>
                        {tradingDate && showDate
                            ? editing
                                ? `${humanDate(tradingDate)} · ${records.length} ${records.length === 1 ? "clerk" : "clerks"} recorded`
                                : humanDate(tradingDate)
                            : "Record each clerk's takings for one trading day."}
                    </DialogDescription>
                </DialogHeader>

                {/* The panel renders the scrolling body and the pinned footer itself. */}
                {tradingDate && (
                    <ShiftFormPanel
                        // Remounts between days so the form never opens
                        // showing the previous day's figures.
                        key={`${tradingDate}-${records.map((r) => r.shift_sale_id).join(",")}`}
                        tradingDate={tradingDate}
                        records={records}
                        focusShiftId={focusShiftId}
                        startWithNewRow={startWithNewRow}
                        canDelete={canDelete}
                        allowDateChange={allowDateChange}
                        existingForDate={existingForDate}
                        onSaved={onClose}
                        onCancel={onClose}
                    />
                )}
            </DialogContent>
        </Dialog>
    );
}
