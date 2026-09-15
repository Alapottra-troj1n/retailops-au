"use client";

import React from "react";
import { Calendar, FileWarning, User } from "lucide-react";
import {
    Dialog, DialogContent, DialogBody, DialogHeader, DialogTitle, DialogDescription,
    sheetHeaderClass,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { CompliancePhotoThumb, isPhotoValue } from "@/components/compliance/compliance-photo";
import { formatComplianceValue, formatGridRow } from "@/lib/compliance-units";

/**
 * Read-only detail view for a single compliance submission.
 *
 * Takes the row object straight from the reports list rather than refetching:
 * GET /compliance-reports already returns values, corrective_actions,
 * signatures and approvals embedded, so a second request would fetch data the
 * client is holding.
 */

const STATUS_STYLES: Record<string, string> = {
    approved: "bg-emerald-50 text-emerald-600 border-emerald-200",
    rejected: "bg-rose-50 text-rose-600 border-rose-200",
    pending_approval: "bg-amber-50 text-amber-600 border-amber-200",
};

function Field({ label, children }: { label: string; children: React.ReactNode }) {
    return (
        <div className="space-y-0.5">
            <p className="text-[10px] uppercase tracking-widest text-slate-400 font-black">{label}</p>
            <div className="text-sm text-slate-800">{children || "—"}</div>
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
    const approval = report.approvals?.[0];

    return (
        <Dialog open={!!report} onOpenChange={(o) => !o && onClose()}>
            <DialogContent variant="sheet" className="sm:max-w-170 sm:max-h-[92vh]">
                <DialogHeader className={sheetHeaderClass}>
                    <DialogTitle>{report.template?.name || "Compliance log"}</DialogTitle>
                    <DialogDescription>
                        {new Date(report.submitted_at).toLocaleString()}
                        {/* Which revision of the form this answered. A template
                            stays editable after logs exist against it, so a
                            reading without this is read through whatever the
                            form says today. */}
                        {report.template_version != null && (
                            <span className="ml-1.5 rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                                Form v{report.template_version}
                            </span>
                        )}
                    </DialogDescription>
                </DialogHeader>

                <DialogBody className="space-y-5 py-3">
                    <div className="grid gap-4 sm:grid-cols-3">
                        <Field label="Date logged">
                            <span className="flex items-center gap-1.5">
                                <Calendar size={14} className="text-slate-400" />
                                {new Date(report.submitted_at).toLocaleString()}
                            </span>
                        </Field>
                        <Field label="Staff member">
                            <span className="flex items-center gap-1.5">
                                <User size={14} className="text-slate-400" />
                                {report.submitted_by_name || "Unknown"}
                            </span>
                        </Field>
                        <Field label="Status">
                            <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider border ${statusStyle}`}>
                                {report.status === "pending_approval" ? "pending sign-off" : report.status}
                            </span>
                        </Field>
                    </div>

                    {/* Readings */}
                    <div className="space-y-2">
                        <Label className="text-[10px] text-slate-400 uppercase tracking-widest font-black">
                            Logged readings
                        </Label>
                        <div className="border border-slate-200 rounded-2xl overflow-hidden divide-y divide-slate-100 bg-white">
                            {report.values?.length ? report.values.map((val: any) => {
                                // With its unit: "3 °C", not a bare "3" the reviewer has
                                // to guess the measure of.
                                let displayVal = formatComplianceValue(val.field?.field_type, val.value_text);
                                if (val.field?.field_type === "grid" && val.value_text) {
                                    try {
                                        displayVal = formatGridRow(JSON.parse(val.value_text), val.field?.grid_columns_json);
                                    } catch { /* leave the raw text as-is */ }
                                }

                                // A photo field's value is the uploaded image's URL. It
                                // rendered here as that URL, in the reading box, so the
                                // one thing a reviewer needed to see was a link they
                                // could not even click.
                                const isPhoto = isPhotoValue(val.field?.field_type, val.value_text);

                                return (
                                    <div
                                        key={val.value_id}
                                        className={`px-4 py-3 flex flex-col sm:flex-row sm:justify-between sm:items-center gap-2 text-xs ${val.is_valid
                                            ? "bg-white text-slate-700"
                                            : "bg-[hsl(var(--warning-light))]/70"
                                            }`}
                                    >
                                        <div className="space-y-1">
                                            <div className="font-bold text-sm text-slate-800">{val.field?.label}</div>
                                            {!val.is_valid && (
                                                <div className="text-[10px] text-amber-700 font-extrabold flex items-center gap-1 bg-amber-100/60 w-fit px-2 py-0.5 rounded-full">
                                                    <FileWarning size={12} className="text-amber-600" />
                                                    <span>{val.validation_error || "Out of compliance safe range"}</span>
                                                </div>
                                            )}
                                        </div>
                                        {isPhoto ? (
                                            <CompliancePhotoThumb
                                                src={val.value_text}
                                                label={val.field?.label || "Photo"}
                                                className="self-start sm:self-center"
                                            />
                                        ) : (
                                            <div className={`text-base font-black px-3.5 py-1.5 rounded-xl text-center self-start sm:self-center ${val.is_valid
                                                ? "bg-slate-50 text-slate-800 border border-slate-100"
                                                : "bg-red-50 text-red-600 border border-red-100"
                                                }`}>
                                                {displayVal}
                                            </div>
                                        )}
                                    </div>
                                );
                            }) : (
                                <p className="px-4 py-3 text-xs text-slate-400">No readings recorded.</p>
                            )}
                        </div>
                    </div>

                    {/* Corrective actions */}
                    {report.corrective_actions?.length > 0 && (
                        <div className="p-4 bg-rose-50/50 border border-rose-100 rounded-2xl space-y-1">
                            <Label className="text-[10px] text-rose-800 font-black uppercase tracking-widest">
                                Corrective action logged
                            </Label>
                            <p className="text-xs text-rose-900 italic font-semibold">
                                &quot;{report.corrective_actions[0].action_taken}&quot;
                            </p>
                        </div>
                    )}

                    {/* Sign-off */}
                    {approval && (
                        <div className="space-y-1 p-4 border border-slate-100 bg-slate-50/40 rounded-2xl">
                            <Label className="text-[10px] text-slate-400 font-black uppercase tracking-widest">
                                Manager sign-off
                            </Label>
                            <p className="text-xs text-slate-700 font-semibold">
                                {`${approval.manager?.first_name || ""} ${approval.manager?.last_name || ""}`.trim() || "Unknown"}
                                {approval.approved_at ? ` · ${new Date(approval.approved_at).toLocaleString()}` : ""}
                            </p>
                            {approval.notes && (
                                <p className="text-xs text-slate-600 italic">&quot;{approval.notes}&quot;</p>
                            )}
                        </div>
                    )}

                    {/* Signatures */}
                    <div className="space-y-2">
                        <Label className="text-[10px] text-slate-400 uppercase tracking-widest font-black">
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
                            <p className="text-xs text-slate-400 italic">No signatures recorded.</p>
                        )}
                    </div>
                </DialogBody>
            </DialogContent>
        </Dialog>
    );
}
