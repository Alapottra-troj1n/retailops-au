"use client";

import React, { useState, useRef, useEffect } from "react";
import {
    Dialog, DialogContent, DialogBody, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
    sheetHeaderClass,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { SignaturePad, SignaturePadHandle } from "@/components/ui/signature-pad";
import { apiGet, apiPatch, apiPost, apiUpload, apiDelete } from "@/lib/api-client";
import { compressImage } from "@/lib/image-compress";
import { parseChecklistValue, serialiseChecklistValue, validateValue } from "@/lib/compliance-validation";
import { allowsNegative, isNumericFieldType, unitFor } from "@/lib/compliance-units";
import { SignedNumberInput } from "@/components/compliance/signed-number-input";
import { PhotoCapture } from "@/components/ui/photo-capture";
import { useConfirm } from "@/components/ui/use-confirm";
import { ComplianceReportDetailDialog } from "@/components/compliance/compliance-report-detail-dialog";
import { AlertCircle, FileWarning, Pen, Trash2, Check, Sparkles, Plus, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useQuery } from "@tanstack/react-query";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";

/**
 * A 'signature' FIELD, as opposed to the template-wide sign-off at the foot of
 * the form. Both draw on the shared pad; this one stores the resulting image
 * URL as that field's answer, so a form can carry several signatures — a
 * cleaner and a checker on the same log, say.
 *
 * The upload is explicit rather than firing on every stroke, which would post a
 * half-drawn signature repeatedly while someone is still writing.
 */
function ComplianceFieldSignature({
    height,
    onCaptured,
}: {
    height: number;
    onCaptured: (url: string) => void;
}) {
    const padRef = useRef<SignaturePadHandle>(null);
    const [hasSigned, setHasSigned] = useState(false);
    const [isUploading, setIsUploading] = useState(false);

    const attach = async () => {
        const blob = await padRef.current?.toBlob();
        if (!blob) return;

        setIsUploading(true);
        try {
            const formData = new FormData();
            formData.append("file", new File([blob], "signature.png", { type: "image/png" }));
            const res = await apiUpload<any>("/upload/compliance-signature", formData);
            onCaptured(res.url);
        } catch (err: any) {
            console.error("Field signature upload failed:", err);
            toast.error(err?.message || "Failed to save signature");
        } finally {
            setIsUploading(false);
        }
    };

    return (
        <div className="space-y-2">
            <SignaturePad
                ref={padRef}
                onChange={setHasSigned}
                disabled={isUploading}
                height={height}
                label="Sign inside the box above"
            />
            <Button
                type="button"
                onClick={attach}
                disabled={!hasSigned || isUploading}
                className="h-9 bg-[hsl(var(--brand))] text-xs font-bold text-white hover:bg-[hsl(var(--brand))]/90"
            >
                {isUploading ? "Saving..." : "Attach Signature"}
            </Button>
        </div>
    );
}

interface FormRunnerProps {
    template: any;
    shiftId?: string | null;
    /**
     * The shift task this form was opened from. Sent with the submission so the
     * server ticks off THAT task — a shift may carry the same form more than
     * once, and matching on the template alone completed all of them at once.
     */
    checklistItemId?: string | null;
    submissionId?: string | null;
    open: boolean;
    onClose: () => void;
    onComplete?: (submissionId: string) => void;
    /**
     * Render the fields inline, with no dialog chrome and no way to submit.
     *
     * The template builder's preview uses this rather than reimplementing the
     * inputs, so what an author previews is by construction the same code the
     * employee fills in. A second renderer is how "Dropdown Select" came to
     * exist in the builder while the runner drew a text box.
     */
    preview?: boolean;
    /**
     * Fill the form as a MANUAL log (lib/compliance-manual.ts): it posts to
     * /compliance-reports/manual with whose reading it is, when it was taken
     * and why it is being entered by hand. `summary` is drawn above the
     * fields so whoever is typing can see what they are vouching for.
     */
    manualEntry?: {
        recordedFor: string;
        recordedAt: string;
        reason: string;
        summary?: React.ReactNode;
        /**
         * Correct this existing manual log instead of adding a new one: its
         * readings are loaded into the form, and saving PATCHes them back.
         */
        editSubmissionId?: string | null;
    } | null;
}

export function FormRunner({ template, shiftId, checklistItemId, submissionId, open, onClose, onComplete, preview = false, manualEntry = null }: FormRunnerProps) {
    const [values, setValues] = useState<Record<string, string>>({});
    const [gridValues, setGridValues] = useState<Record<string, any[]>>({}); // field_id -> array of row objects
    const [validationErrors, setValidationErrors] = useState<Record<string, string>>({});
    const [correctiveAction, setCorrectiveAction] = useState("");
    const [showCorrectiveActionInput, setShowCorrectiveActionInput] = useState(false);
    const [isSubmitting, setIsSubmitting] = useState(false);

    const isMobile = useIsMobile();
    const [uploadingFieldId, setUploadingFieldId] = useState<string | null>(null);
    const [removingFieldId, setRemovingFieldId] = useState<string | null>(null);
    const [confirm, confirmDialog] = useConfirm();

    /* Viewing a submitted log and previewing an unsaved template are both
       look-don't-touch, and every input asks the same question. Correcting a
       manual log loads one too, but stays editable. */
    const isReadOnly = !!submissionId || preview;
    const editSubmissionId = manualEntry?.editSubmissionId || null;
    const loadSubmissionId = submissionId || editSubmissionId;

    /*
     * Signature capture now goes through the shared <SignaturePad> rather than
     * the canvas that used to be hand-rolled in this file — the follow-up that
     * components/ui/signature-pad.tsx was extracted for.
     *
     * It is not only deduplication. The old canvas was a fixed 400x150 backing
     * store displayed under `max-w-full`, so on any screen narrower than about
     * 450px CSS shrank the element while the drawing surface stayed 400 wide,
     * and getCoordinates — which measures in CSS pixels off getBoundingClientRect
     * — fed those numbers straight to the 400-wide context. The stroke landed
     * progressively further right than the finger, worst at the right-hand edge.
     * On the phones this form is actually filled in on, the signature did not
     * follow the finger. The shared pad sizes its backing store from the real
     * rect and scales by devicePixelRatio, so the stroke tracks the finger and
     * is sharp on a high-DPI screen.
     */
    const [hasSigned, setHasSigned] = useState(false);
    const padRef = useRef<SignaturePadHandle>(null);

    // Fetch submission details if it's already completed (view mode) or being corrected
    const { data: submissionData } = useQuery({
        queryKey: ["compliance-submission", loadSubmissionId],
        queryFn: () => loadSubmissionId ? apiGet<any>(`/compliance-submissions/${loadSubmissionId}`) : Promise.resolve(null),
        enabled: !!loadSubmissionId
    });

    // Populate submission details in view or edit mode
    useEffect(() => {
        if (!loadSubmissionId || !submissionData) return;

        const initialVals: Record<string, string> = {};
        const initialGridVals: Record<string, any[]> = {};
        const errorsMap: Record<string, string> = {};

        submissionData.values?.forEach((val: any) => {
            const field = template?.fields?.find((f: any) => f.field_id === val.field_id);
            const fieldType = field?.field_type || val.field?.field_type;

            if (fieldType === "grid") {
                if (!initialGridVals[val.field_id]) {
                    initialGridVals[val.field_id] = [];
                }
                try {
                    const rowObj = JSON.parse(val.value_text);
                    initialGridVals[val.field_id].push(rowObj);
                } catch (e) {}
            } else {
                initialVals[val.field_id] = val.value_text;
            }

            if (val.is_valid === false) {
                errorsMap[val.field_id] = val.validation_error || "Out of range value";
            }
        });

        setValues(initialVals);
        setGridValues(initialGridVals);
        setValidationErrors(errorsMap);
        setCorrectiveAction(submissionData.corrective_actions?.[0]?.action_taken || "");
        setShowCorrectiveActionInput(submissionData.corrective_actions?.length > 0 || Object.keys(errorsMap).length > 0);
        // A correction is signed afresh: the old signature vouched for the old readings.
        setHasSigned(editSubmissionId ? false : !!submissionData.signatures?.[0]?.signature_url);
    }, [loadSubmissionId, submissionData]);

    // Initialize fields
    useEffect(() => {
        if (!template || loadSubmissionId) return;
        const initialVals: Record<string, string> = {};
        const initialGridVals: Record<string, any[]> = {};

        template.fields?.forEach((f: any) => {
            if (f.field_type === "grid") {
                initialGridVals[f.field_id] = [];
            } else {
                initialVals[f.field_id] = "";
            }
        });
        setValues(initialVals);
        setGridValues(initialGridVals);
        setValidationErrors({});
        setCorrectiveAction("");
        setShowCorrectiveActionInput(false);
        setHasSigned(false);
        // Wipe the canvas too, or a previous template's signature stays drawn
        // on the pad while hasSigned reads false.
        padRef.current?.clear();
    }, [template]);

    // Check if field is filled up
    const isFieldFilled = (fieldId: string, fieldType: string) => {
        if (fieldType === 'checkbox') {
            return values[fieldId] === "true";
        }
        if (fieldType === 'grid') {
            return (gridValues[fieldId] || []).length > 0;
        }
        return !!values[fieldId]?.trim();
    };

    // Handle field updates & validations
    const handleFieldChange = (fieldId: string, value: string) => {
        const field = template.fields?.find((f: any) => f.field_id === fieldId);
        if (!field) return;

        setValues(prev => {
            const nextVals = { ...prev, [fieldId]: value };

            // Validate value in real time
            const siblingArray = Object.entries(nextVals).map(([fid, val]) => ({ field_id: fid, value_text: val }));
            const valConfig = Array.isArray(field.validation) ? field.validation[0] : field.validation || null;
            const error = validateValue(value, field, valConfig, siblingArray);

            setValidationErrors(prevErrors => {
                const nextErrors = { ...prevErrors };
                if (error) {
                    nextErrors[fieldId] = error;
                } else {
                    delete nextErrors[fieldId];
                }
                return nextErrors;
            });

            return nextVals;
        });
    };

    // Check if any error is range-related or validation fail
    useEffect(() => {
        const hasErrors = Object.keys(validationErrors).length > 0;
        setShowCorrectiveActionInput(hasErrors);
    }, [validationErrors]);

    // Grid controls
    const addGridRow = (fieldId: string) => {
        const field = template.fields?.find((f: any) => f.field_id === fieldId);
        if (!field) return;

        const rowValues: Record<string, string> = {};
        field.grid_columns_json?.forEach((col: any) => {
            rowValues[col.name] = col.type === "checkbox" ? "false" : "";
        });

        setGridValues(prev => ({
            ...prev,
            [fieldId]: [...(prev[fieldId] || []), rowValues]
        }));
    };

    const removeGridRow = async (fieldId: string, rowIndex: number) => {
        // An empty row goes straight away; one with something typed in asks first.
        const row = (gridValues[fieldId] || [])[rowIndex] || {};
        const hasValue = Object.values(row).some(
            (v) => v !== undefined && v !== null && String(v).trim() !== "" && String(v) !== "false"
        );
        if (hasValue && !(await confirm({
            title: `Remove item ${rowIndex + 1}?`,
            description: "What you entered in this row will be cleared from the form.",
            confirmLabel: "Remove row",
            variant: "danger",
        }))) return;
        setGridValues(prev => ({
            ...prev,
            [fieldId]: (prev[fieldId] || []).filter((_, idx) => idx !== rowIndex)
        }));
    };

    const handleGridCellChange = (fieldId: string, rowIndex: number, colName: string, value: string) => {
        setGridValues(prev => {
            const rows = [...(prev[fieldId] || [])];
            rows[rowIndex] = { ...rows[rowIndex], [colName]: value };
            return { ...prev, [fieldId]: rows };
        });
    };

    /** Upload for a per-field 'photo' input. Inert while previewing. */
    const handleFieldPhoto = async (fieldId: string, file: File) => {
        if (isReadOnly) return;
        const oldUrl = values[fieldId];
        setUploadingFieldId(fieldId);
        try {
            const compressed = await compressImage(file);
            const formData = new FormData();
            formData.append("file", compressed);
            const res = await apiUpload<any>("/upload/checklist-proof", formData);
            handleFieldChange(fieldId, res.url);

            // Clean up replaced old photo in storage if there was one
            if (oldUrl && oldUrl !== res.url) {
                apiDelete("/upload/checklist-proof", { url: oldUrl }).catch(() => {});
            }
        } catch (err: any) {
            console.error("Compliance photo upload failed:", err);
            toast.error(err?.message || "Failed to upload photo");
        } finally {
            setUploadingFieldId(null);
        }
    };

    /** Remove an uploaded photo from storage, database, and form state */
    const handleRemovePhoto = async (fieldId: string) => {
        if (isReadOnly) return;
        const currentUrl = values[fieldId];
        if (!currentUrl) return;

        const fieldLabel = template?.fields?.find((f: any) => f.field_id === fieldId)?.label;
        if (!(await confirm({
            title: fieldLabel ? `Remove the photo for "${fieldLabel}"?` : "Remove this photo?",
            description: editSubmissionId
                ? "The photo will be taken off this correction. You can add a new one before saving."
                : "The photo will be deleted straight away. This cannot be undone.",
            confirmLabel: "Remove photo",
            variant: "danger",
        }))) return;

        // While correcting a saved log the photo is still part of that record
        // (and of its audit trail) until the correction is saved, so it is only
        // taken off the form, never deleted from storage.
        if (editSubmissionId) {
            handleFieldChange(fieldId, "");
            return;
        }

        setRemovingFieldId(fieldId);
        try {
            await apiDelete("/upload/checklist-proof", {
                url: currentUrl,
                submission_id: submissionId || null,
                field_id: fieldId
            });
            handleFieldChange(fieldId, "");
            toast.success("Photo removed");
        } catch (err: any) {
            console.error("Failed to remove photo:", err);
            // Even if server cleanup had a minor hiccup, clear form state so user isn't stuck
            handleFieldChange(fieldId, "");
            toast.success("Photo removed");
        } finally {
            setRemovingFieldId(null);
        }
    };

    const uploadSignature = async (): Promise<string | null> => {
        const blob = await padRef.current?.toBlob();
        if (!blob) return null;

        const file = new File([blob], "signature.png", { type: "image/png" });
        const formData = new FormData();
        formData.append("file", file);

        try {
            const res = await apiUpload<any>("/upload/compliance-signature", formData);
            return res.url;
        } catch (err) {
            console.error("Signature upload failed:", err);
            // Deliberately rethrown. This used to warn "Continuing anyway" and
            // return null, which submitted the log unsigned — the one outcome a
            // template asking for a signature must never produce.
            throw new Error("Your signature could not be uploaded. Please try again.");
        }
    };

    // Submission handler
    const handleSubmit = async () => {
        // Enforce validations check
        const missingRequired: string[] = [];
        template.fields?.forEach((f: any) => {
            const valConfig = Array.isArray(f.validation) ? f.validation[0] : f.validation || null;

            // Check conditional requirement first
            let isConditionallyRequired = false;
            if (valConfig?.conditional_field_id) {
                const siblingVal = values[valConfig.conditional_field_id] ?? '';
                if (siblingVal === valConfig.conditional_value) {
                    isConditionallyRequired = true;
                }
            }

            if (!f.is_required && !isConditionallyRequired) return;

            // A required grid means at least one row, mirroring the server.
            if (f.field_type === "grid") {
                if ((gridValues[f.field_id] || []).length === 0) {
                    missingRequired.push(f.label);
                }
                return;
            }

            // A required checkbox must be explicitly checked
            if (f.field_type === "checkbox") {
                if (values[f.field_id] !== "true") {
                    missingRequired.push(f.label);
                }
                return;
            }

            const val = values[f.field_id];
            if (val === undefined || val === null || val.trim() === "") {
                missingRequired.push(f.label);
            }
        });

        if (missingRequired.length > 0) {
            toast.error(`Please complete required fields: ${missingRequired.join(", ")}`);
            return;
        }

        const hasErrors = Object.keys(validationErrors).length > 0;
        if (hasErrors) {
            if (template.corrective_action_required && !correctiveAction.trim()) {
                toast.error("Validation failed. Corrective action is required to submit.");
                return;
            }
            if ((shiftId || checklistItemId) && !correctiveAction.trim()) {
                toast.error("Out-of-range reading detected. Corrective action is required to complete this shift task.");
                return;
            }
        }

        if (template.employee_signature_required && !hasSigned) {
            toast.error("Your signature is required to submit.");
            return;
        }

        // Mirrors the server rule in submitComplianceLog, so this fails here
        // rather than after a round trip. The server remains the authority.
        if (template.photo_required) {
            const hasPhoto = template.fields?.some(
                (f: any) => f.field_type === "photo" && (values[f.field_id] || "").trim() !== ""
            );
            if (!hasPhoto) {
                toast.error("A photo is required to submit this log.");
                return;
            }
        }

        setIsSubmitting(true);
        try {
            // Upload signature image if drawn
            const signatureUrl = await uploadSignature();

            // Construct payload
            const payloadValues: any[] = [];

            // Standard fields
            Object.entries(values).forEach(([fieldId, valText]) => {
                payloadValues.push({
                    field_id: fieldId,
                    row_index: 0,
                    value_text: valText
                });
            });

            // Grid fields
            Object.entries(gridValues).forEach(([fieldId, rows]) => {
                rows.forEach((row, rIdx) => {
                    // Save the entire row values as JSON string
                    payloadValues.push({
                        field_id: fieldId,
                        row_index: rIdx,
                        value_text: JSON.stringify(row)
                    });
                });
            });

            const manualBody = manualEntry ? {
                values: payloadValues,
                corrective_action: correctiveAction || null,
                employee_signature_url: signatureUrl || null,
                // datetime-local is the browser's local time; sent as an
                // instant so the server never has to guess the zone.
                recorded_at: new Date(manualEntry.recordedAt).toISOString(),
                reason: manualEntry.reason,
            } : null;

            const res = manualBody && editSubmissionId
                ? await apiPatch<any>(`/compliance-reports/manual/${editSubmissionId}`, manualBody)
                : manualBody
                ? await apiPost<any>("/compliance-reports/manual", {
                    ...manualBody,
                    template_id: template.template_id,
                    recorded_for: manualEntry!.recordedFor,
                })
                : await apiPost<any>("/compliance-submissions", {
                    template_id: template.template_id,
                    shift_id: shiftId || null,
                    checklist_item_id: checklistItemId || null,
                    values: payloadValues,
                    corrective_action: correctiveAction || null,
                    employee_signature_url: signatureUrl || null
                });

            if (res.success) {
                toast.success(
                    editSubmissionId ? "Manual compliance log updated"
                        : manualEntry ? "Manual compliance log added"
                        : "Compliance log submitted successfully"
                );
                onComplete?.(res.submission_id || res.data?.submission_id || "");
                onClose();
            } else {
                toast.error(res.error || "Failed to submit log");
            }
        } catch (err: any) {
            console.error("Submit compliance error:", err);
            // The server's refusals are specific and actionable — a missing
            // signature, a missing photo, a value out of range. Reporting all of
            // them as "Internal server error" told the person nothing about what
            // to fix.
            toast.error(err?.message || "Internal server error during submission");
        } finally {
            setIsSubmitting(false);
        }
    };

    /*
     * The fields, rendered once and used twice — inside the dialog the
     * employee fills in, and inline in the template builder's preview.
     */
    const sortedFields = React.useMemo(() => {
        if (!template?.fields || !Array.isArray(template.fields)) return [];
        return [...template.fields].sort((a: any, b: any) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
    }, [template?.fields]);

    const fieldsBody = (
        <>
        {/* Render Fields */}
        {sortedFields.map((field: any) => {
            if (field.field_type === "header") {
                return (
                    <div key={field.field_id} className="pt-2 border-b border-slate-100 pb-1">
                        <h4 className="text-xs font-black text-[hsl(var(--brand))] uppercase tracking-wider">{field.label}</h4>
                        {field.instructions && (
                            <p className="text-xs text-slate-500">{field.instructions}</p>
                        )}
                    </div>
                );
            }

            if (field.field_type === "grid") {
                return (
                    <div key={field.field_id} className="space-y-2">
                        <div className="flex items-center justify-between">
                            <Label className="text-sm font-semibold text-slate-800">
                                {field.label}{' '}
                                {field.is_required && (
                                    <span className={isFieldFilled(field.field_id, field.field_type) ? "text-slate-400 font-normal transition-colors" : "text-rose-500 font-bold transition-colors animate-pulse"}>
                                        *
                                    </span>
                                )}
                            </Label>
                            {!isReadOnly && (
                                <Button
                                    type="button"
                                    size="sm"
                                    onClick={() => addGridRow(field.field_id)}
                                    className="h-9 shrink-0 gap-1 border border-slate-200 bg-slate-50 text-xs text-slate-700 shadow-sm hover:bg-slate-100 sm:h-7"
                                >
                                    <Plus className="h-3.5 w-3.5" />
                                    Add Item Row
                                </Button>
                            )}
                        </div>
                        {field.instructions && (
                            <p className="text-[10px] text-slate-500">{field.instructions}</p>
                        )}

                        {/* Grid rows */}
                        {(gridValues[field.field_id] || []).length === 0 ? (
                            <div className="py-4 text-center text-xs text-slate-400 border border-dashed border-slate-200 rounded-lg bg-slate-50/50">
                                No rows added. {!isReadOnly && "Tap 'Add Item Row'."}
                            </div>
                        ) : isMobile ? (
                            /*
                             * One card per row on a phone instead of the
                             * table. A five-column grid inside a dialog
                             * meant the entry fields sat off-screen behind
                             * a horizontal scroll, with the header that
                             * says which column is which scrolling away
                             * from the input it labels. Cards put the label
                             * beside its own field and let the thumb move
                             * straight down the row.
                             */
                            <div className="space-y-2.5">
                                {(gridValues[field.field_id] || []).map((row, rIdx) => (
                                    <div
                                        key={rIdx}
                                        className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm"
                                    >
                                        <div className="mb-2 flex items-center justify-between">
                                            <span className="text-[10px] font-black uppercase tracking-wider text-slate-400">
                                                Item {rIdx + 1}
                                            </span>
                                            {!isReadOnly && (
                                                <Button
                                                    type="button"
                                                    variant="ghost"
                                                    size="sm"
                                                    onClick={() => removeGridRow(field.field_id, rIdx)}
                                                    className="-mr-1 h-9 gap-1 px-2 text-xs text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                                                >
                                                    <Trash2 className="h-3.5 w-3.5" />
                                                    Remove
                                                </Button>
                                            )}
                                        </div>

                                        <div className="space-y-2.5">
                                            {field.grid_columns_json?.map((col: any) => (
                                                <div
                                                    key={col.id}
                                                    className="flex items-center justify-between gap-3"
                                                >
                                                    <span className="min-w-0 flex-1 text-xs font-semibold text-slate-600">
                                                        {col.name}
                                                    </span>
                                                    <div className="w-36 shrink-0">
                                                        {col.type === "checkbox" ? (
                                                            <input
                                                                type="checkbox"
                                                                checked={row[col.name] === "true"}
                                                                disabled={isReadOnly}
                                                                onChange={(e) => handleGridCellChange(field.field_id, rIdx, col.name, e.target.checked ? "true" : "false")}
                                                                className="h-6 w-6 rounded border-slate-300 text-[hsl(var(--brand))] focus:ring-[hsl(var(--brand))]"
                                                            />
                                                        ) : col.type === "yesno" ? (
                                                            <NativeSelect
                                                                value={row[col.name]}
                                                                disabled={isReadOnly}
                                                                onChange={(e) => handleGridCellChange(field.field_id, rIdx, col.name, e.target.value)}
                                                            >
                                                                <option value="">-</option>
                                                                <option value="Yes">Yes</option>
                                                                <option value="No">No</option>
                                                            </NativeSelect>
                                                        ) : isNumericFieldType(col.type) ? (
                                                            <SignedNumberInput
                                                                value={row[col.name] ?? ""}
                                                                onChange={(v) => handleGridCellChange(field.field_id, rIdx, col.name, v)}
                                                                unit={unitFor(col.type)}
                                                                allowNegative={allowsNegative(col.type)}
                                                                integer={col.type === "number"}
                                                                disabled={isReadOnly}
                                                                aria-label={col.name}
                                                            />
                                                        ) : (
                                                            <Input
                                                                type="text"
                                                                value={row[col.name]}
                                                                disabled={isReadOnly}
                                                                onChange={(e) => handleGridCellChange(field.field_id, rIdx, col.name, e.target.value)}
                                                                className="h-11 border-slate-200 bg-white text-right text-slate-800 focus:border-[hsl(var(--brand))] focus:ring-[hsl(var(--brand))]"
                                                            />
                                                        )}
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        ) : (
                            <div className="overflow-x-auto border border-slate-200 rounded-lg">
                                <table className="min-w-full divide-y divide-slate-100 text-xs">
                                    <thead className="bg-slate-50">
                                        <tr>
                                            {field.grid_columns_json?.map((col: any) => (
                                                <th key={col.id} className="px-3 py-2 text-left font-medium text-slate-400">{col.name}</th>
                                            ))}
                                            {!isReadOnly && <th className="px-3 py-2 text-right">Actions</th>}
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-100 bg-white">
                                        {(gridValues[field.field_id] || []).map((row, rIdx) => (
                                            <tr key={rIdx} className="hover:bg-slate-50/50">
                                                {field.grid_columns_json?.map((col: any) => (
                                                    <td key={col.id} className="px-3 py-1">
                                                        {col.type === "checkbox" ? (
                                                            <input
                                                                type="checkbox"
                                                                checked={row[col.name] === "true"}
                                                                disabled={isReadOnly}
                                                                onChange={(e) => handleGridCellChange(field.field_id, rIdx, col.name, e.target.checked ? "true" : "false")}
                                                                className="rounded border-slate-350 text-[hsl(var(--brand))] focus:ring-[hsl(var(--brand))]"
                                                            />
                                                        ) : col.type === "yesno" ? (
                                                            <select
                                                                value={row[col.name]}
                                                                disabled={isReadOnly}
                                                                onChange={(e) => handleGridCellChange(field.field_id, rIdx, col.name, e.target.value)}
                                                                className="bg-white border border-slate-200 rounded px-1.5 py-0.5 text-slate-800 outline-none text-xs"
                                                            >
                                                                <option value="">-</option>
                                                                <option value="Yes">Yes</option>
                                                                <option value="No">No</option>
                                                            </select>
                                                        ) : isNumericFieldType(col.type) ? (
                                                            <SignedNumberInput
                                                                size="sm"
                                                                value={row[col.name] ?? ""}
                                                                onChange={(v) => handleGridCellChange(field.field_id, rIdx, col.name, v)}
                                                                unit={unitFor(col.type)}
                                                                allowNegative={allowsNegative(col.type)}
                                                                integer={col.type === "number"}
                                                                disabled={isReadOnly}
                                                                aria-label={col.name}
                                                                className="min-w-36"
                                                            />
                                                        ) : (
                                                            <Input
                                                                type="text"
                                                                value={row[col.name]}
                                                                disabled={isReadOnly}
                                                                onChange={(e) => handleGridCellChange(field.field_id, rIdx, col.name, e.target.value)}
                                                                className="h-7 bg-white border-slate-200 text-slate-800 text-xs min-w-20 focus:border-[hsl(var(--brand))] focus:ring-[hsl(var(--brand))]"
                                                            />
                                                        )}
                                                    </td>
                                                ))}
                                                {!isReadOnly && (
                                                    <td className="px-3 py-1 text-right">
                                                        <Button
                                                            type="button"
                                                            variant="ghost"
                                                            size="icon"
                                                            onClick={() => removeGridRow(field.field_id, rIdx)}
                                                            className="h-6 w-6 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded"
                                                        >
                                                            <Trash2 className="h-3 w-3" />
                                                        </Button>
                                                    </td>
                                                )}
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </div>
                );
            }

            return (
                <div key={field.field_id} className="space-y-1">
                    <div className="flex items-center justify-between">
                        <Label className="text-sm font-medium text-slate-755">
                            {field.label}{' '}
                            {field.is_required && (
                                <span className={isFieldFilled(field.field_id, field.field_type) ? "text-slate-400 font-normal transition-colors" : "text-rose-500 font-bold transition-colors animate-pulse"}>
                                    *
                                </span>
                            )}
                        </Label>
                        {validationErrors[field.field_id] && (
                            <span className="text-[10px] text-amber-600 font-bold flex items-center gap-0.5">
                                <AlertCircle className="h-3.5 w-3.5" />
                                Out of safe range
                            </span>
                        )}
                    </div>
                    {field.instructions && (
                        <p className="text-[10px] text-slate-500">{field.instructions}</p>
                    )}

                    {field.field_type === "dropdown" ? (
                        /* Options come from the template. A dropdown
                           with none configured says so rather than
                           rendering an empty, unusable select. */
                        (field.options_json?.length ?? 0) === 0 ? (
                            <p className="rounded-lg border border-dashed border-amber-300 bg-amber-50 px-3 py-2 text-[11px] font-semibold text-amber-700">
                                No options have been configured for this dropdown yet.
                            </p>
                        ) : (
                            <NativeSelect
                                value={values[field.field_id] || ""}
                                disabled={isReadOnly}
                                onChange={(e) => handleFieldChange(field.field_id, e.target.value)}
                                className="h-11 border-slate-200 bg-white text-slate-800 sm:h-9"
                            >
                                <option value="">-- Select --</option>
                                {field.options_json.map((opt: string) => (
                                    <option key={opt} value={opt}>{opt}</option>
                                ))}
                            </NativeSelect>
                        )
                    ) : field.field_type === "checklist" ? (
                        (field.options_json?.length ?? 0) === 0 ? (
                            <p className="rounded-lg border border-dashed border-amber-300 bg-amber-50 px-3 py-2 text-[11px] font-semibold text-amber-700">
                                No items have been configured for this checklist yet.
                            </p>
                        ) : (
                            <div className="space-y-1.5">
                                {field.options_json.map((opt: string) => {
                                    const selected = parseChecklistValue(values[field.field_id] || "");
                                    const checked = selected.includes(opt);
                                    return (
                                        <label
                                            key={opt}
                                            className={cn(
                                                "flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border border-slate-200 bg-white px-3 py-2 sm:min-h-9",
                                                checked && "border-[hsl(var(--brand))]/40 bg-[hsl(var(--brand-light))]/10",
                                                isReadOnly && "cursor-default opacity-70"
                                            )}
                                        >
                                            <input
                                                type="checkbox"
                                                checked={checked}
                                                disabled={isReadOnly}
                                                onChange={(e) => {
                                                    // Rebuilt in the template's own order, so the
                                                    // stored answer reads the same way the form does.
                                                    const next = e.target.checked
                                                        ? [...selected, opt]
                                                        : selected.filter((v) => v !== opt);
                                                    const ordered = field.options_json.filter((o: string) => next.includes(o));
                                                    handleFieldChange(field.field_id, serialiseChecklistValue(ordered));
                                                }}
                                                className="h-5 w-5 rounded border-slate-300 text-[hsl(var(--brand))] focus:ring-[hsl(var(--brand))] sm:h-4 sm:w-4"
                                            />
                                            <span className="text-sm text-slate-700 sm:text-xs">{opt}</span>
                                        </label>
                                    );
                                })}
                            </div>
                        )
                    ) : field.field_type === "signature" ? (
                        values[field.field_id] ? (
                            <div className="flex justify-center rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
                                <img src={values[field.field_id]} alt={`${field.label} signature`} className="max-h-28" />
                            </div>
                        ) : isReadOnly ? (
                            <p className="rounded-lg border border-dashed border-slate-200 bg-slate-50 px-3 py-4 text-center text-[11px] font-semibold text-slate-400">
                                Signature pad
                            </p>
                        ) : (
                            <ComplianceFieldSignature
                                height={isMobile ? 140 : 150}
                                onCaptured={(url: string) => handleFieldChange(field.field_id, url)}
                            />
                        )
                    ) : field.field_type === "photo" ? (
                        <div className="flex flex-wrap items-center gap-3">
                            {values[field.field_id] && (
                                <div className="h-16 w-16 shrink-0 overflow-hidden rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--muted))]">
                                    <img src={values[field.field_id]} alt={field.label} className="h-full w-full object-cover" />
                                </div>
                            )}
                            {!isReadOnly && (
                                // Remove lives here as a full-size pill rather than a 20px
                                // overlay on the thumbnail: this is tapped mid-shift on a phone.
                                <PhotoCapture
                                    label={field.label}
                                    busy={uploadingFieldId === field.field_id}
                                    hasPhoto={!!values[field.field_id]}
                                    onFile={(file) => handleFieldPhoto(field.field_id, file)}
                                    onRemove={() => handleRemovePhoto(field.field_id)}
                                    isRemoving={removingFieldId === field.field_id}
                                />
                            )}
                            {isReadOnly && !values[field.field_id] && (
                                <p className="text-[11px] font-semibold text-slate-400">No photo attached</p>
                            )}
                        </div>
                    ) : field.field_type === "textarea" ? (
                        <textarea
                            value={values[field.field_id] || ""}
                            disabled={isReadOnly}
                            onChange={(e) => handleFieldChange(field.field_id, e.target.value)}
                            className="w-full h-20 bg-white border border-slate-200 text-slate-800 rounded-lg px-3 py-2 text-base sm:text-sm sm:h-16 focus:outline-none focus:border-[hsl(var(--brand))] focus:ring-1 focus:ring-[hsl(var(--brand))]"
                        />
                    ) : field.field_type === "checkbox" ? (
                        /* The whole row is the label, so the tap
                           target is the full width rather than a
                           16px box. */
                        <label
                            className={cn(
                                "flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border border-slate-200 bg-white px-3 py-2 sm:min-h-0 sm:border-0 sm:bg-transparent sm:px-0 sm:py-0",
                                isReadOnly && "cursor-default opacity-70"
                            )}
                        >
                            <input
                                type="checkbox"
                                checked={values[field.field_id] === "true"}
                                disabled={isReadOnly}
                                onChange={(e) => handleFieldChange(field.field_id, e.target.checked ? "true" : "false")}
                                className="h-5 w-5 rounded border-slate-300 text-[hsl(var(--brand))] focus:ring-[hsl(var(--brand))] sm:h-4 sm:w-4"
                            />
                            <span className="text-sm text-slate-600 sm:text-xs sm:text-slate-500">
                                Yes / Enabled
                            </span>
                        </label>
                    ) : field.field_type === "yesno" ? (
                        /*
                         * A two-button segmented control rather than a
                         * pair of radios. Radio dots are roughly a 16px
                         * target sitting next to each other — a miss
                         * records the opposite answer on a compliance
                         * log, and these are read back as evidence.
                         * Each half here is a full-height button.
                         */
                        <div className="grid grid-cols-2 gap-2 sm:max-w-56">
                            {["Yes", "No"].map((choice) => {
                                const selected = values[field.field_id] === choice;
                                return (
                                    <button
                                        key={choice}
                                        type="button"
                                        disabled={isReadOnly}
                                        aria-pressed={selected}
                                        onClick={() => handleFieldChange(field.field_id, choice)}
                                        className={cn(
                                            "h-11 rounded-xl border text-sm font-bold transition-all sm:h-9",
                                            selected
                                                ? choice === "Yes"
                                                    ? "border-emerald-300 bg-emerald-50 text-emerald-700"
                                                    : "border-rose-300 bg-rose-50 text-rose-700"
                                                : "border-slate-200 bg-white text-slate-500 hover:bg-slate-50",
                                            isReadOnly && "cursor-default opacity-70"
                                        )}
                                    >
                                        {choice}
                                    </button>
                                );
                            })}
                        </div>
                    ) : isNumericFieldType(field.field_type) ? (
                        // The unit sits in the box and the sign is a switch: a
                        // temperature read "3" with nothing to say it was degrees,
                        // and a freezer's −18 could not be typed on a phone keypad,
                        // which has no minus key.
                        <SignedNumberInput
                            id={`field-${field.field_id}`}
                            value={values[field.field_id] || ""}
                            onChange={(v) => handleFieldChange(field.field_id, v)}
                            unit={unitFor(field.field_type)}
                            allowNegative={allowsNegative(field.field_type)}
                            integer={field.field_type === "number"}
                            disabled={isReadOnly}
                            placeholder={field.instructions || undefined}
                            aria-invalid={!!validationErrors[field.field_id]}
                        />
                    ) : (
                        <Input
                            type={
                                // Both were offered by the builder and then rendered as a
                                // free-text box, so a date could be typed in any format
                                // and no two logs agreed on one.
                                field.field_type === "date"
                                    ? "date"
                                    : field.field_type === "time"
                                        ? "time"
                                        : "text"
                            }
                            value={values[field.field_id] || ""}
                            disabled={isReadOnly}
                            onChange={(e) => handleFieldChange(field.field_id, e.target.value)}
                            className="h-11 border border-slate-200 bg-white text-slate-800 focus:border-[hsl(var(--brand))] focus:ring-[hsl(var(--brand))] sm:h-9"
                        />
                    )}

                    {validationErrors[field.field_id] && (
                        <p className="text-[10px] text-rose-500 font-medium">{validationErrors[field.field_id]}</p>
                    )}
                </div>
            );
        })}
        {confirmDialog}
        </>
    );

    if (!template) return null;

    /*
     * A submitted log is a RECORD, not a form. Rendering it through the form
     * with every input disabled showed greyed boxes, photos that would not
     * open, and no sign of who logged it or when. The report detail view
     * already lays a submission out as readings with units, tappable photos,
     * flags, corrective action, sign-off and signatures — so a log opened
     * from a shift reads exactly as it does in the Compliance module.
     */
    if (submissionId && !preview) {
        if (!submissionData) {
            return (
                <Dialog open={open} onOpenChange={onClose}>
                    <DialogContent variant="sheet" className="sm:max-w-md">
                        <DialogHeader className={sheetHeaderClass}>
                            <DialogTitle>{template.name}</DialogTitle>
                            <DialogDescription>Loading the submitted log…</DialogDescription>
                        </DialogHeader>
                        <DialogBody className="flex items-center justify-center py-10">
                            <Loader2 size={20} className="animate-spin text-[hsl(var(--brand))]" aria-hidden="true" />
                        </DialogBody>
                    </DialogContent>
                </Dialog>
            );
        }
        return (
            <ComplianceReportDetailDialog
                report={{ ...submissionData, template: submissionData.template ?? template }}
                onClose={onClose}
            />
        );
    }

    /*
     * Preview renders the very same field body inline. Everything below this
     * point is shared with the real form; only the chrome around it differs.
     */
    if (preview) {
        return (
            <div className="space-y-5 rounded-xl border border-slate-200 bg-white p-4">
                {(template.fields?.length ?? 0) === 0 ? (
                    <p className="py-8 text-center text-xs italic text-slate-400">
                        Add a field to see the form your staff will fill in.
                    </p>
                ) : (
                    <>{fieldsBody}</>
                )}
            </div>
        );
    }

    return (
        <Dialog open={open} onOpenChange={onClose}>
            <DialogContent
                variant="sheet"
                className="bg-white text-slate-800 border-slate-100 shadow-2xl sm:max-w-2xl sm:max-h-[90vh]"
            >
                <DialogHeader className={sheetHeaderClass}>
                    <DialogTitle className="flex items-center gap-2 text-base font-black text-slate-950 sm:text-lg">
                        <Sparkles className="h-5 w-5 shrink-0 text-[hsl(var(--brand))]" />
                        <span className="min-w-0">{template.name}</span>
                    </DialogTitle>
                    {template.description && (
                        <p className="text-xs text-slate-500">{template.description}</p>
                    )}
                </DialogHeader>

                {/* The panel has a bounded height and this is the only part that
                    scrolls, so Submit stays reachable without scrolling to the
                    bottom of a long checklist. */}
                <DialogBody className="space-y-5 border-t border-slate-100 py-4">
                    {manualEntry?.summary}
                    {fieldsBody}
                    {/* Warning Alerts / Corrective Action */}
                    {showCorrectiveActionInput && (
                        <div className="p-4 bg-amber-50 border border-amber-200 rounded-xl space-y-3 shadow-sm">
                            <div className="flex items-start space-x-2 text-amber-800 text-xs">
                                <FileWarning className="h-4 w-4 shrink-0 mt-0.5 text-amber-600" />
                                <div className="space-y-1">
                                    <span className="font-black uppercase tracking-wider text-amber-900">Validation Warning Raised</span>
                                    <p className="text-amber-755">
                                        One or more values logged fall outside acceptable compliance levels.
                                        {(template.corrective_action_required || shiftId || checklistItemId)
                                            ? " You must document what immediate corrective action was taken before saving."
                                            : " Please document what immediate corrective action was taken."}
                                    </p>
                                </div>
                            </div>
                            <div className="space-y-1">
                                <Label className="text-xs font-bold text-amber-900">
                                    Corrective Action Taken {(template.corrective_action_required || shiftId || checklistItemId) ? "*" : "(Recommended)"}
                                </Label>
                                <textarea
                                    value={correctiveAction}
                                    disabled={isReadOnly}
                                    onChange={(e) => setCorrectiveAction(e.target.value)}
                                    placeholder="e.g. Moved milk cases to backup chiller room. Reported door seal leak to Deli Manager."
                                    className="w-full h-20 bg-white border border-amber-200 rounded-lg px-3 py-2 text-base sm:text-xs sm:h-16 text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-amber-500 focus:border-amber-500"
                                />
                            </div>
                        </div>
                    )}

                    {/* Handwritten Signature Draw Area */}
                    {template.employee_signature_required && !preview && (
                        <div className="space-y-2">
                            <Label className="text-sm font-semibold flex items-center gap-1.5 text-slate-700">
                                <Pen className="h-4 w-4 text-[hsl(var(--brand))]" />
                                Employee Signature Sign-Off <span className="text-rose-500">*</span>
                            </Label>
                            {submissionId ? (
                                <div className="border border-slate-200 bg-white rounded-xl p-3 flex justify-center shadow-sm">
                                    {submissionData?.signatures?.[0]?.signature_url ? (
                                        <img 
                                            src={submissionData.signatures[0].signature_url} 
                                            alt="Employee Signature" 
                                            className="max-h-24 object-contain" 
                                        />
                                    ) : (
                                        <div className="text-xs text-slate-400 italic py-4">No signature logged</div>
                                    )}
                                </div>
                            ) : (
                                <SignaturePad
                                    ref={padRef}
                                    onChange={setHasSigned}
                                    disabled={isSubmitting}
                                    height={isMobile ? 140 : 150}
                                    label="Sign inside the box above"
                                />
                            )}
                        </div>
                    )}
                </DialogBody>

                <DialogFooter className="gap-2 border-t border-slate-100 pt-3 sm:pt-4">
                    <Button
                        type="button"
                        variant="outline"
                        onClick={onClose}
                        disabled={isSubmitting}
                        className="h-11 border-slate-200 bg-white text-slate-600 hover:bg-slate-50 sm:h-9"
                    >
                        {submissionId ? "Close" : "Cancel"}
                    </Button>
                    {!isReadOnly && (
                        <Button
                            type="button"
                            onClick={handleSubmit}
                            disabled={isSubmitting}
                            className="flex h-11 items-center justify-center gap-1.5 bg-[hsl(var(--brand))] font-semibold text-white hover:bg-[hsl(var(--brand))]/90 sm:h-9"
                        >
                            {isSubmitting ? (
                                <>Saving...</>
                            ) : (
                                <>
                                    <Check className="h-4 w-4" />
                                    {editSubmissionId ? "Save Changes" : manualEntry ? "Add Manual Log" : "Submit Compliance Log"}
                                </>
                            )}
                        </Button>
                    )}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
