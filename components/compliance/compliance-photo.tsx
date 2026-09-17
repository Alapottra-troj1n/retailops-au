"use client";

import React, { useState } from "react";
import { Camera, ExternalLink } from "lucide-react";
import {
    Dialog, DialogContent, DialogBody, DialogHeader, DialogTitle, DialogDescription,
    DialogFooter, sheetHeaderClass,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * A photo logged against a compliance field.
 *
 * The form runner stores the uploaded image's URL as the field's value, and
 * the report surfaces rendered that value the way they render every other
 * reading: as text. A reviewer saw a storage URL, not the fridge, the
 * delivery or the spill it was proof of. Photo fields now render as a
 * thumbnail that opens the full image.
 */

const IMAGE_URL = /\.(jpe?g|png|webp|gif|heic)(\?.*)?$/i;

/** True when a logged value is a picture rather than a reading. */
export function isPhotoValue(fieldType: string | null | undefined, value: string | null | undefined): boolean {
    if (!value) return false;
    if (fieldType === "photo") return /^https?:\/\//i.test(value);
    return /^https?:\/\/.+\/storage\/v1\/object\//i.test(value) && IMAGE_URL.test(value);
}

export function CompliancePhotoViewer({
    src,
    label,
    open,
    onClose,
}: {
    src: string;
    label: string;
    open: boolean;
    onClose: () => void;
}) {
    return (
        <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
            <DialogContent variant="sheet" className="sm:max-w-3xl">
                <DialogHeader className={sheetHeaderClass}>
                    <DialogTitle className="flex items-center gap-2">
                        <Camera size={18} aria-hidden="true" className="text-[hsl(var(--brand))]" />
                        {label}
                    </DialogTitle>
                    <DialogDescription>
                        <span className="text-xs">Photo logged with this compliance entry</span>
                    </DialogDescription>
                </DialogHeader>

                <DialogBody className="py-3">
                    {/* Plain <img>: a storage URL on another origin that next/image cannot optimise. */}
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                        src={src}
                        alt={label}
                        className="mx-auto max-h-[70vh] w-auto max-w-full rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--muted))]/30 object-contain"
                    />
                </DialogBody>

                <DialogFooter className="border-t border-[hsl(var(--border))] pt-3">
                    <Button variant="outline" className="h-11" onClick={onClose}>Close</Button>
                    <Button
                        className="h-11 gap-1.5"
                        onClick={() => window.open(src, "_blank", "noopener,noreferrer")}
                    >
                        <ExternalLink size={15} aria-hidden="true" /> Open in new tab
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

/**
 * The thumbnail every report surface renders for a photo value. Tapping it
 * opens the viewer; the click is stopped so a row that is itself clickable
 * does not also open its detail.
 */
export function CompliancePhotoThumb({
    src,
    label,
    size = "md",
    className,
    onView,
}: {
    src: string;
    label: string;
    /** `sm` for a table cell, `md` for the detail dialog. */
    size?: "sm" | "md";
    className?: string;
    /** Fires when the viewer opens — the approvals queue counts it as reviewed. */
    onView?: () => void;
}) {
    const [open, setOpen] = useState(false);

    return (
        <>
            <button
                type="button"
                onClick={(e) => { e.stopPropagation(); setOpen(true); onView?.(); }}
                aria-label={`View photo: ${label}`}
                className={cn(
                    "group relative shrink-0 overflow-hidden rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--muted))]/40 transition-all",
                    "hover:border-[hsl(var(--brand))]/50 hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]/30",
                    size === "sm" ? "h-9 w-9" : "h-20 w-20",
                    className
                )}
            >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={src} alt={label} className="h-full w-full object-cover" loading="lazy" />
                <span
                    aria-hidden="true"
                    className="absolute inset-x-0 bottom-0 flex items-center justify-center gap-1 bg-black/45 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
                >
                    <Camera size={10} /> View
                </span>
            </button>
            {open && <CompliancePhotoViewer src={src} label={label} open onClose={() => setOpen(false)} />}
        </>
    );
}
