"use client";

import * as React from "react";
import { AlertTriangle, Camera, CheckCircle2, ChevronLeft, ChevronRight, Keyboard, Pencil, PencilLine, Trash2, User } from "lucide-react";
import {
    Dialog,
    DialogBody,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { cn, formatCurrency } from "@/lib/utils";
import { tradingDateSentence } from "@/lib/calendar-period";
import { money, recordTotal } from "./use-sales-records";
import type { ShiftRecord } from "./shift-form-panel";

/* ============================================
   One trading day's sales, opened by tapping its card on the phone agenda.

   The card shows the figures; this shows what is behind them, clerk by
   clerk: who entered it and when, whether it came from a photo, a staff
   Sales Entry or was typed in, the safe-drop check against POS cash, the
   note, and the docket photo. Edit and Delete for the day are at the foot.

   Read-only by itself: Edit opens the same day form the ⋮ menu does.
   ============================================ */

function num(v: unknown): number | null {
    const n = Number(v);
    return v === null || v === undefined || v === "" || !Number.isFinite(n) ? null : n;
}

function when(record: ShiftRecord): string | null {
    const iso = (record.submitted_at || record.entered_at || record.created_at) as string | null | undefined;
    if (!iso) return null;
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return null;
    return d.toLocaleString("en-AU", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}

/** When the owner corrected this clerk's figures (migration 061). */
function correctedOn(record: ShiftRecord): string | null {
    const iso = record.corrected_at as string | null | undefined;
    if (!iso) return null;
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? null : d.toLocaleString("en-AU", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}

/** What the employee had entered before the owner corrected it: "Cash $23.55 · Card $316.65". */
function originalFigures(record: ShiftRecord): string | null {
    const from = record.corrected_from as { cash_sales?: unknown; eftpos_sales?: unknown } | null | undefined;
    if (!from || typeof from !== "object") return null;
    return `Cash ${formatCurrency(money(from.cash_sales))} · Card ${formatCurrency(money(from.eftpos_sales))}`;
}

/** How the figures got here, in the owner's words. */
/** One photo of a sales entry, as the Sales page can show it. */
export interface SalePhoto {
    /** The storage path: the same photo on several clerks is shown once. */
    path: string;
    url: string;
    clerk: string;
}

/**
 * Every photo on a saved sale: image_paths (migration 052, up to 4 receipts on
 * a staff entry), else the single image_path. Empty once purged after 30 days.
 * Each is served by /api/sales/shifts/[id]/image?i=<n>.
 */
export function salePhotos(record: ShiftRecord): SalePhoto[] {
    if (record.image_purged_at) return [];
    const list = Array.isArray(record.image_paths) && record.image_paths.length > 0
        ? (record.image_paths as unknown[]).filter((p): p is string => typeof p === "string" && p.length > 0)
        : typeof record.image_path === "string" && record.image_path ? [record.image_path] : [];
    return list.map((path, i) => ({
        path,
        url: `/api/sales/shifts/${record.shift_sale_id}/image?i=${i}`,
        clerk: record.operator_label,
    }));
}

/** The day's photos, each once, in clerk order. */
export function dayPhotos(records: ShiftRecord[]): SalePhoto[] {
    const seen = new Set<string>();
    const out: SalePhoto[] = [];
    for (const r of records) {
        for (const p of salePhotos(r)) {
            if (seen.has(p.path)) continue;
            seen.add(p.path);
            out.push(p);
        }
    }
    return out;
}

function source(record: ShiftRecord): { label: string; icon: typeof Camera } {
    if (record.checklist_item_id || record.shift_id) return { label: "Staff sales entry", icon: User };
    if (record.source === "image") return { label: "From a docket photo", icon: Camera };
    return { label: "Typed in", icon: Keyboard };
}

/** POS cash vs the safe drop, when a docket was read (drawer_variance = POS − drop). */
function safeDrop(record: ShiftRecord): { ok: boolean; text: string } | null {
    const dv = num(record.drawer_variance);
    if (dv === null) return null;
    if (Math.abs(dv) < 0.005) return { ok: true, text: "Safe drop matches POS cash" };
    const flagged = record.variance_flagged === true;
    return { ok: !flagged, text: `Safe drop ${dv > 0 ? "short" : "over"} by ${formatCurrency(Math.abs(dv))} against POS cash` };
}

export function SalesDaySheet({
    tradingDate,
    records,
    open,
    onOpenChange,
    onEdit,
    onDelete,
}: {
    tradingDate: string;
    records: ShiftRecord[];
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onEdit?: () => void;
    onDelete?: () => void;
}) {
    /** The open photo: its place in the day's photo list (Previous / Next walk it). */
    const [photoIndex, setPhotoIndex] = React.useState<number | null>(null);
    /** Photos that failed to load (removed, or the link expired): shown as a quiet tile. */
    const [brokenPhotos, setBrokenPhotos] = React.useState<Set<string>>(() => new Set());
    const cash = records.reduce((s, r) => s + money(r.cash_sales), 0);
    const card = records.reduce((s, r) => s + money(r.eftpos_sales), 0);
    // Every photo of the day, each once: several clerks from one staff entry
    // share the same receipts, so each clerk shows only the ones not shown yet.
    const allPhotos = dayPhotos(records);
    const shownPhotos = new Set<string>();
    const openPhoto = photoIndex !== null ? allPhotos[photoIndex] ?? null : null;

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent variant="sheet" className="sm:max-w-lg">
                <DialogHeader className="text-left">
                    <DialogTitle>{tradingDateSentence(tradingDate)}</DialogTitle>
                    <DialogDescription>
                        {records.length} {records.length === 1 ? "clerk" : "clerks"} · {formatCurrency(cash + card)}
                    </DialogDescription>
                </DialogHeader>

                <DialogBody className="space-y-4 pb-4">
                    {/* The day in one line. */}
                    <dl className="grid grid-cols-3 rounded-xl bg-[hsl(var(--muted))] px-3 py-2.5 text-sm tabular-nums">
                        <div>
                            <dt className="text-xs text-[hsl(var(--muted-foreground))]">Cash</dt>
                            <dd className="font-semibold">{formatCurrency(cash)}</dd>
                        </div>
                        <div>
                            <dt className="text-xs text-[hsl(var(--muted-foreground))]">Card</dt>
                            <dd className="font-semibold">{formatCurrency(card)}</dd>
                        </div>
                        <div className="text-right">
                            <dt className="text-xs text-[hsl(var(--muted-foreground))]">Total</dt>
                            <dd className="font-bold">{formatCurrency(cash + card)}</dd>
                        </div>
                    </dl>

                    <ul className="divide-y divide-[hsl(var(--border))] rounded-xl border border-[hsl(var(--border))]">
                        {records.map((r) => {
                            const src = source(r);
                            const SrcIcon = src.icon;
                            const check = safeDrop(r);
                            const at = when(r);
                            const hadPhotos = (Array.isArray(r.image_paths) && r.image_paths.length > 0) || typeof r.image_path === "string";
                            const photos = salePhotos(r).filter((p) => !shownPhotos.has(p.path));
                            photos.forEach((p) => shownPhotos.add(p.path));

                            return (
                                <li key={r.shift_sale_id} className="space-y-2 px-4 py-3.5">
                                    <div className="flex items-baseline justify-between gap-3">
                                        <p className="min-w-0 truncate text-[15px] font-semibold">{r.operator_label}</p>
                                        <p className="shrink-0 text-[15px] font-bold tabular-nums">{formatCurrency(recordTotal(r))}</p>
                                    </div>
                                    <p className="text-sm tabular-nums">
                                        <span className="text-[hsl(var(--muted-foreground))]">Cash </span>{formatCurrency(money(r.cash_sales))}
                                        <span className="text-[hsl(var(--muted-foreground))]"> · Card </span>{formatCurrency(money(r.eftpos_sales))}
                                    </p>

                                    {/* One sentence, so it wraps like text, never with a stray "·". */}
                                    <p className="flex gap-1.5 text-xs leading-snug text-[hsl(var(--muted-foreground))]">
                                        <SrcIcon size={12} className="mt-0.5 shrink-0" aria-hidden="true" />
                                        <span>
                                            {src.label}
                                            {r.entered_by_name ? <> by <span className="font-medium text-[hsl(var(--foreground))]">{r.entered_by_name}</span></> : null}
                                            {at ? `, ${at}` : ""}
                                        </span>
                                    </p>

                                    {/* The owner changed the employee's figures (migration 061). */}
                                    {r.corrected_at ? (
                                        <p className="flex gap-1.5 text-xs leading-snug text-[hsl(var(--foreground))]">
                                            <PencilLine size={12} className="mt-0.5 shrink-0 text-[hsl(var(--muted-foreground))]" aria-hidden="true" />
                                            <span>
                                                <span className="font-medium">Corrected by owner</span>
                                                {correctedOn(r) ? `, ${correctedOn(r)}` : ""}
                                                {originalFigures(r) && (
                                                    <span className="text-[hsl(var(--muted-foreground))]"> · entered as {originalFigures(r)}</span>
                                                )}
                                            </span>
                                        </p>
                                    ) : null}

                                    {check && (
                                        <p className={cn("inline-flex items-center gap-1.5 text-xs font-medium", check.ok ? "text-[hsl(var(--success-fg))]" : "text-[hsl(var(--danger-fg))]")}>
                                            {check.ok ? <CheckCircle2 size={13} aria-hidden="true" /> : <AlertTriangle size={13} aria-hidden="true" />}
                                            {check.text}
                                        </p>
                                    )}

                                    {r.notes && (
                                        <p className="rounded-lg bg-[hsl(var(--muted))] px-3 py-2 text-sm text-[hsl(var(--foreground))]">{r.notes}</p>
                                    )}

                                    {photos.length > 0 && (
                                        <div className="space-y-1.5">
                                            <p className="flex items-center gap-1.5 text-xs font-medium text-[hsl(var(--muted-foreground))]">
                                                <Camera size={12} aria-hidden="true" />
                                                {photos.length === 1 ? "1 photo" : `${photos.length} photos`} · tap to view
                                            </p>
                                            <div className="flex flex-wrap gap-2">
                                                {photos.map((p, i) => {
                                                    const at = allPhotos.findIndex((x) => x.path === p.path);
                                                    return brokenPhotos.has(p.path) ? (
                                                        <p key={p.path} className="flex h-24 w-[4.5rem] items-center justify-center rounded-lg border border-dashed border-[hsl(var(--border))] px-1.5 text-center text-[11px] leading-tight text-[hsl(var(--muted-foreground))]">
                                                            Photo unavailable
                                                        </p>
                                                    ) : (
                                                        <button
                                                            key={p.path}
                                                            type="button"
                                                            onClick={() => setPhotoIndex(at)}
                                                            aria-label={`Open photo ${i + 1} of ${photos.length} for ${r.operator_label}`}
                                                            className="block h-24 w-[4.5rem] overflow-hidden rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--muted))] transition-transform hover:scale-[1.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]/30"
                                                        >
                                                            {/* eslint-disable-next-line @next/next/no-img-element */}
                                                            <img
                                                                src={p.url}
                                                                alt=""
                                                                loading="lazy"
                                                                className="h-full w-full object-cover"
                                                                onError={() => setBrokenPhotos((b) => new Set(b).add(p.path))}
                                                            />
                                                        </button>
                                                    );
                                                })}
                                            </div>
                                        </div>
                                    )}
                                    {hadPhotos && !!r.image_purged_at && (
                                        <p className="text-xs text-[hsl(var(--muted-foreground))]">Photo removed after 30 days — the figures are kept.</p>
                                    )}
                                </li>
                            );
                        })}
                    </ul>
                </DialogBody>

                {(onEdit || onDelete) && (
                    <DialogFooter>
                        {onDelete && (
                            <Button
                                variant="ghost"
                                className="h-11 text-[hsl(var(--danger-fg))] hover:bg-[hsl(var(--danger-light))] hover:text-[hsl(var(--danger-fg))] sm:mr-auto sm:h-10"
                                onClick={() => { onOpenChange(false); onDelete(); }}
                            >
                                <Trash2 size={16} aria-hidden="true" /> Delete day
                            </Button>
                        )}
                        {onEdit && (
                            <Button className="h-11 sm:h-10" onClick={() => { onOpenChange(false); onEdit(); }}>
                                <Pencil size={16} aria-hidden="true" /> Edit day
                            </Button>
                        )}
                    </DialogFooter>
                )}
            </DialogContent>

            {/* The photo, full size, with Previous / Next through the day's photos. */}
            <Dialog open={!!openPhoto} onOpenChange={(v) => { if (!v) setPhotoIndex(null); }}>
                <DialogContent className="max-w-[min(92vw,40rem)] p-2">
                    <DialogTitle className="sr-only">Receipt photo</DialogTitle>
                    {openPhoto && (
                        <div className="space-y-2">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={openPhoto.url} alt={`Receipt photo for ${openPhoto.clerk}`} className="max-h-[75vh] w-full rounded-lg object-contain" />
                            <div className="flex items-center justify-between gap-2 px-1 pb-1">
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    disabled={photoIndex === 0}
                                    onClick={() => setPhotoIndex((i) => (i !== null && i > 0 ? i - 1 : i))}
                                    aria-label="Previous photo"
                                >
                                    <ChevronLeft size={16} aria-hidden="true" /> Previous
                                </Button>
                                <p className="min-w-0 truncate text-center text-xs text-[hsl(var(--muted-foreground))]">
                                    {openPhoto.clerk} · {(photoIndex ?? 0) + 1} of {allPhotos.length}
                                </p>
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    disabled={photoIndex === allPhotos.length - 1}
                                    onClick={() => setPhotoIndex((i) => (i !== null && i < allPhotos.length - 1 ? i + 1 : i))}
                                    aria-label="Next photo"
                                >
                                    Next <ChevronRight size={16} aria-hidden="true" />
                                </Button>
                            </div>
                        </div>
                    )}
                </DialogContent>
            </Dialog>
        </Dialog>
    );
}
