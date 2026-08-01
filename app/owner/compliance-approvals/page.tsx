"use client";

import React, { useState, useRef } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { DashboardLayout } from "@/components/layout";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiGet, apiPost, apiUpload } from "@/lib/api-client";
import { FileWarning, Check, X, ShieldAlert, Calendar, User, Pen, RotateCcw, ClipboardList } from "lucide-react";
import { toast } from "sonner";

export default function ComplianceApprovalsPage() {
    const queryClient = useQueryClient();
    const [selectedSub, setSelectedSub] = useState<any>(null);
    const [notes, setNotes] = useState("");
    const [isSubmitting, setIsSubmitting] = useState(false);

    // Canvas signature state
    const [hasSigned, setHasSigned] = useState(false);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const isDrawingRef = useRef(false);

    // Fetch submissions with status 'pending_approval'
    const { data: submissions = [], isLoading } = useQuery({
        queryKey: ["compliance-approvals-queue"],
        queryFn: async () => {
            const res = await apiGet<any[]>("/compliance-reports?status=pending_approval");
            return res;
        }
    });

    const approveMutation = useMutation({
        mutationFn: ({ id, payload }: { id: string; payload: any }) =>
            apiPost(`/compliance-submissions/${id}/approve`, payload),
        onSuccess: () => {
            toast.success("Review recorded successfully");
            setSelectedSub(null);
            setNotes("");
            setHasSigned(false);
            queryClient.invalidateQueries({ queryKey: ["compliance-approvals-queue"] });
        },
        onError: (err: any) => {
            toast.error(err.message || "Failed to submit approval review");
        },
        onSettled: () => {
            setIsSubmitting(false);
        }
    });

    // Signature canvas event handlers
    const getCoordinates = (e: React.MouseEvent | React.TouchEvent) => {
        const canvas = canvasRef.current;
        if (!canvas) return { x: 0, y: 0 };
        const rect = canvas.getBoundingClientRect();

        let clientX = 0;
        let clientY = 0;

        if ('touches' in e) {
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
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        const { x, y } = getCoordinates(e);
        ctx.lineTo(x, y);
        ctx.strokeStyle = "#1e293b"; // Clean charcoal color instead of white-on-white
        ctx.lineWidth = 3;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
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
                const file = new File([blob], "manager-signature.png", { type: "image/png" });
                const formData = new FormData();
                formData.append("file", file);

                try {
                    const res = await apiUpload<any>("/upload/compliance-signature", formData);
                    resolve(res.url);
                } catch (err) {
                    console.error("Manager signature upload failed:", err);
                    resolve(null);
                }
            }, "image/png");
        });
    };

    const handleReview = async (status: 'approved' | 'rejected') => {
        if (selectedSub.template?.manager_signature_required && !hasSigned) {
            toast.error("Your signature is required to sign off on this template.");
            return;
        }

        setIsSubmitting(true);
        const signatureUrl = await uploadSignature();

        approveMutation.mutate({
            id: selectedSub.submission_id,
            payload: {
                status,
                notes,
                manager_signature_url: signatureUrl
            }
        });
    };

    return (
        <DashboardLayout
            role="owner"
            pageTitle="Compliance Approvals Queue"
            pageDescription="Review and approve out-of-range logs, inspect corrective actions taken, and sign off."
        >
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">

                {/* 1. Queue list */}
                <div className="lg:col-span-1 space-y-4">
                    <h3 className="text-sm font-black text-slate-800 uppercase tracking-widest pl-1 mb-3">Pending Review ({submissions.length})</h3>
                    {isLoading ? (
                        <div className="py-8 text-center text-slate-400 text-xs font-semibold animate-pulse">Loading queue...</div>
                    ) : submissions.length === 0 ? (
                        <div className="py-16 text-center border-2 border-dashed border-slate-200 rounded-3xl bg-slate-50/50 text-slate-400 text-xs shadow-inner">
                            <Check className="h-8 w-8 mx-auto text-emerald-500 mb-2 p-1 bg-emerald-50 border border-emerald-200 rounded-full" />
                            <span className="font-bold">Queue is clean. No logs require review!</span>
                        </div>
                    ) : (
                        <div className="space-y-3">
                            {submissions.map((sub: any) => {
                                const isSelected = selectedSub?.submission_id === sub.submission_id;
                                const initials = (sub.submitted_by_name || "U")
                                    .split(" ")
                                    .map((n: string) => n[0])
                                    .join("")
                                    .toUpperCase()
                                    .slice(0, 2);

                                const catColors: Record<string, string> = {
                                    "food safety": "bg-emerald-50 text-emerald-700 border-emerald-100",
                                    "whs": "bg-orange-50 text-orange-700 border-orange-100",
                                    "work health & safety": "bg-orange-50 text-orange-700 border-orange-100",
                                    "quality checks": "bg-blue-50 text-blue-700 border-blue-100",
                                    "calibration": "bg-purple-50 text-purple-700 border-purple-100",
                                    "cleaning log": "bg-sky-50 text-sky-700 border-sky-100",
                                };
                                const categoryKey = sub.template?.category?.toLowerCase() || "";
                                const badgeStyle = catColors[categoryKey] || "bg-slate-50 text-slate-600 border-slate-100";

                                return (
                                    <button
                                        key={sub.submission_id}
                                        onClick={() => {
                                            setSelectedSub(sub);
                                            setNotes("");
                                            setHasSigned(false);
                                        }}
                                        className={`w-full text-left p-4 rounded-2xl border transition-all shadow-sm flex items-start space-x-3.5 ${isSelected
                                            ? "border-[hsl(var(--brand))] bg-[hsl(var(--brand-light))]/40 ring-2 ring-[hsl(var(--brand))]/10"
                                            : "border-slate-200 bg-white hover:border-slate-350 hover:shadow hover:-translate-y-px"
                                            }`}
                                    >
                                        <div className={`h-9 w-9 rounded-full flex items-center justify-center text-xs font-black shrink-0 ${isSelected ? "bg-[hsl(var(--brand))] text-white" : "bg-slate-150 text-slate-650"
                                            }`}>
                                            {initials}
                                        </div>

                                        <div className="flex-1 min-w-0 space-y-1">
                                            <div className="font-black text-sm text-slate-800 truncate leading-snug" title={sub.template?.name}>
                                                {sub.template?.name}
                                            </div>
                                            <div className="flex flex-wrap gap-1.5 items-center pt-0.5">
                                                <span className={`px-2.5 py-0.5 rounded-full border text-[9px] font-black uppercase tracking-wider ${badgeStyle}`}>
                                                    {sub.template?.category || "Log"}
                                                </span>
                                            </div>
                                            <div className="flex justify-between items-center text-[10px] text-slate-450 pt-1.5 font-bold">
                                                <span className="flex items-center gap-1">
                                                    <Calendar className="h-3.5 w-3.5 text-slate-350" />
                                                    {new Date(sub.submitted_at).toLocaleDateString()}
                                                </span>
                                                <span className="flex items-center gap-1 truncate max-w-24">
                                                    <User className="h-3.5 w-3.5 text-slate-350" />
                                                    {sub.submitted_by_name || "Unknown"}
                                                </span>
                                            </div>
                                        </div>
                                    </button>
                                );
                            })}
                        </div>
                    )}
                </div>

                {/* 2. Review Panel */}
                <div className="lg:col-span-2">
                    {selectedSub ? (
                        <Card className="border border-slate-200 bg-white text-slate-800 shadow-sm">
                            <CardContent className="pt-6 space-y-5">
                                <div className="border-b border-slate-100 pb-4 flex flex-col sm:flex-row sm:justify-between sm:items-center gap-3">
                                    <div>
                                        <div className="text-slate-400 text-[10px] uppercase font-black tracking-widest mb-0.5">{selectedSub.template?.category || "Compliance Log"}</div>
                                        <h4 className="text-xl font-black text-slate-800 leading-tight">{selectedSub.template?.name}</h4>
                                        <p className="text-xs text-slate-450 mt-1 font-semibold flex items-center gap-1">
                                            <Calendar size={14} className="text-slate-400" />
                                            Submitted by <strong className="text-slate-700">{selectedSub.submitted_by_name || "Unknown"}</strong> on {new Date(selectedSub.submitted_at).toLocaleString()}
                                        </p>
                                    </div>
                                    <span className="px-3 py-1 rounded-full bg-amber-50 text-amber-700 border border-amber-200 text-[10px] uppercase font-black tracking-wider flex items-center gap-1 self-start sm:self-center">
                                        <ShieldAlert size={14} className="text-amber-650 animate-bounce" />
                                        Pending Review
                                    </span>
                                </div>

                                {/* Form values detailed review */}
                                <div className="space-y-3">
                                    <Label className="text-[10px] text-slate-400 uppercase tracking-widest font-black">Logged Readings</Label>
                                    <div className="border border-slate-200 rounded-2xl overflow-hidden shadow-sm divide-y divide-slate-100 bg-white">
                                        {selectedSub.values?.map((val: any) => {
                                            const isValValid = val.is_valid;

                                            // Handle Grid Values representation
                                            let displayVal = val.value_text;
                                            if (val.field?.field_type === "grid" && val.value_text) {
                                                try {
                                                    const rowObj = JSON.parse(val.value_text);
                                                    displayVal = Object.entries(rowObj).map(([k, v]) => `${k}: ${v}`).join(", ");
                                                } catch (e) { }
                                            }

                                            return (
                                                <div
                                                    key={val.value_id}
                                                    className={`px-5 py-4 flex flex-col sm:flex-row sm:justify-between sm:items-center gap-2 text-xs transition-all ${!isValValid
                                                        ? "bg-amber-50/40 text-amber-800 border-l-4 border-l-amber-500 shadow-sm rounded-xl my-1"
                                                        : "bg-white text-slate-700 hover:bg-slate-50/50"
                                                        }`}
                                                >
                                                    <div className="space-y-1">
                                                        <div className="font-bold text-sm text-slate-800">{val.field?.label}</div>
                                                        {val.field?.instructions && (
                                                            <div className="text-[10px] text-slate-400 font-semibold">{val.field?.instructions}</div>
                                                        )}
                                                        {!isValValid && (
                                                            <div className="text-[10px] text-amber-700 font-extrabold flex items-center gap-1 mt-1 bg-amber-100/60 w-fit px-2 py-0.5 rounded-full">
                                                                <FileWarning size={12} className="text-amber-600" />
                                                                <span>{val.validation_error || "Out of compliance safe range"}</span>
                                                            </div>
                                                        )}
                                                    </div>
                                                    <div className={`text-base font-black px-3.5 py-1.5 rounded-xl text-center self-start sm:self-center ${!isValValid
                                                        ? "bg-red-50 text-red-600 border border-red-100"
                                                        : "bg-slate-50 text-slate-800 border border-slate-100"
                                                        }`}>
                                                        {displayVal}
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>

                                {/* Employee Corrective Actions */}
                                {selectedSub.corrective_actions?.length > 0 && (
                                    <div className="p-4 bg-rose-50/50 border border-rose-100 text-rose-900 rounded-2xl shadow-sm space-y-1">
                                        <Label className="text-[10px] text-rose-800 font-black uppercase tracking-widest">Employee Corrective Action Logged</Label>
                                        <p className="text-xs text-rose-900 mt-1 italic font-semibold">"{selectedSub.corrective_actions[0].action_taken}"</p>
                                    </div>
                                )}

                                {/* Employee Signature Verification */}
                                {(() => {
                                    const empSig = selectedSub.signatures?.find((s: any) => s.signer_role === 'employee');
                                    if (!empSig?.signature_url) return null;
                                    return (
                                        <div className="space-y-2 p-4 border border-slate-100 bg-slate-50/40 rounded-2xl shadow-sm">
                                            <Label className="text-[10px] text-slate-400 font-black uppercase tracking-widest flex items-center gap-1.5">
                                                <User className="h-3.5 w-3.5 text-[hsl(var(--brand))]" />
                                                Employee Signature Verification
                                            </Label>
                                            <div className="border border-slate-200 bg-white rounded-xl p-2 flex justify-center max-w-xs shadow-inner">
                                                <img
                                                    src={empSig.signature_url}
                                                    alt="Employee Signature"
                                                    className="max-h-20 object-contain"
                                                />
                                            </div>
                                        </div>
                                    );
                                })()}

                                {/* Manager notes and actions */}
                                <div className="space-y-4 pt-4 border-t border-slate-100">
                                    <div className="space-y-2">
                                        <Label className="text-slate-700 font-medium">Sign-off Notes / Instructions</Label>
                                        <textarea
                                            value={notes}
                                            onChange={(e) => setNotes(e.target.value)}
                                            placeholder="Comment on resolution or action needed..."
                                            className="w-full h-16 bg-white border border-slate-200 rounded-lg px-3 py-2 text-xs text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-[hsl(var(--brand))]/50 focus:border-[hsl(var(--brand))]/50"
                                        />
                                    </div>

                                    {/* Manager Signature Draw Area */}
                                    {selectedSub.template?.manager_signature_required && (
                                        <div className="space-y-2">
                                            <Label className="text-xs text-slate-700 font-bold flex items-center gap-1.5">
                                                <Pen className="h-4 w-4 text-[hsl(var(--brand))]" />
                                                Manager Signature Sign-Off *
                                            </Label>
                                            <div className="border border-dashed border-slate-350 bg-slate-50/50 rounded-2xl p-4 flex flex-col items-center shadow-inner relative">
                                                <canvas
                                                    ref={canvasRef}
                                                    width={400}
                                                    height={120}
                                                    onMouseDown={startDrawing}
                                                    onMouseMove={draw}
                                                    onMouseUp={stopDrawing}
                                                    onMouseLeave={stopDrawing}
                                                    onTouchStart={startDrawing}
                                                    onTouchMove={draw}
                                                    onTouchEnd={stopDrawing}
                                                    className="bg-white max-w-full cursor-crosshair border border-slate-200 rounded-xl shadow-sm transition-all"
                                                />
                                                <div className="flex items-center justify-between w-full max-w-100 mt-2.5 text-[10px] text-slate-400 font-bold uppercase tracking-wider">
                                                    <span>Draw your signature above</span>
                                                    <Button
                                                        type="button"
                                                        size="sm"
                                                        variant="outline"
                                                        onClick={clearSignature}
                                                        className="h-6 text-[10px] border-slate-200 hover:bg-slate-100 text-slate-700 bg-white font-black shadow-sm rounded-lg px-3.5"
                                                    >
                                                        Clear Pad
                                                    </Button>
                                                </div>
                                            </div>
                                        </div>
                                    )}

                                    <div className="flex justify-end space-x-3 pt-2">
                                        <Button
                                            type="button"
                                            disabled={isSubmitting}
                                            onClick={() => handleReview("rejected")}
                                            className="bg-red-50 hover:bg-red-100/80 text-red-600 border border-red-200 shadow-sm font-black text-xs rounded-xl px-5 h-10 flex items-center space-x-1.5"
                                        >
                                            <X className="h-4 w-4" />
                                            <span>Reject Submission</span>
                                        </Button>
                                        <Button
                                            type="button"
                                            disabled={isSubmitting}
                                            onClick={() => handleReview("approved")}
                                            className="bg-[hsl(var(--brand))] hover:bg-[hsl(var(--brand))]/90 text-white font-black text-xs shadow-sm rounded-xl px-6 h-10 flex items-center space-x-1.5"
                                        >
                                            <Check className="h-4 w-4" />
                                            <span>Approve & Close</span>
                                        </Button>
                                    </div>
                                </div>
                            </CardContent>
                        </Card>
                    ) : (
                        <div className="py-32 border border-dashed border-slate-200 bg-slate-50/50 rounded-2xl text-center text-slate-400 text-xs shadow-inner">
                            <ClipboardList className="h-12 w-12 mx-auto text-slate-300 mb-3 p-1.5 bg-slate-100/50 border border-slate-200 rounded-full" />
                            <span className="font-bold">Select a pending submission from the left queue to review details.</span>
                        </div>
                    )}
                </div>

            </div>
        </DashboardLayout>
    );
}
