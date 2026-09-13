"use client";

import React from "react";
import { CalendarDays, Clock, Coffee, User, StickyNote, CheckCircle, XCircle, Pencil, Unlock } from "lucide-react";
import {
    Dialog, DialogContent, DialogBody, DialogHeader, DialogTitle, DialogDescription,
    DialogFooter, sheetHeaderClass,
} from "@/components/ui/dialog";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn, formatDecimalHours } from "@/lib/utils";
import { calculateSuper } from "@/lib/timesheet-settings";
import { TimesheetFlags } from "./timesheet-flags";
import {
    formatStoredTime, formatCalendarDate, type TimesheetRecord,
} from "./timesheet-table";

/**
 * Read-only detail for one timesheet.
 *
 * Takes the row straight from the list — `GET /api/timesheets` already returns
 * every column plus the embedded Employee, so refetching would ask for data the
 * client is holding.
 *
 * Follows the visitor log and compliance reports pattern: rows open a dialog
 * rather than expanding in place, which keeps rows uniform and avoids the
 * click-bubbling hazard of putting controls inside an expandable row.
 */

function Field({ label, children }: { label: string; children: React.ReactNode }) {
    return (
        <div className="space-y-0.5">
            <p className="text-[10px] font-black uppercase tracking-widest text-[hsl(var(--muted-foreground))]">
                {label}
            </p>
            <div className="text-sm tabular-nums text-[hsl(var(--foreground))]">{children || "—"}</div>
        </div>
    );
}

export function TimesheetDetailDialog({
    timesheet,
    showEmployee = true,
    onClose,
    onApprove,
    onReject,
    onEdit,
    onUnapprove,
    superRate,
}: {
    timesheet: TimesheetRecord | null;
    showEmployee?: boolean;
    onClose: () => void;
    /**
     * Decide from here. The phone card carries approve alone so the employee
     * name has room to render; reject and edit live here, on the surface that
     * actually shows what is being decided — the times, the variance and the
     * flags. Omit all three for a read-only view (the employee's own list).
     */
    onApprove?: (ts: TimesheetRecord) => void;
    onReject?: (ts: TimesheetRecord) => void;
    onEdit?: (ts: TimesheetRecord) => void;
    /**
     * Return an approved timesheet to Pending. Owner-only — the route refuses it
     * for anyone else — so the pages hand this in for an owner and omit it
     * otherwise, exactly as the list's row menu does.
     *
     * This is the ONLY way to reopen from the calendar view. That grid has no
     * row menu, so an approved cell opened here showed no footer at all and the
     * decision could not be undone without switching to the list to find the
     * same record. A correction spotted in the calendar had to be acted on
     * somewhere else.
     */
    onUnapprove?: (ts: TimesheetRecord) => void;
    /**
     * The business's super rate (percent), so gross is shown with the on-cost
     * that rides on it. Omit to hide the line — the employee's own view, or
     * anywhere the rate is not loaded.
     */
    superRate?: number | null;
}) {
    if (!timesheet) return null;

    const ts = timesheet;
    const name = ts.Employee ? `${ts.Employee.first_name} ${ts.Employee.last_name}` : null;

    const rostered = Number(ts.rostered_hours ?? 0);
    const actual = Number(ts.actual_hours ?? 0);
    const variance = actual - rostered;

    /**
     * `formatDecimalHours` returns "0m" for anything `<= 0`, so a negative
     * variance has to be formatted as a magnitude with the sign added back —
     * otherwise working two hours UNDER the roster displays as "0m".
     */
    const varianceSign = variance > 0.005 ? "+" : variance < -0.005 ? "−" : "";
    const varianceMagnitude = Math.abs(variance) < 0.005 ? 0 : Math.abs(variance);

    // Redacted for a manager viewing someone else's record, which is different
    // from an unpaid shift.
    const payHidden = ts.gross_pay === null || ts.gross_pay === undefined;

    /**
     * Approved records are locked — the route 409s on editing one — so Adjust,
     * Reject and Approve would be offering guaranteed failures and are hidden.
     *
     * Reopening is the one thing an approved record CAN do, and it is what the
     * footer offers instead. The caller decides who gets handlers at all.
     */
    const isApproved = ts.status === "approved";
    const canReopen = isApproved && !!onUnapprove;
    const canDecide = !isApproved && !!(onApprove || onReject || onEdit);

    return (
        <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
            <DialogContent variant="sheet" className="sm:max-w-160 sm:max-h-[92vh]">
                <DialogHeader className={sheetHeaderClass}>
                    <DialogTitle>
                        {formatCalendarDate(ts.date, {
                            weekday: "long", day: "numeric", month: "long", year: "numeric",
                        })}
                    </DialogTitle>
                    <DialogDescription>
                        {showEmployee && name ? (
                            <span className="flex items-center gap-1.5">
                                <User size={14} aria-hidden="true" />
                                {name}
                                {ts.Employee?.role_title && ` · ${ts.Employee.role_title}`}
                            </span>
                        ) : (
                            "Timesheet detail"
                        )}
                    </DialogDescription>
                </DialogHeader>

                <DialogBody className="space-y-5 py-3">
                    <div className="flex items-center justify-between gap-3">
                        <StatusBadge status={ts.status || "pending"} />
                        {ts.rate_type && (
                            <span className="text-xs capitalize text-[hsl(var(--muted-foreground))]">
                                {String(ts.rate_type).replace(/_/g, " ")} rate
                            </span>
                        )}
                    </div>

                    <TimesheetFlags flags={ts.flags} />

                    <section className="space-y-2">
                        <p className="flex items-center gap-1.5 text-xs font-semibold text-[hsl(var(--muted-foreground))]">
                            <Clock size={13} aria-hidden="true" /> Times
                        </p>
                        <div className="grid grid-cols-2 gap-4 rounded-xl border border-[hsl(var(--border))] p-3 sm:grid-cols-4">
                            <Field label="Rostered start">{formatStoredTime(ts.rostered_start)}</Field>
                            <Field label="Rostered end">{formatStoredTime(ts.rostered_end)}</Field>
                            <Field label="Actual start">{formatStoredTime(ts.actual_start)}</Field>
                            <Field label="Actual end">{formatStoredTime(ts.actual_end)}</Field>
                        </div>
                    </section>

                    <section className="space-y-2">
                        <p className="flex items-center gap-1.5 text-xs font-semibold text-[hsl(var(--muted-foreground))]">
                            <Coffee size={13} aria-hidden="true" /> Hours
                        </p>
                        <div className="grid grid-cols-2 gap-4 rounded-xl border border-[hsl(var(--border))] p-3 sm:grid-cols-4">
                            <Field label="Rostered">{formatDecimalHours(ts.rostered_hours)}</Field>
                            <Field label="Worked">{formatDecimalHours(ts.actual_hours)}</Field>
                            <Field label="Breaks">{formatDecimalHours(ts.break_hours)}</Field>
                            <Field label="Vs roster">
                                {/* Signed, and never called "overtime": this is variance
                                    from the plan, paid at ordinary rates.

                                    Both directions are marked. Only the overrun used to
                                    be, so a shift nine hours SHORT of its roster — the
                                    one worth asking about before paying it — rendered in
                                    the same plain text as an exact match. */}
                                <span className={
                                    varianceSign === "+" ? "font-semibold text-[hsl(var(--warning-fg))]"
                                        : varianceSign === "−" ? "font-semibold text-[hsl(var(--danger-fg))]"
                                            : undefined
                                }>
                                    {varianceSign}{formatDecimalHours(varianceMagnitude)}
                                </span>
                            </Field>
                        </div>
                    </section>

                    <section className="space-y-2">
                        <p className="flex items-center gap-1.5 text-xs font-semibold text-[hsl(var(--muted-foreground))]">
                            <CalendarDays size={13} aria-hidden="true" /> Pay
                        </p>
                        <div className={cn(
                            "grid grid-cols-2 gap-4 rounded-xl border border-[hsl(var(--border))] p-3",
                            superRate != null && "sm:grid-cols-3"
                        )}>
                            <Field label="Hourly rate">
                                {payHidden ? "—" : `$${Number(ts.hourly_rate ?? 0).toFixed(2)}`}
                            </Field>
                            <Field label="Gross">
                                {payHidden
                                    ? <span title="Not visible to your role">—</span>
                                    : `$${Number(ts.gross_pay).toFixed(2)}`}
                            </Field>
                            {/* An employer on-cost beside the wage, never taken
                                from it — labelled with the rate so the figure is
                                never mistaken for a deduction. */}
                            {superRate != null && (
                                <Field label={`Super (${superRate}%)`}>
                                    {payHidden
                                        ? <span title="Not visible to your role">—</span>
                                        : `$${calculateSuper(Number(ts.gross_pay), superRate).toFixed(2)}`}
                                </Field>
                            )}
                        </div>
                    </section>

                    {ts.notes && (
                        <section className="space-y-2">
                            <p className="flex items-center gap-1.5 text-xs font-semibold text-[hsl(var(--muted-foreground))]">
                                <StickyNote size={13} aria-hidden="true" /> Notes
                            </p>
                            <p className="rounded-xl border border-[hsl(var(--border))] p-3 text-sm">
                                {ts.notes}
                            </p>
                        </section>
                    )}

                    {/* Only while it IS approved. `approved_at` survives a reopen
                        or a rejection, so this line was printing "Approved 14
                        July" underneath a Pending badge — on a payroll record,
                        where whether something is approved is the whole
                        question. */}
                    {ts.approved_at && ts.status === "approved" && (
                        <p className="text-xs text-[hsl(var(--muted-foreground))]">
                            Approved {formatCalendarDate(String(ts.approved_at).slice(0, 10), {
                                day: "numeric", month: "short", year: "numeric",
                            })}
                        </p>
                    )}
                </DialogBody>

                {canReopen && (
                    <DialogFooter className="flex-col items-stretch gap-2 border-t border-[hsl(var(--border))] pt-3 sm:flex-row sm:items-center">
                        {/* Says what it costs before it is pressed. Reopening
                            takes the record back out of payroll's reach, and the
                            person doing it from a calendar cell may not have the
                            list's Approved column in front of them. */}
                        <p className="text-xs text-[hsl(var(--muted-foreground))] sm:mr-auto">
                            Approved and locked. Reopening returns it to Pending, so it
                            will not be paid until it is approved again.
                        </p>
                        <Button
                            variant="outline"
                            onClick={() => { onUnapprove!(ts); onClose(); }}
                            className="h-11 shrink-0 gap-1.5 border-[hsl(var(--warning))]/50 text-[hsl(var(--warning-fg))]"
                        >
                            <Unlock size={15} aria-hidden="true" /> Reopen
                        </Button>
                    </DialogFooter>
                )}

                {canDecide && (
                    <DialogFooter className="border-t border-[hsl(var(--border))] pt-3">
                        {onEdit && (
                            <Button
                                variant="outline"
                                onClick={() => { onEdit(ts); onClose(); }}
                                className="h-11 gap-1.5 sm:mr-auto"
                            >
                                <Pencil size={15} aria-hidden="true" /> Adjust
                            </Button>
                        )}
                        {onReject && (
                            <Button
                                variant="outline"
                                onClick={() => { onReject(ts); onClose(); }}
                                className="h-11 gap-1.5 border-[hsl(var(--danger))]/40 text-[hsl(var(--danger-fg))]"
                            >
                                <XCircle size={15} aria-hidden="true" /> Reject
                            </Button>
                        )}
                        {onApprove && (
                            <Button
                                variant="success"
                                onClick={() => { onApprove(ts); onClose(); }}
                                className="h-11 gap-1.5"
                            >
                                <CheckCircle size={15} aria-hidden="true" /> Approve
                            </Button>
                        )}
                    </DialogFooter>
                )}
            </DialogContent>
        </Dialog>
    );
}
