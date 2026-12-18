"use client";

import * as React from "react";
import { ChevronLeft, ChevronRight, ExternalLink, ImageOff } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/* ============================================
   One photo viewer for the whole app.

   Every place that shows photos (receipt dockets, task proofs, visitor and
   announcement photos, leave documents, compliance photos) opens this one.
   It walks the photos of the place it was opened from with Previous / Next,
   the arrow keys, or a swipe on a phone, so nobody has to close a photo to
   open the next one.
   ============================================ */

export type ViewerPhoto = {
    src: string;
    /** What the photo is of, shown under it: "Clerk 1", "Fridge temperature". */
    label?: string;
};

/** Accepts plain URLs too, so a call site with a string list stays short. */
export type ViewerPhotoInput = ViewerPhoto | string;

const toPhoto = (p: ViewerPhotoInput): ViewerPhoto => (typeof p === "string" ? { src: p } : p);

/** A swipe shorter than this is a tap or a wobble, not a page turn. */
const SWIPE_PX = 50;

export function PhotoViewer({
    photos,
    openAt,
    onClose,
    title = "Photo",
    onShow,
}: {
    photos: ViewerPhotoInput[];
    /** Which photo to open on; null keeps the viewer closed. */
    openAt: number | null;
    onClose: () => void;
    /** Read by screen readers and shown when a photo has no label. */
    title?: string;
    /** Fires for every photo the person actually looks at (review queues count it). */
    onShow?: (photo: ViewerPhoto, index: number) => void;
}) {
    const list = React.useMemo(() => photos.map(toPhoto).filter((p) => !!p.src), [photos]);
    const open = openAt !== null && list.length > 0;
    return (
        <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
            {open && (
                // Keyed on where it opened, so reopening on another photo starts there.
                <ViewerBody key={`${openAt}-${list.length}`} photos={list} start={Math.min(Math.max(openAt, 0), list.length - 1)} title={title} onShow={onShow} />
            )}
        </Dialog>
    );
}

function ViewerBody({ photos, start, title, onShow }: { photos: ViewerPhoto[]; start: number; title: string; onShow?: (photo: ViewerPhoto, index: number) => void }) {
    const [index, setIndex] = React.useState(start);
    const [broken, setBroken] = React.useState<Set<string>>(() => new Set());
    const touchX = React.useRef<number | null>(null);
    const stripRef = React.useRef<HTMLUListElement>(null);

    const count = photos.length;
    const photo = photos[index];
    const many = count > 1;
    const hasPrev = index > 0;
    const hasNext = index < count - 1;
    const prev = React.useCallback(() => setIndex((i) => Math.max(0, i - 1)), []);
    const next = React.useCallback(() => setIndex((i) => Math.min(count - 1, i + 1)), [count]);

    const onShowRef = React.useRef(onShow);
    React.useEffect(() => { onShowRef.current = onShow; });
    React.useEffect(() => {
        onShowRef.current?.(photos[index], index);
    }, [index, photos]);

    // Keep the current thumbnail in view as the photos are walked.
    React.useEffect(() => {
        const el = stripRef.current?.children[index] as HTMLElement | undefined;
        el?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }, [index]);

    const caption = photo.label || title;
    const isBroken = broken.has(photo.src);

    return (
        <DialogContent
            className="max-w-[min(94vw,48rem)] gap-0 p-2 sm:p-3"
            onKeyDown={(e) => {
                if (e.key === "ArrowLeft") { e.preventDefault(); prev(); }
                if (e.key === "ArrowRight") { e.preventDefault(); next(); }
            }}
        >
            <DialogTitle className="sr-only">{title}</DialogTitle>
            <DialogDescription className="sr-only">
                {many ? `Photo ${index + 1} of ${count}. Use the arrow keys or swipe to see the others.` : caption}
            </DialogDescription>

            <div
                className="relative flex min-h-[40vh] items-center justify-center overflow-hidden rounded-lg bg-[hsl(var(--muted))]/40"
                onTouchStart={(e) => { touchX.current = e.touches[0]?.clientX ?? null; }}
                onTouchEnd={(e) => {
                    const startX = touchX.current;
                    touchX.current = null;
                    const endX = e.changedTouches[0]?.clientX;
                    if (startX === null || endX === undefined) return;
                    const dx = endX - startX;
                    if (dx > SWIPE_PX) prev();
                    else if (dx < -SWIPE_PX) next();
                }}
            >
                {isBroken ? (
                    <div className="flex flex-col items-center gap-2 px-6 py-16 text-center text-sm text-[hsl(var(--muted-foreground))]">
                        <ImageOff size={28} aria-hidden="true" />
                        Photo unavailable. It may have been removed after 30 days.
                    </div>
                ) : (
                    // Plain <img>: storage URLs on another origin that next/image cannot optimise.
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                        src={photo.src}
                        alt={many ? `${caption} (${index + 1} of ${count})` : caption}
                        className="max-h-[70dvh] w-auto max-w-full select-none object-contain"
                        draggable={false}
                        onError={() => setBroken((s) => new Set(s).add(photo.src))}
                    />
                )}

                {/* Big side arrows over the photo on bigger screens; the bar below works everywhere. */}
                {many && (
                    <>
                        <button
                            type="button"
                            onClick={prev}
                            disabled={!hasPrev}
                            aria-label="Previous photo"
                            className="absolute left-2 top-1/2 hidden h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-[hsl(var(--foreground))]/60 text-white transition-opacity hover:bg-[hsl(var(--foreground))]/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white disabled:pointer-events-none disabled:opacity-0 sm:flex"
                        >
                            <ChevronLeft size={22} aria-hidden="true" />
                        </button>
                        <button
                            type="button"
                            onClick={next}
                            disabled={!hasNext}
                            aria-label="Next photo"
                            className="absolute right-2 top-1/2 hidden h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-[hsl(var(--foreground))]/60 text-white transition-opacity hover:bg-[hsl(var(--foreground))]/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white disabled:pointer-events-none disabled:opacity-0 sm:flex"
                        >
                            <ChevronRight size={22} aria-hidden="true" />
                        </button>
                    </>
                )}
            </div>

            <div className="flex items-center justify-between gap-2 px-1 pt-2">
                {many ? (
                    <Button variant="ghost" size="sm" className="h-11 shrink-0 sm:h-9" disabled={!hasPrev} onClick={prev} aria-label="Previous photo">
                        <ChevronLeft size={16} aria-hidden="true" /> <span className="hidden min-[380px]:inline">Previous</span>
                    </Button>
                ) : <span />}
                <div className="min-w-0 text-center">
                    <p className="truncate text-sm font-medium text-[hsl(var(--foreground))]">{caption}</p>
                    <p className="flex items-center justify-center gap-2 text-xs text-[hsl(var(--muted-foreground))]">
                        {many && <span aria-live="polite">{index + 1} of {count}</span>}
                        {!isBroken && (
                            <a href={photo.src} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 underline-offset-2 hover:underline">
                                <ExternalLink size={11} aria-hidden="true" /> Open
                            </a>
                        )}
                    </p>
                </div>
                {many ? (
                    <Button variant="ghost" size="sm" className="h-11 shrink-0 sm:h-9" disabled={!hasNext} onClick={next} aria-label="Next photo">
                        <span className="hidden min-[380px]:inline">Next</span> <ChevronRight size={16} aria-hidden="true" />
                    </Button>
                ) : <span />}
            </div>

            {/* Every photo at a glance; tap one to jump to it. */}
            {many && (
                <ul ref={stripRef} className="flex gap-1.5 overflow-x-auto px-1 pb-1 pt-2 no-scrollbar" aria-label="All photos">
                    {photos.map((p, i) => (
                        <li key={`${p.src}-${i}`} className="shrink-0">
                            <button
                                type="button"
                                onClick={() => setIndex(i)}
                                aria-label={`Photo ${i + 1}${p.label ? `: ${p.label}` : ""}`}
                                aria-current={i === index}
                                className={cn(
                                    "h-12 w-12 overflow-hidden rounded-md border-2 bg-[hsl(var(--muted))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]/40",
                                    i === index ? "border-[hsl(var(--brand))]" : "border-transparent opacity-70 hover:opacity-100",
                                )}
                            >
                                {broken.has(p.src) ? (
                                    <ImageOff size={14} className="mx-auto text-[hsl(var(--muted-foreground))]" aria-hidden="true" />
                                ) : (
                                    // eslint-disable-next-line @next/next/no-img-element
                                    <img src={p.src} alt="" className="h-full w-full object-cover" loading="lazy" onError={() => setBroken((s) => new Set(s).add(p.src))} />
                                )}
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </DialogContent>
    );
}

/**
 * The viewer for pages that remember the open photo by its link: it opens on
 * `src` and walks `photos` (the other photos on that page). A link that is not
 * in the list still opens, on its own.
 */
export function PhotoViewerAt({
    photos,
    src,
    onClose,
    title,
    onShow,
}: {
    photos: ViewerPhotoInput[];
    src: string | null;
    onClose: () => void;
    title?: string;
    onShow?: (photo: ViewerPhoto, index: number) => void;
}) {
    const list = React.useMemo(() => photos.map(toPhoto).filter((p) => !!p.src), [photos]);
    const at = src ? list.findIndex((p) => p.src === src) : -1;
    const shown = src && at < 0 ? [{ src }] : list;
    return <PhotoViewer photos={shown} openAt={src ? Math.max(at, 0) : null} onClose={onClose} title={title} onShow={onShow} />;
}

/** Every proof photo of a list of tasks, in order, each named after its task. */
export function taskProofPhotos(items: { proof_image_url?: string | null; task_text?: string | null }[]): ViewerPhoto[] {
    return items.flatMap((item) =>
        (item.proof_image_url ?? "")
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
            .map((src) => ({ src, label: item.task_text || "Task photo" })),
    );
}
