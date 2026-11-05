"use client";

import React from "react";
import { Camera, Loader2, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Photograph-a-docket entry point.
 *
 * The image is downscaled in a <canvas> before upload, which does three jobs at
 * once and needs no dependency:
 *
 *   1. Keeps a modern phone photo (often 8-12MB) under the 5MB API ceiling.
 *   2. Lands on ~1568px on the long edge, the size the vision API works best at
 *      — bigger is just slower and dearer, not more accurate.
 *   3. Converts HEIC to JPEG for free. iPhones shoot HEIC by default, the API
 *      does not accept it, and there is no decoder in this project — but the
 *      browser has already decoded it in order to draw it.
 *
 * The server re-validates type and size regardless. This is a convenience, not
 * the guarantee.
 */

/** Anthropic's recommended long edge for document images. */
const MAX_EDGE = 1568;
const JPEG_QUALITY = 0.85;

export interface DocketDraft {
    status: "ok" | "needs_review" | "unreadable";
    fields: Record<string, { value: string | number | null; confidence: number }>;
    suspectFields: string[];
    warnings: string[];
    image_bucket: string;
    image_path: string;
    /** Every clerk docket on the photo (lib/receipt-extract.ts). */
    clerks?: Array<Record<string, { value: string | number | null; confidence: number }>>;
}

/**
 * Draws the image into a canvas at a bounded size and re-encodes as JPEG.
 *
 * Rejects rather than silently falling back if the browser cannot decode the
 * file — a HEIC that fails here should tell the user, not upload something the
 * server will refuse.
 */
export async function downscale(file: File): Promise<Blob> {
    const bitmap = await createImageBitmap(file).catch(() => {
        throw new Error(
            "That image could not be read. If it came from an iPhone, set the camera to “Most Compatible” and try again.",
        );
    });

    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    const width = Math.round(bitmap.width * scale);
    const height = Math.round(bitmap.height * scale);

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;

    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not process the image in this browser.");

    context.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();

    const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY),
    );

    if (!blob) throw new Error("Could not process the image in this browser.");
    return blob;
}

interface DocketUploadProps {
    onExtracted: (draft: DocketDraft) => void;
    disabled?: boolean;
}

export function DocketUpload({ onExtracted, disabled }: DocketUploadProps) {
    const inputRef = React.useRef<HTMLInputElement>(null);
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);

    const handleFile = async (file: File) => {
        setBusy(true);
        setError(null);

        try {
            const downscaled = await downscale(file);

            const body = new FormData();
            body.append("file", downscaled, "docket.jpg");

            // Plain fetch rather than the axios client: this posts multipart and
            // needs the browser to set its own boundary header.
            const response = await fetch("/api/sales/dockets/extract", {
                method: "POST",
                body,
                credentials: "include",
            });

            const payload = await response.json();

            if (!response.ok || !payload.success) {
                throw new Error(payload.error || "The docket could not be read.");
            }

            onExtracted(payload.data as DocketDraft);
        } catch (err) {
            setError(err instanceof Error ? err.message : "The docket could not be read.");
        } finally {
            setBusy(false);
            // Cleared so re-picking the same file fires change again.
            if (inputRef.current) inputRef.current.value = "";
        }
    };

    return (
        <div>
            <input
                ref={inputRef}
                type="file"
                // HEIC is accepted here on purpose: the canvas step converts it,
                // and offering it avoids an iPhone showing a greyed-out library.
                accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
                capture="environment"
                className="hidden"
                onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void handleFile(file);
                }}
            />

            <Button
                type="button"
                variant="outline"
                disabled={disabled || busy}
                onClick={() => inputRef.current?.click()}
                className={cn("h-11 w-full sm:h-10", busy && "cursor-wait")}
            >
                {busy ? (
                    <>
                        <Loader2 size={16} className="animate-spin" /> Reading the docket…
                    </>
                ) : (
                    <>
                        <Camera size={16} /> Photograph the docket
                    </>
                )}
            </Button>

            {busy && (
                <p role="status" className="mt-2 text-center text-xs text-[hsl(var(--muted-foreground))]">
                    This takes a few seconds. You can still type the figures in yourself.
                </p>
            )}

            {error && (
                <div role="alert" className="mt-3 flex items-start gap-2 rounded-lg bg-[hsl(var(--warning-light))] px-3 py-2 text-sm text-[hsl(var(--warning-fg))]">
                    <AlertTriangle size={16} className="mt-0.5 shrink-0 text-[hsl(var(--warning))]" aria-hidden="true" />
                    <span>{error}</span>
                </div>
            )}
        </div>
    );
}
