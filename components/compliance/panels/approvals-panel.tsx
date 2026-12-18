"use client";

import React, { useState, useRef } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { SignaturePad, SignaturePadHandle } from "@/components/ui/signature-pad";
import { apiGet, apiPost, apiUpload } from "@/lib/api-client";
import { FileWarning, Check, X, ShieldAlert, Calendar, User, Pen, ClipboardList, ChevronRight } from "lucide-react";
import { toast } from "sonner";
import {
    Dialog, DialogContent, DialogBody, DialogHeader, DialogTitle, DialogDescription,
    sheetHeaderClass,
} from "@/components/ui/dialog";
import { useIsMobile } from "@/hooks/use-mobile";
import { formatComplianceValue, formatGridRow } from "@/lib/compliance-units";
import { whenLabel } from "@/lib/relative-when";
import { CompliancePhotoThumb, compliancePhotoGallery, isPhotoValue } from "@/components/compliance/compliance-photo";

/**
 * "Approvals" tab of the compliance hub — the sign-off queue.
 *
 * Previously app/{owner,manager}/compliance-approvals/page.tsx. The manager
 * copy carried three typo'd Tailwind classes that silently no-opped
 * (`slate-355`, `slate-455`); this merge takes the owner copy, so both roles
 * now get the intended styling.
 *
 * The hand-rolled signature canvas that used to live inline here has been
 * replaced by the shared <SignaturePad>, which also scales by devicePixelRatio
 * — the old one did not, so strokes were blurry and offset on tablets.
 */
export function ApprovalsPanel() {
    const queryClient = useQueryClient();
    const isMobile = useIsMobile();
    const [selectedSub, setSelectedSub] = useState<any>(null);
    const [notes, setNotes] = useState("");
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [hasSigned, setHasSigned] = useState(false);
    /**
     * Photos the approver has opened on the selected submission, by value id.
     * A photo is the evidence a log rests on — a thumbnail glanced at in a
     * list is not a review of it — so Approve waits until each has been
     * opened at full size. Reject does not: a log can be sent back unseen.
     */
    const [viewedPhotoIds, setViewedPhotoIds] = useState<Set<string>>(new Set());
    const padRef = useRef<SignaturePadHandle>(null);

    const { data: queue, isLoading } = useQuery({
        queryKey: ["compliance-approvals-queue"],
        queryFn: () => apiGet<{ submissions: any[]; total: number; limit: number; offset: number; has_more: boolean }>("/compliance-reports?status=pending_approval")
    });
    const submissions = queue?.submissions ?? [];

    const approveMutation = useMutation({
        mutationFn: ({ id, payload }: { id: string; payload: any }) =>
            apiPost(`/compliance-submissions/${id}/approve`, payload),
        onSuccess: () => {
            toast.success("Review recorded successfully");
            setSelectedSub(null);
            setNotes("");
            setHasSigned(false);
            setViewedPhotoIds(new Set());
            padRef.current?.clear();
            queryClient.invalidateQueries({ queryKey: ["compliance-approvals-queue"] });
            // The reports tab lists these same submissions, so its cache is
            // stale the moment one is signed off.
            queryClient.invalidateQueries({ queryKey: ["compliance-reports"] });
        },
        onError: (err: any) => {
            toast.error(err.message || "Failed to submit approval review");
        },
        onSettled: () => {
            setIsSubmitting(false);
        }
    });

    const uploadSignature = async (): Promise<string | null> => {
        const blob = await padRef.current?.toBlob();
        if (!blob) return null;

        const file = new File([blob], "manager-signature.png", { type: "image/png" });
        const formData = new FormData();
        formData.append("file", file);

        try {
            const res = await apiUpload<any>("/upload/compliance-signature", formData);
            return res.url;
        } catch (err) {
            console.error("Manager signature upload failed:", err);
            return null;
        }
    };

    const photoValues: any[] = (selectedSub?.values ?? []).filter((v: any) => isPhotoValue(v.field?.field_type, v.value_text));
    const unviewedPhotos = photoValues.filter(v => !viewedPhotoIds.has(v.value_id));

    const handleReview = async (status: 'approved' | 'rejected') => {
        if (status === 'approved' && unviewedPhotos.length > 0) {
            toast.error(unviewedPhotos.length === 1
                ? "Open the photo before approving this log."
                : `Open all ${unviewedPhotos.length} photos before approving this log.`);
            return;
        }
        if (selectedSub.template?.manager_signature_required && !hasSigned) {
            toast.error("Your signature is required to sign off on this template.");
            return;
        }

        setIsSubmitting(true);
        const signatureUrl = await uploadSignature();

        approveMutation.mutate({
            id: selectedSub.submission_id,
            payload: { status, notes, manager_signature_url: signatureUrl }
        });
    };

    /*
     * The review is defined once and mounted in one of two places: beside the
     * queue on a desktop, or in a sheet over it on a phone.
     *
     * The two-column layout alone does not survive the narrow width. Stacked,
     * the review lands below a queue that is as long as the backlog, so tapping
     * a card scrolled nothing into view and the tap read as broken — the panel
     * it filled was several screens further down. A sheet puts the review where
     * the tap was, and closing it returns to the queue with the scroll intact.
     */
    const reviewDetails = selectedSub && (
        <div className="space-y-5">
            {/* Desktop only: on mobile the sheet's own header carries this. */}
            <div className="hidden border-b border-slate-100 pb-4 sm:flex-row sm:justify-between sm:items-center gap-3 lg:flex lg:flex-col lg:items-start xl:flex-row xl:items-center">
                <div>
                    <div className="text-slate-400 text-[10px] uppercase font-black tracking-widest mb-0.5">Compliance Log</div>
                    <h4 className="text-xl font-black text-slate-800 leading-tight">{selectedSub.template?.name}</h4>
                    <p className="text-xs text-slate-400 mt-1 font-semibold flex items-center gap-1">
                        <Calendar size={14} className="text-slate-400" />
                        Submitted by <strong className="text-slate-700">{selectedSub.submitted_by_name || "Unknown"}</strong> on {new Date(selectedSub.submitted_at).toLocaleString()}
                    </p>
                    {selectedSub.is_manual && (
                        <p className="mt-1 text-xs font-semibold text-violet-700">
                            Added manually by {selectedSub.entered_by_name || "Unknown"}
                            {selectedSub.manual_reason ? ` — ${selectedSub.manual_reason}` : ""}
                        </p>
                    )}
                </div>
                <span className="px-3 py-1 rounded-full bg-amber-50 text-amber-700 border border-amber-200 text-[10px] uppercase font-black tracking-wider flex items-center gap-1 self-start shrink-0">
                    <ShieldAlert size={14} className="text-amber-600" />
                    Pending Review
                </span>
            </div>

            {/* Form values detailed review */}
            <div className="space-y-3">
                <Label className="text-[10px] text-slate-400 uppercase tracking-widest font-black">Logged Readings</Label>
                <div className="border border-slate-200 rounded-2xl overflow-hidden shadow-sm divide-y divide-slate-100 bg-white">
                    {selectedSub.values?.map((val: any) => {
                        const isValValid = val.is_valid;

                        // The same reading as the reports list shows it once
                        // approved: the figure with its unit and a real minus, a
                        // grid row per column, and a photo as a thumbnail. Before
                        // this the approver saw a bare URL where the photo was,
                        // and only found the picture after signing it off.
                        let displayVal = formatComplianceValue(val.field?.field_type, val.value_text);
                        if (val.field?.field_type === "grid" && val.value_text) {
                            try {
                                displayVal = formatGridRow(JSON.parse(val.value_text), val.field?.grid_columns_json);
                            } catch { /* leave the raw text as-is */ }
                        }
                        const photo = isPhotoValue(val.field?.field_type, val.value_text);

                        return (
                            <div
                                key={val.value_id}
                                className={`px-4 py-3.5 sm:px-5 sm:py-4 flex flex-col sm:flex-row sm:justify-between sm:items-center gap-2 text-xs transition-all ${!isValValid
                                    ? "bg-amber-50/60 text-amber-800 ring-1 ring-inset ring-amber-200 rounded-xl my-1"
                                    : "bg-white text-slate-700 hover:bg-slate-50/50"
                                    }`}
                            >
                                <div className="space-y-1 min-w-0">
                                    <div className="font-bold text-sm text-slate-800">{val.field?.label}</div>
                                    {val.field?.instructions && (
                                        <div className="text-[10px] text-slate-400 font-semibold">{val.field?.instructions}</div>
                                    )}
                                    {!isValValid && (
                                        <div className="text-[10px] text-amber-700 font-extrabold flex items-center gap-1 mt-1 bg-amber-100/60 w-fit px-2 py-0.5 rounded-full">
                                            <FileWarning size={12} className="text-amber-600 shrink-0" />
                                            <span>{val.validation_error || "Out of compliance safe range"}</span>
                                        </div>
                                    )}
                                </div>
                                {photo ? (
                                    <div className="flex items-center gap-2 self-start sm:self-center shrink-0">
                                        {viewedPhotoIds.has(val.value_id) ? (
                                            <span className="inline-flex items-center gap-1 text-[10px] font-black uppercase tracking-wider text-emerald-600">
                                                <Check size={12} aria-hidden="true" /> Reviewed
                                            </span>
                                        ) : (
                                            <span className="text-[10px] font-bold text-amber-600">Tap to review</span>
                                        )}
                                        <CompliancePhotoThumb
                                            src={val.value_text}
                                            label={val.field?.label || "Photo"}
                                            onView={() => setViewedPhotoIds(prev => new Set(prev).add(val.value_id))}
                                            gallery={compliancePhotoGallery(selectedSub.values)}
                                            onViewPhoto={(src) => {
                                                // Walking to another photo with Next reviews that one too.
                                                const seen = selectedSub.values?.find((v: any) => v.value_text === src);
                                                if (seen) setViewedPhotoIds(prev => (prev.has(seen.value_id) ? prev : new Set(prev).add(seen.value_id)));
                                            }}
                                        />
                                    </div>
                                ) : (
                                    <div className={`text-base font-black px-3.5 py-1.5 rounded-xl text-center self-start sm:self-center shrink-0 ${!isValValid
                                        ? "bg-red-50 text-red-600 border border-red-100"
                                        : "bg-slate-50 text-slate-800 border border-slate-100"
                                        }`}>
                                        {displayVal}
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
            </div>

            {/* Employee Corrective Actions */}
            {selectedSub.corrective_actions?.length > 0 && (
                <div className="p-4 bg-rose-50/50 border border-rose-100 text-rose-900 rounded-2xl shadow-sm space-y-1">
                    <Label className="text-[10px] text-rose-800 font-black uppercase tracking-widest">Employee Corrective Action Logged</Label>
                    <p className="text-xs text-rose-900 mt-1 italic font-semibold">&quot;{selectedSub.corrective_actions[0].action_taken}&quot;</p>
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
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                                src={empSig.signature_url}
                                alt="Employee Signature"
                                className="max-h-20 object-contain"
                            />
                        </div>
                    </div>
                );
            })()}

            {/* Manager notes and signature */}
            <div className="space-y-4 pt-4 border-t border-slate-100">
                <div className="space-y-2">
                    <Label className="text-slate-700 font-medium">Sign-off Notes / Instructions</Label>
                    <textarea
                        value={notes}
                        onChange={(e) => setNotes(e.target.value)}
                        placeholder="Comment on resolution or action needed..."
                        className="w-full h-20 sm:h-16 bg-white border border-slate-200 rounded-lg px-3 py-2 text-base sm:text-xs text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-[hsl(var(--brand))]/50 focus:border-[hsl(var(--brand))]/50"
                    />
                </div>

                {selectedSub.template?.manager_signature_required && (
                    <div className="space-y-2">
                        <Label className="text-xs text-slate-700 font-bold flex items-center gap-1.5">
                            <Pen className="h-4 w-4 text-[hsl(var(--brand))]" />
                            Manager Signature Sign-Off *
                        </Label>
                        <SignaturePad
                            ref={padRef}
                            onChange={setHasSigned}
                            disabled={isSubmitting}
                            height={120}
                            label="Draw your signature above"
                        />
                    </div>
                )}
            </div>
        </div>
    );

    const reviewActions = selectedSub && (
        <div className="grid grid-cols-2 gap-2 sm:flex sm:items-center sm:justify-end sm:gap-3">
            {unviewedPhotos.length > 0 && (
                <p className="col-span-2 text-[10px] font-bold text-amber-700 sm:mr-auto" role="status">
                    {unviewedPhotos.length === 1
                        ? "Open the photo above to approve."
                        : `Open all ${unviewedPhotos.length} photos above to approve.`}
                </p>
            )}
            <Button
                type="button"
                disabled={isSubmitting}
                onClick={() => handleReview("rejected")}
                className="flex h-11 items-center justify-center gap-1.5 rounded-xl border border-red-200 bg-red-50 px-4 text-xs font-black text-red-600 shadow-sm hover:bg-red-100/80 sm:px-5 sm:h-10"
            >
                <X className="h-4 w-4" />
                <span>Reject</span>
                <span className="hidden sm:inline">Submission</span>
            </Button>
            <Button
                type="button"
                disabled={isSubmitting || unviewedPhotos.length > 0}
                aria-disabled={unviewedPhotos.length > 0}
                onClick={() => handleReview("approved")}
                className="flex h-11 items-center justify-center gap-1.5 rounded-xl bg-[hsl(var(--brand))] px-4 text-xs font-black text-white shadow-sm hover:bg-[hsl(var(--brand))]/90 sm:px-6 sm:h-10"
            >
                <Check className="h-4 w-4" />
                <span>Approve</span>
                <span className="hidden sm:inline">&amp; Close</span>
            </Button>
        </div>
    );

    return (
        <>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">

            {/* 1. Queue list */}
            <div className="lg:col-span-1 space-y-4">
                <h3 className="text-[11px] font-black uppercase tracking-widest text-[hsl(var(--muted-foreground))]">
                    Waiting for sign-off{submissions.length > 0 ? ` · ${submissions.length}` : ""}
                </h3>
                {isLoading ? (
                    <div className="space-y-3" aria-busy="true" aria-label="Loading the queue">
                        {[0, 1].map(i => <div key={i} className="h-16 animate-pulse rounded-xl bg-[hsl(var(--muted))]" />)}
                    </div>
                ) : submissions.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--card))] px-6 py-10 text-center">
                        <Check className="mx-auto mb-2 h-8 w-8 rounded-full border border-[hsl(var(--success))]/30 bg-[hsl(var(--success-light))] p-1.5 text-[hsl(var(--success-fg))]" aria-hidden="true" />
                        <p className="text-sm font-semibold text-[hsl(var(--foreground))]">Nothing waiting</p>
                        <p className="mx-auto mt-1 max-w-xs text-xs text-[hsl(var(--muted-foreground))]">
                            A log lands here when a reading is out of range, or when its template asks for a manager&apos;s signature.
                        </p>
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

                            return (
                                <button
                                    key={sub.submission_id}
                                    onClick={() => {
                                        setSelectedSub(sub);
                                        setNotes("");
                                        setHasSigned(false);
                                        setViewedPhotoIds(new Set());
                                        padRef.current?.clear();
                                    }}
                                    className={`w-full text-left p-3 sm:p-4 rounded-xl sm:rounded-2xl border transition-all shadow-xs flex items-center sm:items-start gap-3 sm:gap-3.5 ${isSelected
                                        ? "border-[hsl(var(--brand))] bg-[hsl(var(--brand-light))]/40 ring-2 ring-[hsl(var(--brand))]/10"
                                        : "border-slate-200 bg-white hover:border-slate-300 hover:shadow hover:-translate-y-px"
                                        }`}
                                >
                                    <div className={`h-9 w-9 rounded-full flex items-center justify-center text-xs font-black shrink-0 ${isSelected ? "bg-[hsl(var(--brand))] text-white" : "bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))]"
                                        }`}>
                                        {initials}
                                    </div>

                                    <div className="flex-1 min-w-0 space-y-0.5 sm:space-y-1">
                                        <div className="font-bold text-sm text-slate-800 truncate leading-snug" title={sub.template?.name}>
                                            {sub.template?.name}
                                        </div>
                                        <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-400">
                                            <span className="tabular-nums font-medium text-slate-700">
                                                {whenLabel(sub.submitted_at)}
                                            </span>
                                            <span>·</span>
                                            <span className="truncate max-w-28 text-slate-500">
                                                {sub.submitted_by_name || "Unknown"}
                                            </span>
                                            {sub.is_manual && (
                                                <>
                                                    <span>·</span>
                                                    <span className="font-bold text-violet-700">Manual</span>
                                                </>
                                            )}
                                        </div>
                                        {(() => {
                                            // Why it is here, before it is opened.
                                            const out = (sub.values ?? []).filter((v: any) => v.is_valid === false);
                                            if (out.length > 0) {
                                                const first = out[0];
                                                return (
                                                    <p className="truncate text-[11px] font-bold text-[hsl(var(--warning-fg))]">
                                                        {out.length} out of range · {first.field?.label}: {formatComplianceValue(first.field?.field_type, first.value_text)}
                                                    </p>
                                                );
                                            }
                                            if (sub.corrective_actions?.length > 0) {
                                                return <p className="truncate text-[11px] font-bold text-[hsl(var(--warning-fg))]">Corrective action logged</p>;
                                            }
                                            return <p className="truncate text-[11px] font-semibold text-[hsl(var(--muted-foreground))]">Signature required</p>;
                                        })()}
                                    </div>

                                    {/* Mobile only: the tap opens a sheet, so say so.
                                        On desktop the card just highlights in place. */}
                                    <ChevronRight className="h-4 w-4 shrink-0 self-center text-slate-400 lg:hidden" />
                                </button>
                            );
                        })}
                    </div>
                )}
            </div>

            {/* 2. Review panel — desktop only; on mobile it is the sheet below. */}
            <div className="hidden lg:col-span-2 lg:block">
                {selectedSub ? (
                    <Card className="border border-slate-200 bg-white text-slate-800 shadow-sm">
                        <CardContent className="space-y-5 pt-6">
                            {reviewDetails}
                            <div className="pt-2">{reviewActions}</div>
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

        {/* Mobile review sheet. Approve/Reject sit in the footer so they stay
            in view however long the list of readings is. */}
        <Dialog
            open={isMobile && !!selectedSub}
            onOpenChange={(o) => { if (!o && !isSubmitting) setSelectedSub(null); }}
        >
            <DialogContent variant="sheet" className="bg-white text-slate-800">
                <DialogHeader className={sheetHeaderClass}>
                    <DialogTitle className="text-base font-black text-slate-800">
                        {selectedSub?.template?.name}
                    </DialogTitle>
                    <DialogDescription className="text-xs">
                        Submitted by{" "}
                        {selectedSub?.submitted_by_name || "Unknown"}
                        {selectedSub?.submitted_at
                            ? ` on ${new Date(selectedSub.submitted_at).toLocaleDateString()}`
                            : ""}
                        {selectedSub?.is_manual && (
                            <span className="mt-1 block font-semibold text-violet-700">
                                Added manually by {selectedSub.entered_by_name || "Unknown"}
                                {selectedSub.manual_reason ? ` — ${selectedSub.manual_reason}` : ""}
                            </span>
                        )}
                    </DialogDescription>
                </DialogHeader>

                <DialogBody className="py-3">{reviewDetails}</DialogBody>

                <div className="shrink-0 border-t border-slate-100 pt-3">{reviewActions}</div>
            </DialogContent>
        </Dialog>
        </>
    );
}
