"use client";

import { useState } from "react";
import { ImageOff } from "lucide-react";
import { cn } from "@/lib/utils";
import { PhotoViewer } from "@/components/ui/photo-viewer";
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
    // The viewer walks the photos that can be shown; `open` is the tapped one's place among all.
    const viewable = photos.filter(showable);
    const openAt = open !== null ? viewable.indexOf(photos[open]) : -1;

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

            <PhotoViewer
                photos={viewable.map((p) => ({ src: p.url!, label: `Photo ${photos.indexOf(p) + 1} of ${photos.length}` }))}
                openAt={openAt >= 0 ? openAt : null}
                onClose={() => setOpen(null)}
                title="Announcement photo"
            />
        </section>
    );
}
