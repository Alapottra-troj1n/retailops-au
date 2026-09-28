"use client";

import React from "react";
import { AlertTriangle } from "lucide-react";

import { Dialog, DialogContent, DialogBody, DialogHeader, DialogTitle, DialogDescription, DialogFooter, Button, sheetHeaderClass } from "@/components/ui";

export interface RosterConfirmRequest {
    title: string;
    message: React.ReactNode;
    confirmLabel?: string;
    onConfirm: () => void;
}

/**
 * A plain "are you sure?" for roster warnings that are not refusals — e.g. a
 * shift outside the hours someone said they are available (ROSTER_AUDIT.md 9.22).
 * Pass `request = null` to close.
 */
export function RosterConfirmDialog({ request, onClose }: { request: RosterConfirmRequest | null; onClose: () => void }) {
    return (
        <Dialog open={!!request} onOpenChange={(o) => !o && onClose()}>
            <DialogContent variant="sheet" className="sm:max-w-md">
                <DialogHeader className={sheetHeaderClass}>
                    <DialogTitle className="flex items-center gap-2 text-lg font-bold text-amber-700">
                        <AlertTriangle size={18} />
                        {request?.title}
                    </DialogTitle>
                    <DialogDescription className="text-sm text-slate-600">{request?.message}</DialogDescription>
                </DialogHeader>
                <DialogBody className="hidden" />
                <DialogFooter>
                    <Button type="button" variant="outline" onClick={onClose} className="h-11 sm:h-10 w-full sm:w-auto rounded-xl">
                        Cancel
                    </Button>
                    <Button
                        type="button"
                        onClick={() => { const run = request?.onConfirm; onClose(); run?.(); }}
                        className="h-11 sm:h-10 w-full sm:w-auto rounded-xl bg-amber-600 hover:bg-amber-700 text-white"
                    >
                        {request?.confirmLabel ?? "Continue"}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
