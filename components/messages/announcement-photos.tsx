"use client";

import { useState } from "react";
import { ChevronLeft, ChevronRight, ImageOff } from "lucide-react";
import { cn } from "@/lib/utils";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { AnnouncementPhoto } from "@/components/messages/types";

/* ============================================
   The photos on an announcement (2026-11-20, migration 066), under its
   details. The same block shows for the person it was sent to (MessageViewer)
   and for the sender (AnnouncementDetailSheet).

   Thumbnails in a row; tapping one opens it full size, with previous/next
   when there is more than one. A photo that cannot be shown (URL expired or
   not signed) says so instead of showing a broken image.
   ============================================ */

export function AnnouncementPhotos({ photos, className }: { photos?: AnnouncementPhoto[] | null; className?: string }) {
    const [open, setOpen] = useState<number | null>(null);
    const [failed, setFailed] = useState<Set<string>>(() => new Set());
    if (!photos || photos.length === 0) return null;

    const markFailed = (path: string) => setFailed(prev => new Set(prev).add(path));
    const showable = (p: AnnouncementPhoto) => !!p.url && !failed.has(p.path);
    const current = open !== null ? photos[open] : null;
    const step = (by: number) => setOpen(i => (i === null ? i : (i + by + photos.length) % photos.length));

    return (
        <section aria-label="Photos" className={className}>
            <ul className={cn("grid gap-2", photos.length === 1 ? "grid-cols-1" : "grid-cols-2")}>
                {photos.map((p, i) => (
                    <li key={p.path}>
                        {showable(p) ? (
                            <button
                                type="button"
                                onClick={() => setOpen(i)}
                                aria-label={`Open photo ${i + 1} of ${photos.length}`}
                                className="block w-full overflow-hidden rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--muted))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
                            >
                                {/* eslint-disable-next-line @next/next/no-img-element -- signed storage URL */}
                                <img
                                    src={p.url!}
                                    alt={`Photo ${i + 1}`}
                                    loading="lazy"
                                    onError={() => markFailed(p.path)}
                                    className={cn("w-full object-cover", photos.length === 1 ? "max-h-80" : "aspect-square")}
                                />
                            </button>
                        ) : (
                            <div className={cn(
                                "flex w-full flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-[hsl(var(--border))] text-xs text-[hsl(var(--muted-foreground))]",
                                photos.length === 1 ? "h-32" : "aspect-square",
                            )}>
                                <ImageOff size={18} aria-hidden="true" />
                                Photo unavailable
                            </div>
                        )}
                    </li>
                ))}
            </ul>

            <Dialog open={current !== null} onOpenChange={v => { if (!v) setOpen(null); }}>
                <DialogContent className="sm:max-w-3xl">
                    <DialogHeader className="sr-only">
                        <DialogTitle>Photo {open !== null ? open + 1 : ""} of {photos.length}</DialogTitle>
                        <DialogDescription>A photo attached to this announcement.</DialogDescription>
                    </DialogHeader>
                    {current && (
                        <div className="relative flex items-center justify-center p-2">
                            {showable(current) ? (
                                // eslint-disable-next-line @next/next/no-img-element -- signed storage URL
                                <img
                                    src={current.url!}
                                    alt={`Photo ${(open ?? 0) + 1} of ${photos.length}`}
                                    onError={() => markFailed(current.path)}
                                    className="max-h-[75vh] w-auto max-w-full rounded-md object-contain"
                                />
                            ) : (
                                <p className="py-16 text-sm text-[hsl(var(--muted-foreground))]">Photo unavailable. Close and open the announcement again.</p>
                            )}
                            {photos.length > 1 && (
                                <>
                                    <button type="button" onClick={() => step(-1)} aria-label="Previous photo"
                                        className="absolute left-3 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white hover:bg-black/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white">
                                        <ChevronLeft size={20} aria-hidden="true" />
                                    </button>
                                    <button type="button" onClick={() => step(1)} aria-label="Next photo"
                                        className="absolute right-3 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white hover:bg-black/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white">
                                        <ChevronRight size={20} aria-hidden="true" />
                                    </button>
                                    <span className="absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full bg-black/55 px-2.5 py-0.5 text-xs font-medium tabular-nums text-white">
                                        {(open ?? 0) + 1} / {photos.length}
                                    </span>
                                </>
                            )}
                        </div>
                    )}
                </DialogContent>
            </Dialog>
        </section>
    );
}
