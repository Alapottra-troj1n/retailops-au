"use client";

import * as React from "react";
import { ConfirmationModal } from "@/components/ui/confirmation-modal";
import { formatDecimalHours } from "@/lib/utils";
import { formatCalendarDate, type TimesheetRecord } from "./timesheet-table";

/* ============================================
   TimesheetConfirm — a check before the irreversible bit

   Approving writes a record payroll then pays from, and the route 409s on any
   later edit: only an owner can reopen it. Until now a single mis-tap on the
   row's tick committed that, and the bulk bar committed it across every
   selected record at once. Neither had an undo.

   One component rather than six hand-written dialogs across the owner and
   manager pages, so the wording of "this cannot be undone" cannot drift
   between two screens that do the same job.
   ============================================ */

/** A record as the confirm shows it: gross may be hidden (null) for this viewer, or after hours were edited. */
type ConfirmRecord = Omit<TimesheetRecord, "gross_pay"> & { gross_pay: number | null };

export type PendingAction =
    | { kind: "approve" | "reject" | "reopen" | "match-roster"; ts: ConfirmRecord }
    | { kind: "bulk-approve" | "bulk-reject" | "bulk-match-roster"; count: number };

interface Copy {
    title: string;
    description: React.ReactNode;
    confirmLabel: string;
    variant: "success" | "danger" | "warning";
}

const employeeName = (ts: ConfirmRecord) =>
    ts.Employee ? `${ts.Employee.first_name} ${ts.Employee.last_name}` : "This employee";

/** "JASMIN ckz · Mon, 13 Jul" — enough to recognise the record being decided. */
function recordLine(ts: ConfirmRecord): string {
    return `${employeeName(ts)} · ${formatCalendarDate(ts.date, {
        weekday: "short", day: "numeric", month: "short",
    })}`;
}

/**
 * The figures being committed. Gross is omitted rather than shown as $0.00 when
 * the API has redacted it for this viewer — a redaction is not a zero.
 */
function figures(ts: ConfirmRecord): string {
    const hours = formatDecimalHours(ts.actual_hours);
    const payHidden = ts.gross_pay === null || ts.gross_pay === undefined;
    return payHidden ? hours : `${hours} · $${Number(ts.gross_pay).toFixed(2)}`;
}

function copyFor(action: PendingAction): Copy {
    switch (action.kind) {
        case "approve":
            return {
                title: "Approve this timesheet?",
                description: `${recordLine(action.ts)} — ${figures(action.ts)}. Approving locks it for payroll; only an owner can reopen it.`,
                confirmLabel: "Approve",
                variant: "success",
            };
        case "reject":
            return {
                title: "Reject this timesheet?",
                description: `${recordLine(action.ts)}. It stays unpaid until the hours are corrected and it is approved.`,
                confirmLabel: "Reject",
                variant: "danger",
            };
        case "reopen":
            return {
                title: "Reopen this timesheet?",
                description: `${recordLine(action.ts)}. Unlocks it for editing and returns it to Pending, so it will not be paid until approved again.`,
                confirmLabel: "Reopen",
                variant: "warning",
            };
        // Overwrites what the clock captured, so it says so (see bulk-match-roster).
        case "match-roster":
            return {
                title: "Match this timesheet to the roster?",
                description: `${recordLine(action.ts)}. Worked hours ${formatDecimalHours(action.ts.actual_hours)} are replaced with the rostered ${formatDecimalHours(action.ts.rostered_hours)}, breaks cleared, and the pay recalculated.`,
                confirmLabel: "Match roster",
                variant: "warning",
            };
        // Singular is spelled out rather than patched with "(s)": selecting a
        // single row and being told "All 1 are locked" reads like a bug.
        case "bulk-approve":
            return {
                title: action.count === 1 ? "Approve 1 timesheet?" : `Approve ${action.count} timesheets?`,
                description: action.count === 1
                    ? "Approving locks it for payroll; only an owner can reopen it. It is skipped if it is already approved, or is your own."
                    : `All ${action.count} are locked for payroll once approved; only an owner can reopen them. Any that are already approved, or are your own, are skipped.`,
                confirmLabel: `Approve ${action.count}`,
                variant: "success",
            };
        case "bulk-reject":
            return {
                title: action.count === 1 ? "Reject 1 timesheet?" : `Reject ${action.count} timesheets?`,
                description: action.count === 1
                    ? "It stays unpaid until the hours are corrected and it is approved. It is skipped if it is already approved, or is your own."
                    : `All ${action.count} stay unpaid until their hours are corrected and they are approved. Any that are already approved, or are your own, are skipped.`,
                confirmLabel: `Reject ${action.count}`,
                variant: "danger",
            };
        /*
          This one OVERWRITES recorded hours, so the description has to say so.
          The other bulk actions move a status; this replaces what the clock
          captured with what the roster planned, and recalculates the pay from
          it. Someone who reaches for it to "tidy up" a fortnight needs to know
          that before they press it, not after.
        */
        case "bulk-match-roster":
            return {
                title: action.count === 1
                    ? "Match 1 timesheet to the roster?"
                    : `Match ${action.count} timesheets to the roster?`,
                description: action.count === 1
                    ? "Its worked hours are replaced with the shift that was rostered, breaks cleared, and the pay recalculated. Skipped if it is already approved or has no rostered shift."
                    : `The worked hours on all ${action.count} are replaced with the shifts that were rostered, breaks cleared, and the pay recalculated. Any that are already approved, or have no rostered shift, are skipped.`,
                confirmLabel: action.count === 1 ? "Match roster" : `Match ${action.count}`,
                variant: "warning",
            };
    }
}

export function TimesheetConfirm({
    action,
    onCancel,
    onConfirm,
    pending,
}: {
    /** null closes it — the pages hold one piece of state for every action. */
    action: PendingAction | null;
    onCancel: () => void;
    onConfirm: (action: PendingAction) => void;
    pending?: boolean;
}) {
    /**
     * Held across the close so the dialog does not blank its own title and
     * count on the way out. Clearing `action` unmounts the content instantly
     * otherwise, and the exit animation plays over an empty box.
     */
    const [lastAction, setLastAction] = React.useState<PendingAction | null>(null);
    React.useEffect(() => {
        if (action) setLastAction(action);
    }, [action]);

    const shown = action ?? lastAction;
    if (!shown) return null;

    const { title, description, confirmLabel, variant } = copyFor(shown);

    return (
        <ConfirmationModal
            isOpen={!!action}
            onClose={onCancel}
            onConfirm={() => onConfirm(shown)}
            title={title}
            description={description}
            confirmLabel={confirmLabel}
            cancelLabel="Cancel"
            variant={variant}
            isLoading={pending}
        />
    );
}
