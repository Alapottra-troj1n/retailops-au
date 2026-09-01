"use client";

import React from "react";
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogDescription,
    DialogFooter,
} from "./dialog";
import { AlertTriangle, Trash2, CheckCircle } from "lucide-react";
import { cn } from "@/lib/utils";

interface ConfirmationModalProps {
    isOpen: boolean;
    onClose: () => void;
    onConfirm: () => void;
    title?: string;
    description?: React.ReactNode;
    confirmLabel?: string;
    cancelLabel?: string;
    /**
     * `success` exists for confirmations that commit something rather than
     * destroy it — approving a timesheet locks it for payroll, which deserves a
     * confirm step but would be miscoloured as a red delete warning.
     */
    variant?: "danger" | "warning" | "info" | "success";
    isLoading?: boolean;
}

export function ConfirmationModal({
    isOpen,
    onClose,
    onConfirm,
    title = "Are you sure?",
    description = "This action cannot be undone.",
    confirmLabel = "Confirm",
    cancelLabel = "Cancel",
    variant = "danger",
    isLoading = false,
}: ConfirmationModalProps) {
    return (
        <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="sm:max-w-100">
                <DialogHeader className="flex flex-col items-center text-center space-y-4 border-b-0 pb-0 pt-6 px-6">
                    <div className={cn(
                        "flex h-12 w-12 items-center justify-center rounded-full",
                        variant === "danger" ? "bg-red-50 text-red-600" :
                            variant === "warning" ? "bg-amber-50 text-amber-700" :
                                variant === "success" ? "bg-[hsl(var(--success-light))] text-[hsl(var(--success-fg))]" :
                                    "bg-blue-50 text-blue-600"
                    )} aria-hidden="true">
                        {variant === "danger" ? <Trash2 size={24} /> :
                            variant === "success" ? <CheckCircle size={24} /> :
                                <AlertTriangle size={24} />}
                    </div>
                    <div className="space-y-1">
                        <DialogTitle className="text-xl font-bold">{title}</DialogTitle>
                        <DialogDescription className="text-sm text-[hsl(var(--muted-foreground))]">
                            {description}
                        </DialogDescription>
                    </div>
                </DialogHeader>
                <DialogFooter className="flex flex-row gap-3 border-t-0 pt-6 pb-6 px-6">
                    <button
                        type="button"
                        onClick={onClose}
                        disabled={isLoading}
                        className="flex-1 h-11 rounded-xl border border-[hsl(var(--border))] bg-transparent font-semibold text-sm hover:bg-[hsl(var(--muted))] transition-colors disabled:opacity-50"
                    >
                        {cancelLabel}
                    </button>
                    <button
                        type="button"
                        onClick={onConfirm}
                        disabled={isLoading}
                        // No drop shadow: it added weight without meaning, and a
                        // coloured glow under a confirm button reads as urgency
                        // the copy is already carrying. amber-600 also moved to
                        // amber-700 — white on amber-600 measures 3.2:1, under
                        // the 4.5:1 a label needs.
                        className={cn(
                            "flex-1 h-11 rounded-xl font-semibold text-sm text-white transition-all active:scale-95 disabled:opacity-50",
                            variant === "danger" ? "bg-red-600 hover:bg-red-700" :
                                variant === "warning" ? "bg-amber-700 hover:bg-amber-800" :
                                    variant === "success" ? "bg-[hsl(var(--success-solid))] hover:bg-[hsl(var(--success-solid))]/90" :
                                        "bg-blue-600 hover:bg-blue-700"
                        )}
                    >
                        {isLoading ? "Processing..." : confirmLabel}
                    </button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
