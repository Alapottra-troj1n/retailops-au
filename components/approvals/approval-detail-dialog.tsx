"use client";

import React from "react";
import { User, StickyNote, CheckCircle, XCircle } from "lucide-react";
import {
    Dialog, DialogContent, DialogBody, DialogHeader, DialogTitle, DialogDescription,
    DialogFooter, sheetHeaderClass,
} from "@/components/ui/dialog";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { TYPE_META, type ApprovalItem } from "./approval-item";

/**
 * One request, with the two decisions attached.
 *
 * Exists for the calendar view, which has nowhere to put a pair of buttons: a
 * day cell is a few characters wide. The list view keeps its inline Approve and
 * Reject — a card has the room and the extra click would be pure cost there —
 * so this is the calendar's route to the same two actions rather than a second
 * way to do what the list already does well.
 */
export function ApprovalDetailDialog({
    item,
    onClose,
    onApprove,
    onReject,
}: {
    item: ApprovalItem | null;
    onClose: () => void;
    onApprove: (item: ApprovalItem) => void;
    onReject: (item: ApprovalItem) => void;
}) {
    if (!item) return null;

    const { label, icon: Icon } = TYPE_META[item.type];

    return (
        <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
            <DialogContent variant="sheet" className="sm:max-w-140">
                <DialogHeader className={sheetHeaderClass}>
                    <DialogTitle className="flex items-center gap-2">
                        <Icon size={17} aria-hidden="true" className="text-[hsl(var(--brand))]" />
                        {item.title}
                    </DialogTitle>
                    <DialogDescription>
                        <span className="flex items-center gap-1.5">
                            <User size={14} aria-hidden="true" />
                            {item.employeeName} · {label}
                        </span>
                    </DialogDescription>
                </DialogHeader>

                <DialogBody className="space-y-4 py-3">
                    <StatusBadge status={item.status} />

                    <div className="rounded-xl border border-[hsl(var(--border))] p-3">
                        <p className="text-[10px] font-black uppercase tracking-widest text-[hsl(var(--muted-foreground))]">
                            Details
                        </p>
                        {/* Foreground, not muted: this line carries the dates and
                            times the decision is actually made on. */}
                        <p className="mt-1 text-sm text-[hsl(var(--foreground))]">{item.detail}</p>
                    </div>

                    {item.reason && (
                        <div className="rounded-xl border border-[hsl(var(--border))] p-3">
                            <p className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest text-[hsl(var(--muted-foreground))]">
                                <StickyNote size={12} aria-hidden="true" /> Reason given
                            </p>
                            <p className="mt-1 text-sm italic text-[hsl(var(--foreground))]">
                                &ldquo;{item.reason}&rdquo;
                            </p>
                        </div>
                    )}
                </DialogBody>

                {/* Decided requests keep the dialog for reading, without the two
                    buttons that would 400 on the way back. */}
                {item.isPending && (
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
