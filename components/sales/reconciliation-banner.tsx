"use client";

import React from "react";
import { AlertTriangle, CheckCircle2, CircleDashed } from "lucide-react";
import { formatCurrency } from "@/lib/utils";
import type { ReconcileCheck, ShiftReconciliation } from "@/lib/sales-engine";

/**
 * Live verdict on whether a docket's own arithmetic closes.
 *
 * Re-rendered on every keystroke of the form above it — `reconcileShift` is
 * pure, so that is free — which means a user correcting a misread digit watches
 * the docket come into balance. That immediate feedback is what makes reviewing
 * an extracted docket fast enough that people actually do it, rather than
 * rubber-stamping whatever the model read.
 */

/** Plain words for a failed check. Never names a database column. */
function explain(check: ReconcileCheck): string {
    const delta = check.delta ?? 0;
    const amount = formatCurrency(Math.abs(delta));
    const direction = delta < 0 ? "less than" : "more than";

    switch (check.id) {
        case "nett_sales":
            return `Nett sales is ${amount} ${direction} gross plus rounding.`;
        case "tender_split":
            return `Cash and card together are ${amount} ${direction} nett sales.`;
        case "cash_drawer":
            return `Cash counted is ${amount} ${direction} expected (${formatCurrency(check.expected)}).`;
        case "eftpos_drawer":
            return `Card settled is ${amount} ${direction} card sold.`;
        case "gst_split":
            return `GST-free plus GST-inclusive is ${amount} ${direction} nett sales.`;
        case "gst_collected":
            return `GST collected is ${amount} ${direction} one eleventh of GST-inclusive sales.`;
        default:
            return check.label;
    }
}

export function ReconciliationBanner({ reconciliation }: { reconciliation: ShiftReconciliation }) {
    const failed = reconciliation.checks.filter((c) => c.status === "failed");
    const skipped = reconciliation.checks.filter((c) => c.status === "skipped");
    const passed = reconciliation.checks.filter((c) => c.status === "ok");

    if (reconciliation.ok) {
        return (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-4 dark:border-emerald-900 dark:bg-emerald-950/40">
                <div className="flex items-start gap-3">
                    <CheckCircle2 className="mt-0.5 shrink-0 text-emerald-600 dark:text-emerald-400" size={20} />
                    <div>
                        <p className="font-medium text-emerald-900 dark:text-emerald-100">
                            This docket balances
                        </p>
                        <p className="mt-1 text-sm text-emerald-800/80 dark:text-emerald-200/70">
                            {passed.length} of {passed.length + skipped.length} checks passed
                            {skipped.length > 0 && `, ${skipped.length} skipped because the figures were not entered`}.
                        </p>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 dark:border-amber-800 dark:bg-amber-950/40">
            <div className="flex items-start gap-3">
                <AlertTriangle className="mt-0.5 shrink-0 text-amber-600 dark:text-amber-400" size={20} />
                <div className="min-w-0">
                    <p className="font-medium text-amber-900 dark:text-amber-100">
                        {failed.length === 1 ? "One figure does not add up" : `${failed.length} figures do not add up`}
                    </p>
                    <ul className="mt-2 space-y-1 text-sm text-amber-900/85 dark:text-amber-100/80">
                        {failed.map((check) => (
                            <li key={check.id} className="flex items-start gap-2">
                                <span aria-hidden className="mt-2 size-1 shrink-0 rounded-full bg-current" />
                                <span>{explain(check)}</span>
                            </li>
                        ))}
                    </ul>
                    <p className="mt-3 text-xs text-amber-800/70 dark:text-amber-200/60">
                        You can still save. A shift that does not balance is worth recording —
                        it is how a short drawer gets noticed.
                    </p>
                </div>
            </div>
        </div>
    );
}

/** Compact per-check list, for the read-only shift detail view. */
export function ReconciliationChecklist({ reconciliation }: { reconciliation: ShiftReconciliation }) {
    return (
        <ul className="divide-y divide-border">
            {reconciliation.checks.map((check) => (
                <li key={check.id} className="flex items-center justify-between gap-4 py-2.5 text-sm">
                    <span className="flex items-center gap-2 min-w-0">
                        {check.status === "ok" && (
                            <CheckCircle2 size={16} className="shrink-0 text-emerald-600 dark:text-emerald-400" />
                        )}
                        {check.status === "failed" && (
                            <AlertTriangle size={16} className="shrink-0 text-amber-600 dark:text-amber-400" />
                        )}
                        {check.status === "skipped" && (
                            <CircleDashed size={16} className="shrink-0 text-muted-foreground" />
                        )}
                        <span className={check.status === "skipped" ? "text-muted-foreground" : ""}>
                            {check.label}
                        </span>
                    </span>
                    <span className="shrink-0 tabular-nums text-muted-foreground">
                        {check.status === "skipped"
                            ? "not entered"
                            : formatCurrency(check.delta, { signed: true })}
                    </span>
                </li>
            ))}
        </ul>
    );
}
