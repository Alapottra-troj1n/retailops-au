"use client";

import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ExternalLink, FileText, Loader2, Paperclip } from "lucide-react";
import {
    Dialog, DialogContent, DialogBody, DialogHeader, DialogTitle, DialogDescription,
    DialogFooter, sheetHeaderClass,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { apiGet } from "@/lib/api-client";
import { cn } from "@/lib/utils";

/**
 * The supporting document on a leave request — a medical certificate, a
 * statutory declaration — shown inline for whoever is entitled to review it.
 *
 * The link is minted per open by GET /api/leave/[id]/document, which is where
 * the authorisation check lives. It is short-lived, so it is never cached
 * across opens: a reviewer coming back an hour later gets a fresh one.
 */
interface DocumentLink {
    url: string;
    file_name: string;
    kind: "image" | "pdf" | "other";
    expires_in: number;
}

export function LeaveDocumentDialog({
    requestId,
    title,
    open,
    onClose,
}: {
    requestId: string;
    /** Who and what, for the header: "Mia Nguyen · Sick Leave". */
    title?: string;
    open: boolean;
    onClose: () => void;
}) {
    const { data, isLoading, error, refetch } = useQuery({
        queryKey: ["leave-document", requestId],
        queryFn: () => apiGet<DocumentLink>(`/leave/${requestId}/document`),
        enabled: open && !!requestId,
        staleTime: 0,
        gcTime: 0,
        retry: false,
    });

    const openInNewTab = () => {
        if (data?.url) window.open(data.url, "_blank", "noopener,noreferrer");
    };

    return (
        <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
            <DialogContent variant="sheet" className="sm:max-w-3xl">
                <DialogHeader className={sheetHeaderClass}>
                    <DialogTitle className="flex items-center gap-2">
                        <FileText size={18} aria-hidden="true" className="text-[hsl(var(--brand))]" />
                        Supporting document
                    </DialogTitle>
                    <DialogDescription>
                        {title ? <span className="text-xs">{title}</span> : <span className="text-xs">Attached to this leave request</span>}
                    </DialogDescription>
                </DialogHeader>

                <DialogBody className="py-3">
                    {isLoading && (
                        <div className="flex h-48 items-center justify-center text-[hsl(var(--muted-foreground))]">
                            <Loader2 size={22} className="animate-spin" aria-label="Loading document" />
                        </div>
                    )}

                    {!isLoading && error && (
                        <div className="flex flex-col items-center gap-3 rounded-xl border border-[hsl(var(--danger))]/30 bg-[hsl(var(--danger))]/5 p-6 text-center">
                            <AlertTriangle size={22} className="text-[hsl(var(--danger))]" aria-hidden="true" />
                            <p className="text-sm text-[hsl(var(--foreground))]">
                                {(error as Error).message || "The document could not be opened."}
                            </p>
                            <Button variant="outline" size="sm" onClick={() => refetch()}>Try again</Button>
                        </div>
                    )}

                    {!isLoading && data && (
                        <div className="space-y-3">
                            {data.kind === "image" && (
                                // A plain image element: the source is a short-lived signed
                                // URL on another origin, which next/image cannot optimise.
                                // eslint-disable-next-line @next/next/no-img-element
                                <img src={data.url}
                                    alt={data.file_name}
                                    className="mx-auto max-h-[65vh] w-auto max-w-full rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--muted))]/30 object-contain"
                                />
                            )}

                            {data.kind === "pdf" && (
                                <iframe
                                    src={data.url}
                                    title={data.file_name}
                                    className="h-[65vh] w-full rounded-xl border border-[hsl(var(--border))] bg-white"
                                />
                            )}

                            {data.kind === "other" && (
                                <div className="flex flex-col items-center gap-2 rounded-xl border border-[hsl(var(--border))] p-6 text-center">
                                    <FileText size={28} className="text-[hsl(var(--muted-foreground))]" aria-hidden="true" />
                                    <p className="text-sm">This file type cannot be previewed here.</p>
                                </div>
                            )}

                            <p className="flex items-center justify-between gap-2 text-[11px] text-[hsl(var(--muted-foreground))]">
                                <span className="truncate">{data.file_name}</span>
                                <span className="shrink-0">Link valid for {Math.round(data.expires_in / 60)} min</span>
                            </p>
                        </div>
                    )}
                </DialogBody>

                <DialogFooter className="border-t border-[hsl(var(--border))] pt-3">
                    <Button variant="outline" className="h-11" onClick={onClose}>Close</Button>
                    <Button className="h-11 gap-1.5" onClick={openInNewTab} disabled={!data?.url}>
                        <ExternalLink size={15} aria-hidden="true" /> Open in new tab
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

/**
 * The one control every list and review surface renders for a request.
 *
 * With a document: a "View document" button that opens the viewer. Without
 * one, but on a leave type that REQUIRES one: a warning, so the reviewer sees
 * the gap before pressing Approve — the form enforces the upload, but a row
 * created before that rule, or through the API, can still lack it.
 */
export function LeaveDocumentButton({
    requestId,
    hasDocument,
    requiresDocument = false,
    title,
    className,
}: {
    requestId: string;
    hasDocument: boolean;
    requiresDocument?: boolean;
    title?: string;
    className?: string;
}) {
    const [open, setOpen] = useState(false);

    if (!hasDocument) {
        if (!requiresDocument) return null;
        return (
            <span className={cn("inline-flex items-center gap-1 text-[11px] font-semibold text-[hsl(var(--warning))]", className)}>
                <AlertTriangle size={12} aria-hidden="true" /> Certificate required, none attached
            </span>
        );
    }

    return (
        <>
            <Button
                type="button"
                variant="outline"
                size="sm"
                className={cn("h-8 gap-1.5 px-2.5 text-xs", className)}
                onClick={(e) => { e.stopPropagation(); setOpen(true); }}
            >
                <Paperclip size={13} aria-hidden="true" /> View document
            </Button>
            {open && (
                <LeaveDocumentDialog requestId={requestId} title={title} open onClose={() => setOpen(false)} />
            )}
        </>
    );
}
