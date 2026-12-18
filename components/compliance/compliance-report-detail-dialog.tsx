"use client";

import React from "react";
import { Calendar, FileWarning, User, CheckCircle2 } from "lucide-react";
import {
    Dialog, DialogContent, DialogBody, DialogHeader, DialogTitle, DialogDescription,
    sheetHeaderClass,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { CompliancePhotoThumb, compliancePhotoGallery, isPhotoValue } from "@/components/compliance/compliance-photo";
import type { ViewerPhoto } from "@/components/ui/photo-viewer";
import { formatComplianceValue, formatGridRow, isNumericFieldType } from "@/lib/compliance-units";
import { cn } from "@/lib/utils";

/**
 * Read-only detail view for a single compliance submission.
 *
 * Takes the row object straight from the reports list rather than refetching:
 * GET /compliance-reports already returns values, corrective_actions,
 * signatures and approvals embedded, so a second request would fetch data the
 * client is holding.
 *
 * Readings are a GRID OF TILES, not a list of rows. A fridge log has a dozen
 * readings; as full-width rows that was thirteen swipes on a phone to see
 * whether anything was out of range. Tiles put two readings per row (three or
 * four on wider screens), keep the form's own order so the reviewer's eye
 * follows the sheet they know, and mark an out-of-range one in amber so it is
 * found without reading every number. The count at the top says whether there
 * is anything to find at all.
 */

const STATUS_STYLES: Record<string, string> = {
    approved: "bg-emerald-50 text-emerald-700 border-emerald-200",
    rejected: "bg-rose-50 text-rose-700 border-rose-200",
    pending_approval: "bg-amber-50 text-amber-700 border-amber-200",
    completed: "bg-slate-50 text-slate-600 border-slate-200",
};

// Date only: the log history shows the day a check was recorded, not the minute.
const WHEN = { day: "numeric", month: "short", year: "numeric" } as const;

/** Tiles that hold prose rather than a figure take the full row. */
const WIDE_TYPES = new Set(["text", "textarea", "checklist", "grid", "signature"]);

type Reading = {
    value_id: string;
    value_text: string | null;
    is_valid: boolean | null;
    validation_error: string | null;
    field?: { label?: string; field_type?: string; sort_order?: number; grid_columns_json?: unknown } | null;
};

function readingText(val: Reading): string {
    if (val.field?.field_type === "grid" && val.value_text) {
        try { return formatGridRow(JSON.parse(val.value_text), val.field?.grid_columns_json as never); }
        catch { /* leave the raw text as-is */ }
    }
    return formatComplianceValue(val.field?.field_type, val.value_text);
}

function ReadingTile({ val, gallery }: { val: Reading; gallery: ViewerPhoto[] }) {
    const label = val.field?.label || "Reading";
    const type = val.field?.field_type;
    const photo = isPhotoValue(type, val.value_text);
    const outOfRange = val.is_valid === false;
    const text = readingText(val);
    const wide = photo || (type ? WIDE_TYPES.has(type) : false) || text.length > 24;
    const numeric = isNumericFieldType(type);

    return (
        <div
            className={cn(
                "flex min-h-16 flex-col justify-between gap-1 rounded-xl border px-3 py-2",
                wide && "col-span-2 sm:col-span-3 md:col-span-4",
                outOfRange
                    ? "border-[hsl(var(--warning))]/60 bg-[hsl(var(--warning-light))]"
                    : "border-slate-200 bg-white"
            )}
        >
            <p className="line-clamp-2 text-[10px] font-black uppercase leading-tight tracking-widest text-slate-500">
                {label}
            </p>

            {photo ? (
                <CompliancePhotoThumb src={val.value_text!} label={label} className="mt-0.5" gallery={gallery} />
            ) : (
                <p
                    className={cn(
                        "break-words",
                        numeric ? "text-lg font-black tabular-nums leading-tight" : "text-sm font-semibold leading-snug",
                        outOfRange ? "text-[hsl(var(--warning-fg))]" : "text-slate-800",
                        !text && "text-slate-400"
                    )}
                >
                    {text || "—"}
                </p>
            )}

            {outOfRange && (
                <p className="flex items-start gap-1 text-[10px] font-bold leading-tight text-[hsl(var(--warning-fg))]">
                    <FileWarning size={11} className="mt-px shrink-0" aria-hidden="true" />
                    <span>{val.validation_error || "Outside the safe range"}</span>
                </p>
            )}
        </div>
    );
}

export function ComplianceReportDetailDialog({
    report,
    onClose,
}: {
    report: any | null;
    onClose: () => void;
}) {
    if (!report) return null;

    const statusStyle = STATUS_STYLES[report.status] || "bg-slate-50 text-slate-500 border-slate-200";
    const statusLabel = report.status === "pending_approval" ? "pending sign-off" : report.status;
    const approval = report.approvals?.[0];
    const when = new Date(report.submitted_at).toLocaleDateString("en-AU", WHEN);

    // The form's own order. The API returns values in insertion order, which
    // is close to it but not guaranteed once a template has been edited.
    const readings: Reading[] = [...(report.values ?? [])].sort(
        (a, b) => (a.field?.sort_order ?? 0) - (b.field?.sort_order ?? 0)
    );
    const outOfRange = readings.filter(r => r.is_valid === false).length;
    const photoGallery = compliancePhotoGallery(readings);

    return (
        <Dialog open={!!report} onOpenChange={(o) => !o && onClose()}>
            <DialogContent variant="sheet" className="sm:max-w-170 sm:max-h-[92vh]">
                <DialogHeader className={cn(sheetHeaderClass, "border-b border-[hsl(var(--border))]/40")}>
                    <DialogTitle className="leading-tight">{report.template?.name || "Compliance log"}</DialogTitle>
                    {/* One line of facts under the title instead of a three-column
                        block: on a phone that block was a full screen before the
                        first reading appeared. */}
                    <DialogDescription className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span className="inline-flex items-center gap-1">
                            <Calendar size={12} aria-hidden="true" className="text-slate-400" />
                            {when}
                        </span>
                        <span className="inline-flex items-center gap-1">
                            <User size={12} aria-hidden="true" className="text-slate-400" />
                            {report.submitted_by_name || "Unknown"}
                        </span>
                        <span className={cn("rounded border px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider", statusStyle)}>
                            {statusLabel}
                        </span>
                        {report.template_version != null && (
                            <span
                                className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-slate-500"
                                title="Which revision of the form this answered — the form can change after logs exist against it"
                            >
                                Form v{report.template_version}
                            </span>
                        )}
                        {report.is_manual && (
                            <span className="rounded border border-violet-200 bg-violet-50 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-violet-700">
                                Manual entry
                            </span>
                        )}
                    </DialogDescription>
                </DialogHeader>

                <DialogBody className="space-y-5 py-4">
                    {/* A manual log says who vouched for it, when and why, before
                        the readings: a reviewer reads those differently. */}
                    {report.is_manual && (
                        <section className="space-y-1 rounded-xl border border-violet-200 bg-violet-50/60 p-3 text-xs text-violet-900">
                            <p className="font-bold text-violet-800">Added manually</p>
                            <p>
                                Entered by <strong className="text-violet-950">{report.entered_by_name || "Unknown"}</strong>
                                {report.entered_at && (
                                    <> on {new Date(report.entered_at).toLocaleString("en-AU", { ...WHEN, hour: "numeric", minute: "2-digit" })}</>
                                )}
                            </p>
                            {report.manual_reason && (
                                <p className="wrap-break-word">Reason: {report.manual_reason}</p>
                            )}
                        </section>
                    )}
                    {/* Readings */}
                    <section className="space-y-2">
                        <div className="flex items-center justify-between gap-2">
                            <Label className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                                Logged readings
                            </Label>
                            {/* The answer to the reviewer's first question, before
                                any scrolling: is anything out of range? */}
                            <span
                                role="status"
                                className={cn(
                                    "inline-flex items-center gap-1 text-[11px] font-bold",
                                    outOfRange > 0 ? "text-[hsl(var(--warning-fg))]" : "text-emerald-700"
                                )}
                            >
                                {outOfRange > 0
                                    ? <><FileWarning size={12} aria-hidden="true" /> {outOfRange} of {readings.length} out of range</>
                                    : <><CheckCircle2 size={12} aria-hidden="true" /> {readings.length} readings, all in range</>}
                            </span>
                        </div>

                        {readings.length > 0 ? (
                            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
                                {readings.map(val => <ReadingTile key={val.value_id} val={val} gallery={photoGallery} />)}
                            </div>
                        ) : (
                            <p className="rounded-xl border border-slate-200 px-4 py-3 text-xs text-slate-400">No readings recorded.</p>
                        )}
                    </section>

                    {/* Corrective actions */}
                    {report.corrective_actions?.length > 0 && (
                        <section className="space-y-1 rounded-2xl border border-rose-100 bg-rose-50/50 p-4">
                            <Label className="text-[10px] font-black uppercase tracking-widest text-rose-800">
                                Corrective action logged
                            </Label>
                            <p className="text-xs font-semibold italic text-rose-900">
                                &quot;{report.corrective_actions[0].action_taken}&quot;
                            </p>
                        </section>
                    )}

                    {/* Sign-off */}
                    {approval && (
                        <section className="space-y-1 rounded-2xl border border-slate-100 bg-slate-50/40 p-4">
                            <Label className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                                Manager sign-off
                            </Label>
                            <p className="text-xs font-semibold text-slate-700">
                                {`${approval.manager?.first_name || ""} ${approval.manager?.last_name || ""}`.trim() || "Unknown"}
                                {approval.approved_at ? ` · ${new Date(approval.approved_at).toLocaleDateString("en-AU", WHEN)}` : ""}
                            </p>
                            {approval.notes && (
                                <p className="text-xs italic text-slate-600">&quot;{approval.notes}&quot;</p>
                            )}
                        </section>
                    )}

                    {/* Signatures */}
                    <section className="space-y-2">
                        <Label className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                            Signatures
                        </Label>
                        {report.signatures?.length ? (
                            <div className="flex flex-wrap gap-3">
                                {report.signatures.map((sig: any) => (
                                    <div key={sig.signature_id} className="space-y-1">
                                        <p className="text-[10px] uppercase tracking-wide text-slate-400">
                                            {sig.signer_role}
                                        </p>
                                        <div className="flex h-20 w-full min-w-40 max-w-full flex-1 items-center justify-center rounded-xl border border-slate-200 bg-white p-2 sm:w-44 sm:flex-none">
                                            {/* eslint-disable-next-line @next/next/no-img-element */}
                                            <img
                                                src={sig.signature_url}
                                                alt={`${sig.signer_role} signature`}
                                                className="max-h-full max-w-full object-contain"
                                            />
                                        </div>
                                    </div>
                                ))}
                            </div>
                        ) : (
                            <p className="text-xs italic text-slate-400">No signatures recorded.</p>
                        )}
                    </section>
                </DialogBody>
            </DialogContent>
        </Dialog>
    );
}
