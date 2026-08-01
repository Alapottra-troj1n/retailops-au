import React, { useState, useRef, useEffect } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiGet, apiPost, apiUpload } from "@/lib/api-client";
import { validateValue } from "@/lib/compliance-validation";
import { AlertCircle, FileWarning, Pen, RotateCcw, Check, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { useQuery } from "@tanstack/react-query";

interface FormRunnerProps {
    template: any;
    shiftId?: string | null;
    submissionId?: string | null;
    open: boolean;
    onClose: () => void;
    onComplete?: (submissionId: string) => void;
}

export function FormRunner({ template, shiftId, submissionId, open, onClose, onComplete }: FormRunnerProps) {
    const [values, setValues] = useState<Record<string, string>>({});
    const [gridValues, setGridValues] = useState<Record<string, any[]>>({}); // field_id -> array of row objects
    const [validationErrors, setValidationErrors] = useState<Record<string, string>>({});
    const [correctiveAction, setCorrectiveAction] = useState("");
    const [showCorrectiveActionInput, setShowCorrectiveActionInput] = useState(false);
    const [isSubmitting, setIsSubmitting] = useState(false);

    // Signature drawing state
    const [hasSigned, setHasSigned] = useState(false);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const isDrawingRef = useRef(false);

    // Fetch submission details if it's already completed (view mode)
    const { data: submissionData } = useQuery({
        queryKey: ["compliance-submission", submissionId],
        queryFn: () => submissionId ? apiGet<any>(`/compliance-submissions/${submissionId}`) : Promise.resolve(null),
        enabled: !!submissionId
    });

    // Populate submission details in view mode
    useEffect(() => {
        if (!submissionId || !submissionData) return;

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
        setShowCorrectiveActionInput(submissionData.corrective_actions?.length > 0);
        setHasSigned(!!submissionData.signatures?.[0]?.signature_url);
    }, [submissionId, submissionData]);

    // Initialize fields
    useEffect(() => {
        if (!template || submissionId) return;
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
            const error = validateValue(value, field, field.validation?.[0] || null, siblingArray);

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
        setShowCorrectiveActionInput(hasErrors && template.corrective_action_required);
    }, [validationErrors, template]);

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

    const removeGridRow = (fieldId: string, rowIndex: number) => {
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

    // Signature drawing canvas functions
    const getCoordinates = (e: React.MouseEvent | React.TouchEvent) => {
        const canvas = canvasRef.current;
        if (!canvas) return { x: 0, y: 0 };
        const rect = canvas.getBoundingClientRect();

        let clientX = 0;
        let clientY = 0;

        if ('touches' in e) {
            if (e.touches.length === 0) return { x: 0, y: 0 };
            clientX = e.touches[0].clientX;
            clientY = e.touches[0].clientY;
        } else {
            clientX = e.clientX;
            clientY = e.clientY;
        }

        return {
            x: clientX - rect.left,
            y: clientY - rect.top
        };
    };

    const startDrawing = (e: React.MouseEvent | React.TouchEvent) => {
        e.preventDefault();
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        const { x, y } = getCoordinates(e);
        ctx.beginPath();
        ctx.moveTo(x, y);
        isDrawingRef.current = true;
    };

    const draw = (e: React.MouseEvent | React.TouchEvent) => {
        if (!isDrawingRef.current) return;
        e.preventDefault();
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        const { x, y } = getCoordinates(e);
        ctx.lineTo(x, y);
        ctx.strokeStyle = "#0f172a";
        ctx.lineWidth = 2;
        ctx.stroke();
        setHasSigned(true);
    };

    const stopDrawing = () => {
        isDrawingRef.current = false;
    };

    const clearSignature = () => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        setHasSigned(false);
    };

    const uploadSignature = async (): Promise<string | null> => {
        const canvas = canvasRef.current;
        if (!canvas || !hasSigned) return null;

        return new Promise((resolve) => {
            canvas.toBlob(async (blob) => {
                if (!blob) {
                    resolve(null);
                    return;
                }
                const file = new File([blob], "signature.png", { type: "image/png" });
                const formData = new FormData();
                formData.append("file", file);

                try {
                    const res = await apiUpload<any>("/upload/compliance-signature", formData);
                    resolve(res.url);
                } catch (err) {
                    console.error("Signature upload failed:", err);
                    toast.error("Failed to upload signature. Continuing anyway.");
                    resolve(null);
                }
            }, "image/png");
        });
    };

    // Submission handler
    const handleSubmit = async () => {
        // Enforce validations check
        const missingRequired: string[] = [];
        template.fields?.forEach((f: any) => {
            if (f.is_required && f.field_type !== "grid") {
                const val = values[f.field_id];
                if (val === undefined || val === null || val.trim() === "") {
                    missingRequired.push(f.label);
                }
            }
        });

        if (missingRequired.length > 0) {
            toast.error(`Please complete required fields: ${missingRequired.join(", ")}`);
            return;
        }

        const hasErrors = Object.keys(validationErrors).length > 0;
        if (hasErrors && template.corrective_action_required && !correctiveAction.trim()) {
            toast.error("Validation failed. Corrective action is required to submit.");
            return;
        }

        if (template.employee_signature_required && !hasSigned) {
            toast.error("Your signature is required to submit.");
            return;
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

            const res = await apiPost<any>("/compliance-submissions", {
                template_id: template.template_id,
                shift_id: shiftId || null,
                values: payloadValues,
                corrective_action: correctiveAction || null,
                employee_signature_url: signatureUrl || null
            });

            if (res.success) {
                toast.success("Compliance log submitted successfully");
                onComplete?.(res.submission_id || res.data?.submission_id || "");
                onClose();
            } else {
                toast.error(res.error || "Failed to submit log");
            }
        } catch (err) {
            console.error("Submit compliance error:", err);
            toast.error("Internal server error during submission");
        } finally {
            setIsSubmitting(false);
        }
    };

    if (!template) return null;

    return (
        <Dialog open={open} onOpenChange={onClose}>
            <DialogContent className="max-w-2xl bg-white text-slate-800 border border-slate-100 shadow-2xl overflow-y-auto max-h-[90vh] rounded-2xl p-6">
                <DialogHeader>
                    <DialogTitle className="text-lg font-black text-slate-950 flex items-center space-x-2">
                        <Sparkles className="h-5 w-5 text-[hsl(var(--brand))]" />
                        <span>{template.name}</span>
                    </DialogTitle>
                    {template.description && (
                        <p className="text-xs text-slate-500 mt-1">{template.description}</p>
                    )}
                </DialogHeader>

                <div className="space-y-5 py-4 border-t border-slate-100">
                    {/* Render Fields */}
                    {template.fields?.map((field: any) => {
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
                                        {!submissionId && (
                                            <Button
                                                type="button"
                                                size="sm"
                                                onClick={() => addGridRow(field.field_id)}
                                                className="bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200 text-xs shadow-sm h-7"
                                            >
                                                Add Item Row
                                            </Button>
                                        )}
                                    </div>
                                    {field.instructions && (
                                        <p className="text-[10px] text-slate-500">{field.instructions}</p>
                                    )}

                                    {/* Grid Table */}
                                    {(gridValues[field.field_id] || []).length === 0 ? (
                                        <div className="py-4 text-center text-xs text-slate-400 border border-dashed border-slate-200 rounded-lg bg-slate-50/50">
                                            No rows added. {!submissionId && "Click 'Add Item Row'."}
                                        </div>
                                    ) : (
                                        <div className="overflow-x-auto border border-slate-200 rounded-lg">
                                            <table className="min-w-full divide-y divide-slate-100 text-xs">
                                                <thead className="bg-slate-50">
                                                    <tr>
                                                        {field.grid_columns_json?.map((col: any) => (
                                                            <th key={col.id} className="px-3 py-2 text-left font-medium text-slate-400">{col.name}</th>
                                                        ))}
                                                        {!submissionId && <th className="px-3 py-2 text-right">Actions</th>}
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
                                                                            disabled={!!submissionId}
                                                                            onChange={(e) => handleGridCellChange(field.field_id, rIdx, col.name, e.target.checked ? "true" : "false")}
                                                                            className="rounded border-slate-350 text-[hsl(var(--brand))] focus:ring-[hsl(var(--brand))]"
                                                                        />
                                                                    ) : col.type === "yesno" ? (
                                                                        <select
                                                                            value={row[col.name]}
                                                                            disabled={!!submissionId}
                                                                            onChange={(e) => handleGridCellChange(field.field_id, rIdx, col.name, e.target.value)}
                                                                            className="bg-white border border-slate-200 rounded px-1.5 py-0.5 text-slate-800 outline-none text-xs"
                                                                        >
                                                                            <option value="">-</option>
                                                                            <option value="Yes">Yes</option>
                                                                            <option value="No">No</option>
                                                                        </select>
                                                                    ) : (
                                                                        <Input
                                                                            type={col.type === "number" || col.type === "decimal" ? "number" : "text"}
                                                                            value={row[col.name]}
                                                                            disabled={!!submissionId}
                                                                            onChange={(e) => handleGridCellChange(field.field_id, rIdx, col.name, e.target.value)}
                                                                            className="h-7 bg-white border-slate-200 text-slate-800 text-xs min-w-20 focus:border-[hsl(var(--brand))] focus:ring-[hsl(var(--brand))]"
                                                                        />
                                                                    )}
                                                                </td>
                                                            ))}
                                                            {!submissionId && (
                                                                <td className="px-3 py-1 text-right">
                                                                    <Button
                                                                        type="button"
                                                                        variant="ghost"
                                                                        size="icon"
                                                                        onClick={() => removeGridRow(field.field_id, rIdx)}
                                                                        className="h-6 w-6 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded"
                                                                    >
                                                                        <RotateCcw className="h-3 w-3" />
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

                                {field.field_type === "textarea" ? (
                                    <textarea
                                        value={values[field.field_id] || ""}
                                        disabled={!!submissionId}
                                        onChange={(e) => handleFieldChange(field.field_id, e.target.value)}
                                        className="w-full h-16 bg-white border border-slate-200 text-slate-800 rounded px-3 py-2 text-sm focus:outline-none focus:border-[hsl(var(--brand))] focus:ring-1 focus:ring-[hsl(var(--brand))]"
                                    />
                                ) : field.field_type === "checkbox" ? (
                                    <div className="flex items-center space-x-2">
                                        <input
                                            type="checkbox"
                                            checked={values[field.field_id] === "true"}
                                            disabled={!!submissionId}
                                            onChange={(e) => handleFieldChange(field.field_id, e.target.checked ? "true" : "false")}
                                            className="rounded border-slate-350 text-[hsl(var(--brand))] focus:ring-[hsl(var(--brand))] h-4 w-4"
                                        />
                                        <span className="text-xs text-slate-500">Yes / Enabled</span>
                                    </div>
                                ) : field.field_type === "yesno" ? (
                                    <div className="flex space-x-4">
                                        <label className="flex items-center space-x-1 cursor-pointer text-xs text-slate-700">
                                            <input
                                                type="radio"
                                                name={field.field_id}
                                                checked={values[field.field_id] === "Yes"}
                                                disabled={!!submissionId}
                                                onChange={() => handleFieldChange(field.field_id, "Yes")}
                                                className="border-slate-350 text-[hsl(var(--brand))] focus:ring-[hsl(var(--brand))]"
                                            />
                                            <span>Yes</span>
                                        </label>
                                        <label className="flex items-center space-x-1 cursor-pointer text-xs text-slate-700">
                                            <input
                                                type="radio"
                                                name={field.field_id}
                                                checked={values[field.field_id] === "No"}
                                                disabled={!!submissionId}
                                                onChange={() => handleFieldChange(field.field_id, "No")}
                                                className="border-slate-350 text-[hsl(var(--brand))] focus:ring-[hsl(var(--brand))]"
                                            />
                                            <span>No</span>
                                        </label>
                                    </div>
                                ) : (
                                    <Input
                                        type={["number", "decimal", "temperature", "weight", "currency"].includes(field.field_type) ? "number" : "text"}
                                        value={values[field.field_id] || ""}
                                        disabled={!!submissionId}
                                        onChange={(e) => handleFieldChange(field.field_id, e.target.value)}
                                        className="bg-white border border-slate-200 text-slate-800 h-9 focus:border-[hsl(var(--brand))] focus:ring-[hsl(var(--brand))]"
                                    />
                                )}

                                {validationErrors[field.field_id] && (
                                    <p className="text-[10px] text-rose-500 font-medium">{validationErrors[field.field_id]}</p>
                                )}
                            </div>
                        );
                    })}

                    {/* Warning Alerts / Corrective Action */}
                    {showCorrectiveActionInput && (
                        <div className="p-4 bg-amber-50 border border-amber-200 rounded-xl space-y-3 shadow-sm">
                            <div className="flex items-start space-x-2 text-amber-800 text-xs">
                                <FileWarning className="h-4 w-4 shrink-0 mt-0.5 text-amber-600" />
                                <div className="space-y-1">
                                    <span className="font-black uppercase tracking-wider text-amber-900">Validation Warning Raised</span>
                                    <p className="text-amber-755">One or more values logged fall outside acceptable compliance levels. You must document what immediate corrective action was taken before saving.</p>
                                </div>
                            </div>
                            <div className="space-y-1">
                                <Label className="text-xs font-bold text-amber-900">Corrective Action Taken *</Label>
                                <textarea
                                    value={correctiveAction}
                                    disabled={!!submissionId}
                                    onChange={(e) => setCorrectiveAction(e.target.value)}
                                    placeholder="e.g. Moved milk cases to backup chiller room. Reported door seal leak to Deli Manager."
                                    className="w-full h-16 bg-white border border-amber-200 rounded-lg px-2.5 py-1.5 text-xs text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-amber-500 focus:border-amber-500"
                                />
                            </div>
                        </div>
                    )}

                    {/* Handwritten Signature Draw Area */}
                    {template.employee_signature_required && (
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
                                <div className="border border-slate-200 bg-slate-50 rounded-xl p-3 flex flex-col items-center shadow-sm">
                                    <canvas
                                        ref={canvasRef}
                                        width={400}
                                        height={150}
                                        onMouseDown={startDrawing}
                                        onMouseMove={draw}
                                        onMouseUp={stopDrawing}
                                        onMouseLeave={stopDrawing}
                                        onTouchStart={startDrawing}
                                        onTouchMove={draw}
                                        onTouchEnd={stopDrawing}
                                        className="bg-white max-w-full cursor-crosshair border border-slate-200 rounded-lg shadow-inner"
                                    />
                                    <div className="flex items-center justify-between w-full mt-2.5 text-[10px] text-slate-500">
                                        <span>Draw your signature above inside the canvas</span>
                                        <Button
                                            type="button"
                                            size="sm"
                                            variant="outline"
                                            onClick={clearSignature}
                                            className="h-6 text-[10px] border-slate-200 hover:bg-slate-100 text-slate-600 bg-white"
                                        >
                                            Clear Signature
                                        </Button>
                                    </div>
                                </div>
                            )}
                        </div>
                    )}
                </div>

                <DialogFooter className="border-t border-slate-100 pt-4 flex gap-2">
                    <Button
                        type="button"
                        variant="outline"
                        onClick={onClose}
                        disabled={isSubmitting}
                        className="border-slate-200 text-slate-600 hover:bg-slate-50 bg-white"
                    >
                        {submissionId ? "Close" : "Cancel"}
                    </Button>
                    {!submissionId && (
                        <Button
                            type="button"
                            onClick={handleSubmit}
                            disabled={isSubmitting}
                            className="bg-[hsl(var(--brand))] hover:bg-[hsl(var(--brand))]/90 text-white font-semibold flex items-center gap-1.5 h-9"
                        >
                            {isSubmitting ? (
                                <>Saving...</>
                            ) : (
                                <>
                                    <Check className="h-4 w-4" />
                                    Submit Compliance Log
                                </>
                            )}
                        </Button>
                    )}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
