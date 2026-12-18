"use client";

import React, { useState } from "react";
import { Camera } from "lucide-react";
import { PhotoViewerAt, type ViewerPhoto } from "@/components/ui/photo-viewer";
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

/** Every photo of one report, in field order, for Previous / Next in the viewer. */
export function compliancePhotoGallery(
    values: { field?: { field_type?: string | null; label?: string | null } | null; value_text?: string | null }[] | null | undefined,
): ViewerPhoto[] {
    return (values ?? []).flatMap((v) =>
        isPhotoValue(v.field?.field_type, v.value_text) ? [{ src: v.value_text as string, label: v.field?.label || "Photo" }] : [],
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
    gallery,
    onViewPhoto,
}: {
    src: string;
    label: string;
    /** `sm` for a table cell, `md` for the detail dialog. */
    size?: "sm" | "md";
    className?: string;
    /** Fires when the viewer opens — the approvals queue counts it as reviewed. */
    onView?: () => void;
    /** The other photos of the same report: the viewer walks them with Previous / Next. */
    gallery?: ViewerPhoto[];
    /** Fires for every photo looked at while walking the gallery. */
    onViewPhoto?: (src: string) => void;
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
            <PhotoViewerAt
                photos={gallery?.length ? gallery : [{ src, label }]}
                src={open ? src : null}
                onClose={() => setOpen(false)}
                title={label}
                onShow={onViewPhoto ? (p) => onViewPhoto(p.src) : undefined}
            />
        </>
    );
}
