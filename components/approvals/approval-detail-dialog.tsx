"use client";

import React from "react";
import {
    User, StickyNote, CheckCircle, XCircle, ArrowLeftRight, ArrowRight,
    CalendarDays, Clock, Info, Paperclip
} from "lucide-react";
import { LeaveDocumentButton } from "@/components/leave/leave-document-dialog";
import {
    Dialog, DialogContent, DialogBody, DialogHeader, DialogTitle, DialogDescription,
    DialogFooter, sheetHeaderClass,
} from "@/components/ui/dialog";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
    TYPE_META, personName, formatShiftSpan, type ApprovalItem, type SwapRow, type LeaveRow
} from "./approval-item";

/**
 * One request, with full operational details and decisions attached.
 *
 * Provides a rich, side-by-side or route comparison for Shift Swaps & Transfers
 * so managers can see exactly who is swapping which shifts, dates, times, and
 * roster impacts before approving or rejecting.
 */
export function ApprovalDetailDialog({
    item,
    onClose,
    onApprove,
    onReject,
    canDecide = () => true,
}: {
    item: ApprovalItem | null;
    onClose: () => void;
    onApprove: (item: ApprovalItem) => void;
    onReject: (item: ApprovalItem) => void;
    /** Whether the viewer may approve or reject this item. Defaults to yes. */
    canDecide?: (item: ApprovalItem) => boolean;
}) {
    if (!item) return null;

    const { label, icon: Icon } = TYPE_META[item.type];
    const isSwapItem = item.type === "swap";
    const swapData = isSwapItem ? (item.raw as SwapRow) : null;
    const isTwoWaySwap = isSwapItem && !!swapData?.target_shift_id;
    const requester = swapData?.Requester;
    const target = swapData?.TargetEmployee;
    const shift1 = swapData?.Shift;
    const shift2 = swapData?.TargetShift;

    const s1 = isSwapItem ? formatShiftSpan(shift1?.start_time, shift1?.end_time) : null;
    const s2 = isSwapItem && shift2 ? formatShiftSpan(shift2?.start_time, shift2?.end_time) : null;

    return (
        <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
            <DialogContent variant="sheet" className="sm:max-w-150">
                <DialogHeader className={sheetHeaderClass}>
                    <DialogTitle className="flex items-center gap-2">
                        <Icon size={18} aria-hidden="true" className="text-[hsl(var(--brand))]" />
                        {item.title}
                    </DialogTitle>
                    <DialogDescription>
                        <span className="flex items-center gap-1.5 text-xs">
                            <User size={14} aria-hidden="true" />
                            {item.employeeName} · {isTwoWaySwap ? "2-Way Shift Swap" : isSwapItem ? "1-Way Shift Transfer" : label}
                        </span>
                    </DialogDescription>
                </DialogHeader>

                <DialogBody className="space-y-4 py-3">
                    <div className="flex items-center justify-between">
                        <StatusBadge status={item.status} />
                        {isSwapItem && (
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))] border border-[hsl(var(--brand))]/20">
                                {isTwoWaySwap ? <ArrowLeftRight size={12} /> : <ArrowRight size={12} />}
                                {isTwoWaySwap ? "Exchange Shifts" : "Shift Transfer"}
                            </span>
                        )}
                    </div>

                    {/* Dedicated Visual Comparison for Shift Swaps & Transfers */}
                    {isSwapItem && s1 && (
                        <div className="space-y-3">
                            {isTwoWaySwap && s2 ? (
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                    {/* Primary Shift (Offered by Requester) */}
                                    <div className="p-3.5 rounded-xl border border-[hsl(var(--brand))]/30 bg-[hsl(var(--brand-light))]/15 space-y-2">
                                        <div className="flex items-center justify-between">
                                            <span className="text-[10px] font-black uppercase tracking-wider text-[hsl(var(--brand))]">Offered By</span>
                                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-[hsl(var(--brand))]/20 text-[hsl(var(--brand-foreground))]">Giving</span>
                                        </div>
                                        <div>
                                            <p className="font-bold text-sm text-[hsl(var(--foreground))]">{personName(requester, "Requester")}</p>
                                            <p className="text-[11px] text-[hsl(var(--muted-foreground))]">ID: {requester?.employee_id || swapData?.requester_id || "N/A"}</p>
                                        </div>
                                        <div className="pt-2 border-t border-[hsl(var(--brand))]/20 space-y-1">
                                            <div className="flex items-center gap-1.5 text-xs text-[hsl(var(--foreground))] font-semibold">
                                                <CalendarDays size={13} className="text-[hsl(var(--brand))]" />
                                                {s1.fullDate}
                                            </div>
                                            <div className="flex items-center gap-1.5 text-xs text-[hsl(var(--muted-foreground))]">
                                                <Clock size={13} className="text-[hsl(var(--brand))]" />
                                                {s1.time} ({s1.hours})
                                            </div>
                                            {shift1?.shift_type && (
                                                <span className="inline-block text-[10px] uppercase font-bold text-[hsl(var(--muted-foreground))]">
                                                    {shift1.shift_type}
                                                </span>
                                            )}
                                        </div>
                                    </div>

                                    {/* Colleague Shift (Taking in Return) */}
                                    <div className="p-3.5 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--muted))]/30 space-y-2">
                                        <div className="flex items-center justify-between">
                                            <span className="text-[10px] font-black uppercase tracking-wider text-[hsl(var(--foreground))]">In Exchange For</span>
                                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-[hsl(var(--muted))] text-[hsl(var(--foreground))]">Receiving</span>
                                        </div>
                                        <div>
                                            <p className="font-bold text-sm text-[hsl(var(--foreground))]">{personName(target, "Colleague")}</p>
                                            <p className="text-[11px] text-[hsl(var(--muted-foreground))]">ID: {target?.employee_id || swapData?.target_employee_id || "N/A"}</p>
                                        </div>
                                        <div className="pt-2 border-t border-[hsl(var(--border))] space-y-1">
                                            <div className="flex items-center gap-1.5 text-xs text-[hsl(var(--foreground))] font-semibold">
                                                <CalendarDays size={13} className="text-[hsl(var(--foreground))]" />
                                                {s2.fullDate}
                                            </div>
                                            <div className="flex items-center gap-1.5 text-xs text-[hsl(var(--muted-foreground))]">
                                                <Clock size={13} className="text-[hsl(var(--muted-foreground))]" />
                                                {s2.time} ({s2.hours})
                                            </div>
                                            {shift2?.shift_type && (
                                                <span className="inline-block text-[10px] uppercase font-bold text-[hsl(var(--muted-foreground))]">
                                                    {shift2.shift_type}
                                                </span>
                                            )}
                                        </div>
                                    </div>
                                </div>
                            ) : (
                                /* Transfer View */
                                <div className="p-4 rounded-xl border border-[hsl(var(--brand))]/30 bg-[hsl(var(--brand-light))]/15 space-y-3">
                                    <div className="flex items-center justify-between text-xs">
                                        <span className="text-[10px] font-black uppercase tracking-wider text-[hsl(var(--brand))]">One-Way Transfer</span>
                                        <span className="font-bold text-[hsl(var(--foreground))]">{s1.hours} Shift</span>
                                    </div>
                                    <div className="flex flex-wrap items-center gap-2 text-sm font-bold text-[hsl(var(--foreground))]">
                                        <span>{personName(requester, "Requester")}</span>
                                        <ArrowRight size={15} className="text-[hsl(var(--brand))]" />
                                        <span>{target ? personName(target) : "Shift Pool (Open to all)"}</span>
                                    </div>
                                    <div className="pt-2 border-t border-[hsl(var(--brand))]/20 grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                                        <div className="flex items-center gap-1.5 font-semibold text-[hsl(var(--foreground))]">
                                            <CalendarDays size={14} className="text-[hsl(var(--brand))]" />
                                            {s1.fullDate}
                                        </div>
                                        <div className="flex items-center gap-1.5 text-[hsl(var(--muted-foreground))]">
                                            <Clock size={14} className="text-[hsl(var(--brand))]" />
                                            {s1.time} ({s1.hours}) {shift1?.shift_type ? `· ${shift1.shift_type}` : ""}
                                        </div>
                                    </div>
                                </div>
                            )}

                            {/* Roster Impact explainer */}
                            <div className="p-2.5 rounded-lg bg-[hsl(var(--muted))]/50 border border-[hsl(var(--border))]/60 flex items-start gap-2 text-xs text-[hsl(var(--muted-foreground))]">
                                <Info size={14} className="text-[hsl(var(--brand))] shrink-0 mt-0.5" />
                                <p>
                                    {isTwoWaySwap
                                        ? `Approving will swap shifts on the published roster: ${personName(requester)} takes ${personName(target)}'s shift, and ${personName(target)} takes ${personName(requester)}'s shift.`
                                        : `Approving will reassign this shift to ${target ? personName(target) : "the claiming employee"} on the published roster.`}
                                </p>
                            </div>
                        </div>
                    )}

                    {/* Standard details for Leave and Attendance */}
                    {!isSwapItem && (
                        <div className="rounded-xl border border-[hsl(var(--border))] p-3">
                            <p className="text-[10px] font-black uppercase tracking-widest text-[hsl(var(--muted-foreground))]">
                                Details
                            </p>
                            <p className="mt-1 text-sm text-[hsl(var(--foreground))]">{item.detail}</p>
                        </div>
                    )}

                    {item.reason && (
                        <div className="rounded-xl border border-[hsl(var(--border))] p-3">
                            <p className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest text-[hsl(var(--muted-foreground))]">
                                <StickyNote size={12} aria-hidden="true" /> Note / Reason
                            </p>
                            <p className="mt-1 text-sm italic text-[hsl(var(--foreground))]">
                                &ldquo;{item.reason}&rdquo;
                            </p>
                        </div>
                    )}

                    {/* The certificate, or the fact that one is missing. This is
                        the screen a leave request is decided on, and it never
                        showed the document the employee was required to upload. */}
                    {item.type === "leave" && (() => {
                        const lr = item.raw as LeaveRow;
                        const hasDocument = !!lr.document_url;
                        const requiresDocument = !!lr.LeaveType?.requires_doc;
                        if (!hasDocument && !requiresDocument) return null;
                        return (
                            <div className="rounded-xl border border-[hsl(var(--border))] p-3">
                                <p className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest text-[hsl(var(--muted-foreground))]">
                                    <Paperclip size={12} aria-hidden="true" /> Supporting document
                                </p>
                                <div className="mt-2">
                                    <LeaveDocumentButton
                                        requestId={item.id}
                                        hasDocument={hasDocument}
                                        requiresDocument={requiresDocument}
                                        title={`${item.employeeName} · ${item.title}`}
                                    />
                                </div>
                            </div>
                        );
                    })()}
                </DialogBody>

                {/* Decided requests keep the dialog for reading, without action buttons */}
                {item.isPending && canDecide(item) && (
                    <DialogFooter className="border-t border-[hsl(var(--border))] pt-3">
                        <Button
                            variant="outline"
                            onClick={() => { onReject(item); onClose(); }}
                            className="h-11 gap-1.5 border-[hsl(var(--danger))]/40 text-[hsl(var(--danger-fg))]"
                        >
                            <XCircle size={15} aria-hidden="true" /> Reject
                        </Button>
                        <Button
                            variant="success"
                            onClick={() => { onApprove(item); onClose(); }}
                            className="h-11 gap-1.5"
                        >
                            <CheckCircle size={15} aria-hidden="true" /> Approve
                        </Button>
                    </DialogFooter>
                )}
            </DialogContent>
        </Dialog>
    );
}
