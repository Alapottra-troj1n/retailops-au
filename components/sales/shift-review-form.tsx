"use client";

import React from "react";
import { ChevronDown } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RequiredMark } from "@/components/ui/required-mark";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn, formatCurrency } from "@/lib/utils";
import {
    reconcileShift,
    readFigures,
    hasDocketDetail,
    summaryTotal,
    type ShiftReconciliation,
} from "@/lib/sales-engine";
import { ReconciliationBanner } from "./reconciliation-banner";

/**
 * The one form both input paths land on.
 *
 * Two levels of detail, because there are two ways a shift gets recorded and
 * forcing the fuller one on the quicker one is what made the spreadsheet
 * preferable to the app in the first place:
 *
 *   SUMMARY (always visible) — cash, card, safe drop. Exactly the columns the
 *     store's sheet holds. The total is computed and shown live; the owner
 *     never types it.
 *
 *   FULL (collapsed) — everything else the docket prints. Filled automatically
 *     when a docket is photographed, and available by hand for anyone who
 *     wants the drawer and GST reconciliation.
 *
 * A summary shift is NOT reconciled and does not pretend to be: cash + card is
 * the total, with no independent figure to check it against. The balance banner
 * appears only once there is something to check.
 */

export interface ShiftFormValues {
    [field: string]: string;
}

/** Per-field trust from the extractor, 0..1. Absent for manual entry. */
export type FieldConfidence = Record<string, number>;

interface FieldSpec {
    name: string;
    label: string;
    kind: "money" | "count";
    hint?: string;
    /**
     * Carries the red asterisk. Cash and card are marked as a PAIR — a shift
     * needs one tender or the other, not both — so `MoneyField` is told whether
     * the requirement is satisfied rather than working it out from its own
     * value, which would leave one of the two red forever.
     */
    required?: boolean;
}

interface SectionSpec {
    title: string;
    hint?: string;
    fields: FieldSpec[];
}

/**
 * The columns the store's spreadsheet actually holds.
 *
 * Safe drop is deliberately NOT here. It is not a sale and never changes the
 * total — it is cash moved from the drawer to the safe mid-shift — so sitting
 * beside cash and card it read as a third takings figure and invited the
 * question "is that being deducted?". It lives in the cash reconciliation
 * section below, which is the only calculation it belongs to.
 */
export const SUMMARY_FIELDS: FieldSpec[] = [
    { name: "cash_sales", label: "Cash sales", kind: "money", required: true },
    { name: "eftpos_sales", label: "Card sales", kind: "money", required: true },
];

/** Has the "cash, card, or both" requirement been met? */
export function hasTender(values: ShiftFormValues): boolean {
    return (
        (values.cash_sales ?? "").trim() !== "" || (values.eftpos_sales ?? "").trim() !== ""
    );
}

/** Everything else the docket prints. Optional, and filled by the photo path. */
export const DOCKET_SECTIONS: SectionSpec[] = [
    {
        title: "Gross sales",
        fields: [
            { name: "gross_sales", label: "Gross sales", kind: "money" },
            { name: "rounding", label: "Plus rounding", kind: "money" },
            { name: "nett_sales", label: "Nett sales", kind: "money" },
        ],
    },
    {
        title: "Transaction counts",
        fields: [
            { name: "cash_count", label: "Cash transactions", kind: "count" },
            { name: "eftpos_count", label: "Card transactions", kind: "count" },
        ],
    },
    {
        title: "Cash reconciliation",
        hint: "Opening float plus cash sales, less safe drops, is what should be in the drawer.",
        fields: [
            { name: "opening_float", label: "Opening float", kind: "money" },
            { name: "safe_drop_count", label: "Number of safe drops", kind: "count" },
            {
                name: "safe_drop_total",
                label: "Safe drop total",
                kind: "money",
                hint: "Cash moved to the safe. Sales are unchanged — only the drawer is lighter.",
            },
            {
                name: "safe_drop_slip_total",
                label: "Safe drop slip value",
                kind: "money",
                hint: "The small SAFE DROP slip: Value",
            },
            { name: "cash_in_drawer", label: "Cash counted in drawer", kind: "money" },
            { name: "eftpos_in_drawer", label: "Card settled", kind: "money" },
        ],
    },
    {
        title: "GST",
        fields: [
            { name: "gst_ex_sales", label: "GST-free sales", kind: "money" },
            { name: "gst_inc_sales", label: "GST-inclusive sales", kind: "money" },
            { name: "gst_collected", label: "GST collected", kind: "money" },
        ],
    },
    {
        title: "Security transactions",
        fields: [
            { name: "error_correct_count", label: "Error corrects", kind: "count" },
            { name: "error_correct_total", label: "Error correct total", kind: "money" },
            { name: "cancel_count", label: "Cancels", kind: "count" },
            { name: "cancel_total", label: "Cancel total", kind: "money" },
            { name: "no_sale_count", label: "No sales", kind: "count" },
        ],
    },
];

/** Confidence below which a field is worth a second look. */
const CHECK_THRESHOLD = 0.85;

type FieldState = "verified" | "check" | "missing" | "plain";

/**
 * Which of three states a field is in.
 *
 * Reconciliation OUTRANKS the model's own confidence, in both directions: a
 * field the docket's arithmetic implicates is suspect however confident the
 * model was, and a field that reconciles is fine even if the model hedged.
 * Model confidence alone is not calibrated and must never be the only gate.
 */
export function fieldState(
    name: string,
    value: string,
    reconciliation: ShiftReconciliation,
    confidence?: FieldConfidence,
): FieldState {
    const suspect = (reconciliation.suspectFields as string[]).includes(name);

    if (value === "" || value === undefined) return suspect ? "missing" : "plain";
    if (suspect) return "check";
    if (confidence && confidence[name] !== undefined) {
        return confidence[name] < CHECK_THRESHOLD ? "check" : "verified";
    }
    return "plain";
}

const STATE_CLASS: Record<FieldState, string> = {
    verified: "border-l-2 border-l-emerald-500",
    check: "border-l-2 border-l-amber-500 bg-amber-50/40 dark:bg-amber-950/20",
    missing: "border-l-2 border-l-red-500",
    plain: "",
};

interface MoneyFieldProps {
    field: FieldSpec;
    value: string;
    state: FieldState;
    disabled?: boolean;
    onChange: (name: string, value: string) => void;
    /** For a required field: is the requirement satisfied? See FieldSpec. */
    requirementMet?: boolean;
}

function MoneyField({ field, value, state, disabled, onChange, requirementMet }: MoneyFieldProps) {
    return (
        <div>
            <Label htmlFor={field.name}>
                {field.label}
                {field.required && <> <RequiredMark filled={!!requirementMet} /></>}
            </Label>
            <Input
                id={field.name}
                name={field.name}
                type="number"
                inputMode="decimal"
                step={field.kind === "count" ? "1" : "0.01"}
                value={value}
                disabled={disabled}
                onChange={(e) => onChange(field.name, e.target.value)}
                // A number input changes on a wheel while it holds focus, so
                // scrolling past this section rewrites whichever figure the
                // pointer happens to be over. The stepper arrows go for the
                // same reason: nothing here is worth nudging by one cent.
                onWheel={(e) => e.currentTarget.blur()}
                className={cn(
                    "mt-1.5 tabular-nums",
                    "[appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none",
                    STATE_CLASS[state],
                )}
                aria-invalid={state === "check" || state === "missing"}
            />
            {state === "check" ? (
                <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">
                    Worth checking against the docket
                </p>
            ) : field.hint ? (
                <p className="mt-1 text-xs text-muted-foreground">{field.hint}</p>
            ) : null}
        </div>
    );
}

interface ShiftReviewFormProps {
    values: ShiftFormValues;
    onChange: (name: string, value: string) => void;
    confidence?: FieldConfidence;
    /** Rendered above the fields — date, clerk, and the photo entry point. */
    header?: React.ReactNode;
    disabled?: boolean;
}

export function ShiftReviewForm({
    values,
    onChange,
    confidence,
    header,
    disabled,
}: ShiftReviewFormProps) {
    // Recomputed on every keystroke. Pure and cheap — this is the live feedback
    // that lets someone correct a misread digit and watch the docket balance.
    const figures = React.useMemo(() => readFigures(values), [values]);
    const reconciliation = React.useMemo(() => reconcileShift(figures), [figures]);
    const total = summaryTotal(figures);
    const tenderEntered = hasTender(values);

    return (
        <div className="space-y-6">
            {header}

            <Card>
                <CardHeader>
                    <CardTitle className="text-base">Takings</CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        {SUMMARY_FIELDS.map((field) => (
                            <MoneyField
                                key={field.name}
                                field={field}
                                value={values[field.name] ?? ""}
                                state={fieldState(field.name, values[field.name] ?? "", reconciliation, confidence)}
                                disabled={disabled}
                                onChange={onChange}
                                requirementMet={tenderEntered}
                            />
                        ))}
                    </div>

                    {/* Both asterisks above answer to this one line. Marking two
                        fields required when only one of them is needed would be a
                        lie the marks alone cannot correct. */}
                    <p className="text-xs text-muted-foreground">
                        Enter cash, card, or both — at least one is needed.
                    </p>

                    {/* The spreadsheet's Total column, computed rather than typed. */}
                    <div className="flex items-center justify-between rounded-lg bg-muted/50 px-4 py-3">
                        <span className="text-sm text-muted-foreground">Total sales</span>
                        <span className="text-lg font-semibold tabular-nums">
                            {formatCurrency(total)}
                        </span>
                    </div>
                </CardContent>
            </Card>

            <DocketDetail
                values={values}
                onChange={onChange}
                confidence={confidence}
                disabled={disabled}
            />
        </div>
    );
}

interface DocketDetailProps {
    values: ShiftFormValues;
    onChange: (name: string, value: string) => void;
    confidence?: FieldConfidence;
    disabled?: boolean;
}

/**
 * Everything the docket prints beyond cash and card, plus the balance banner.
 *
 * Split out from the form above because it describes ONE docket — one drawer,
 * one float, one GST split. When several clerks are being entered together
 * there is no single drawer for these figures to belong to, so the caller
 * leaves this out rather than asking which clerk the float was.
 */
export function DocketDetail({ values, onChange, confidence, disabled }: DocketDetailProps) {
    const figures = React.useMemo(() => readFigures(values), [values]);
    const reconciliation = React.useMemo(() => reconcileShift(figures), [figures]);
    const detailed = hasDocketDetail(figures);

    // Opened automatically when a photograph has filled these in, so the owner
    // can see what was read rather than having to go looking for it.
    const [showDetail, setShowDetail] = React.useState(false);
    React.useEffect(() => {
        if (detailed) setShowDetail(true);
    }, [detailed]);

    return (
        <div className="space-y-6">
            {/* Only once there is a second figure to check the first against. */}
            {detailed && <ReconciliationBanner reconciliation={reconciliation} />}

            <div>
                <button
                    type="button"
                    onClick={() => setShowDetail((open) => !open)}
                    aria-expanded={showDetail}
                    className="flex w-full items-center justify-between rounded-lg border border-border px-4 py-3 text-sm hover:bg-muted/50"
                >
                    <span>
                        <span className="font-medium">More figures from the docket</span>
                        <span className="text-muted-foreground"> — optional</span>
                    </span>
                    <ChevronDown
                        size={16}
                        className={cn("transition-transform", showDetail && "rotate-180")}
                    />
                </button>

                {showDetail && (
                    <div className="mt-4 space-y-6">
                        <p className="text-sm text-muted-foreground">
                            Fill these in and the app checks the docket against itself — a
                            drawer that is short stops looking like a quiet day.
                        </p>

                        {DOCKET_SECTIONS.map((section) => (
                            <Card key={section.title}>
                                <CardHeader>
                                    <CardTitle className="text-base">{section.title}</CardTitle>
                                    {section.hint && (
                                        <p className="text-sm text-muted-foreground">{section.hint}</p>
                                    )}
                                </CardHeader>
                                <CardContent>
                                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                                        {section.fields.map((field) => (
                                            <MoneyField
                                                key={field.name}
                                                field={field}
                                                value={values[field.name] ?? ""}
                                                state={fieldState(field.name, values[field.name] ?? "", reconciliation, confidence)}
                                                disabled={disabled}
                                                onChange={onChange}
                                            />
                                        ))}
                                    </div>
                                </CardContent>
                            </Card>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
}

/** Blank form values — every field present as an empty string. */
export function emptyShiftValues(): ShiftFormValues {
    const values: ShiftFormValues = {};
    for (const field of SUMMARY_FIELDS) values[field.name] = "";
    for (const section of DOCKET_SECTIONS) {
        for (const field of section.fields) values[field.name] = "";
    }
    return values;
}
