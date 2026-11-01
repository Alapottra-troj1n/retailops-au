"use client";

import * as React from "react";
import { Camera, ImagePlus, Images, Loader2, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";

/* ============================================
   PhotoCapture — the one way a photo gets into the app

   Used wherever staff attach evidence: a compliance reading, a checklist
   task's proof, the photo that finalises an order. On a phone or tablet it
   offers two actions, Take photo (the device camera) and Gallery (a photo
   already taken). On a desktop it offers one, Choose photo, because a
   desktop browser ignores `capture` and staff at a desk are attaching a
   file, not photographing a fridge.

   Every structural choice below is a mobile-browser scar:

   - Both <input type="file"> elements are rendered in the tree and held by
     refs, never created on the fly. WebKit and Chrome for Android keep only
     a weak grip on a detached input while the native camera is open; the
     camera takes seconds, garbage collection runs, and the change event has
     no element left to land on. That was the report from staff on a phone
     browser — "I took the photo and nothing happened" — while the same tap
     mostly survived inside the installed PWA, which is why it looked like an
     app-versus-browser difference. The gallery picker returns fast enough
     that it usually got away with it.
   - The input is clicked synchronously inside the button's own click
     handler, not from a menu item's select. iOS Safari only opens a picker
     from a real user gesture.
   - The inputs are visually hidden, not display:none; some Android WebViews
     will not open a chooser for a display:none input.
   - Which buttons show is decided by CSS (`pointer-coarse:`), not by a
     user-agent sniff in an effect, so the server render and the first paint
     agree and nothing flashes from one layout to the other.

   Compression and upload stay with the caller; this hands over a File.
   ============================================ */

interface PhotoCaptureProps {
    /** Receives the captured or chosen image. */
    onFile?: (file: File) => void;
    /**
     * Receives every chosen image at once. When given, the gallery and the
     * desktop picker allow selecting several photos in one go (the camera
     * still takes one per tap). Used by the Sales Entry receipt upload.
     */
    onFiles?: (files: File[]) => void;
    /** The busy pill's wording. Default "Uploading photo…". */
    busyLabel?: string;
    /**
     * Override the button wording, e.g. "Take another" / "Add more" once a
     * photo is there. Each falls back to the default for its button.
     */
    labels?: { take?: string; gallery?: string; choose?: string };
    /** An upload is in flight: the actions give way to one progress pill. */
    busy?: boolean;
    disabled?: boolean;
    /** A photo is already attached, so the actions read Retake / Replace. */
    hasPhoto?: boolean;
    /**
     * Each capture adds another photo instead of replacing the one there.
     * The actions keep reading Take photo / Gallery, and Remove is not
     * offered here because the caller shows it on each thumbnail.
     */
    multiple?: boolean;
    onRemove?: () => void;
    isRemoving?: boolean;
    /** `sm` sits inside a checklist row; `md` is the form-field and card size. */
    size?: "sm" | "md";
    /** What is being photographed, for assistive labels: "Take photo of Cool room temperature". */
    label?: string;
    className?: string;
}

export function PhotoCapture({
    onFile,
    onFiles,
    busyLabel = "Uploading photo…",
    labels,
    busy = false,
    disabled = false,
    hasPhoto = false,
    multiple = false,
    onRemove,
    isRemoving = false,
    size = "md",
    label,
    className,
}: PhotoCaptureProps) {
    const cameraRef = React.useRef<HTMLInputElement>(null);
    const libraryRef = React.useRef<HTMLInputElement>(null);

    // Always the latest handler. The shifts pages refetch on window focus,
    // which fires the moment the camera app hands back, so the change event
    // can arrive after a re-render; it must reach the current closure.
    const onFileRef = React.useRef(onFile);
    const onFilesRef = React.useRef(onFiles);
    React.useEffect(() => { onFileRef.current = onFile; onFilesRef.current = onFiles; }, [onFile, onFiles]);
    const selectMany = !!onFiles;

    const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const input = e.currentTarget;
        const files = Array.from(input.files ?? []);
        // Cleared first so picking the same photo again still fires change.
        input.value = "";
        if (files.length === 0) return;
        if (onFilesRef.current) onFilesRef.current(files);
        else onFileRef.current?.(files[0]);
    };

    const inert = disabled || busy || isRemoving;
    const sm = size === "sm";
    const iconSize = sm ? 12 : 14;
    const of = label ? ` of ${label}` : "";
    const replacing = hasPhoto && !multiple;

    const pill = cn(
        "inline-flex shrink-0 cursor-pointer select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border font-bold",
        "transition-[color,background-color,border-color,transform] duration-150 active:scale-[0.98]",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]/30 focus-visible:ring-offset-1",
        "disabled:cursor-not-allowed disabled:opacity-60 disabled:active:scale-100",
        sm ? "h-8 px-2.5 text-[11px]" : "h-11 px-3.5 text-xs sm:h-9"
    );
    const primary =
        "border-[hsl(var(--brand))]/30 bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))] hover:border-[hsl(var(--brand))]/60 hover:bg-[hsl(var(--brand))]/10";
    const secondary =
        "border-[hsl(var(--border))] bg-[hsl(var(--card))] text-[hsl(var(--foreground))] hover:border-[hsl(var(--brand))]/40 hover:text-[hsl(var(--brand))]";
    const destructive =
        "border-transparent text-[hsl(var(--danger-fg))] hover:border-[hsl(var(--danger))]/30 hover:bg-[hsl(var(--danger-light))]";

    return (
        <div
            className={cn("flex flex-wrap items-center gap-2", className)}
            // A checklist row toggles its task on click. Neither the buttons
            // nor the programmatic click on the inputs may bubble up to it.
            onClick={(e) => e.stopPropagation()}
        >
            <input
                ref={cameraRef}
                type="file"
                accept="image/*"
                capture="environment"
                tabIndex={-1}
                aria-hidden="true"
                className="sr-only"
                onChange={handleChange}
            />
            <input
                ref={libraryRef}
                type="file"
                accept="image/*"
                multiple={selectMany}
                tabIndex={-1}
                aria-hidden="true"
                className="sr-only"
                onChange={handleChange}
            />

            {busy ? (
                <span
                    role="status"
                    className={cn(pill, "cursor-wait border-[hsl(var(--border))] bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))]")}
                >
                    <Loader2 size={iconSize} className="animate-spin text-[hsl(var(--brand))]" aria-hidden="true" />
                    {busyLabel}
                </span>
            ) : (
                <>
                    {/* Phone and tablet: the camera is the main action, the
                        gallery the fallback. A coarse pointer is the device
                        whose file input actually opens a camera. */}
                    <button
                        type="button"
                        disabled={inert}
                        aria-label={`${replacing ? "Retake" : "Take"} photo${of}`}
                        onClick={() => cameraRef.current?.click()}
                        className={cn(pill, primary, "hidden pointer-coarse:inline-flex")}
                    >
                        <Camera size={iconSize} aria-hidden="true" />
                        {labels?.take ?? (replacing ? "Retake" : "Take photo")}
                    </button>
                    <button
                        type="button"
                        disabled={inert}
                        aria-label={`${replacing ? "Replace" : "Choose"} photo${of} from gallery`}
                        onClick={() => libraryRef.current?.click()}
                        className={cn(pill, secondary, "hidden pointer-coarse:inline-flex")}
                    >
                        <Images size={iconSize} aria-hidden="true" />
                        {labels?.gallery ?? (replacing ? "Replace" : "Gallery")}
                    </button>

                    {/* Desktop: one action, styled as the main one because it
                        is the only one. Same input as the gallery button. */}
                    <button
                        type="button"
                        disabled={inert}
                        aria-label={`${replacing ? "Replace" : "Choose"} photo${of}`}
                        onClick={() => libraryRef.current?.click()}
                        className={cn(pill, primary, "pointer-coarse:hidden")}
                    >
                        <ImagePlus size={iconSize} aria-hidden="true" />
                        {labels?.choose ?? (replacing ? "Replace photo" : selectMany ? "Choose photos" : "Choose photo")}
                    </button>

                    {replacing && onRemove && (
                        <button
                            type="button"
                            disabled={inert}
                            aria-label={`Remove photo${of}`}
                            onClick={onRemove}
                            className={cn(pill, destructive)}
                        >
                            {isRemoving ? (
                                <Loader2 size={iconSize} className="animate-spin" aria-hidden="true" />
                            ) : (
                                <Trash2 size={iconSize} aria-hidden="true" />
                            )}
                            Remove
                        </button>
                    )}
                </>
            )}
        </div>
    );
}
