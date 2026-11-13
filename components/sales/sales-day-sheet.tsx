"use client";

import * as React from "react";
import { AlertTriangle, Camera, CheckCircle2, Keyboard, Pencil, PencilLine, Trash2, User } from "lucide-react";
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
    const [photo, setPhoto] = React.useState<string | null>(null);
    /** Photos that failed to load (removed, or the link expired): shown as a quiet tile. */
    const [brokenPhotos, setBrokenPhotos] = React.useState<Set<string>>(() => new Set());
    const cash = records.reduce((s, r) => s + money(r.cash_sales), 0);
    const card = records.reduce((s, r) => s + money(r.eftpos_sales), 0);
    // Several clerks from one staff entry share a photo: show it once.
    const shownPhotos = new Set<string>();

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
                            const path = typeof r.image_path === "string" ? r.image_path : null;
                            const showPhoto = !!path && !r.image_purged_at && !shownPhotos.has(path);
                            if (path) shownPhotos.add(path);
                            const photoUrl = `/api/sales/shifts/${r.shift_sale_id}/image`;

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

                                    {showPhoto && !brokenPhotos.has(r.shift_sale_id) && (
                                        <button
                                            type="button"
                                            onClick={() => setPhoto(photoUrl)}
                                            aria-label={`Open the docket photo for ${r.operator_label}`}
                                            className="block h-24 w-[4.5rem] overflow-hidden rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--muted))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]/30"
                                        >
                                            {/* eslint-disable-next-line @next/next/no-img-element */}
                                            <img
                                                src={photoUrl}
                                                alt=""
                                                loading="lazy"
                                                className="h-full w-full object-cover"
                                                onError={() => setBrokenPhotos((b) => new Set(b).add(r.shift_sale_id))}
                                            />
                                        </button>
                                    )}
                                    {showPhoto && brokenPhotos.has(r.shift_sale_id) && (
                                        <p className="flex h-24 w-[4.5rem] items-center justify-center rounded-lg border border-dashed border-[hsl(var(--border))] px-1.5 text-center text-[11px] leading-tight text-[hsl(var(--muted-foreground))]">
                                            Photo unavailable
                                        </p>
                                    )}
                                    {path && !!r.image_purged_at && (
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

            {/* The docket, full size. */}
            <Dialog open={!!photo} onOpenChange={(v) => { if (!v) setPhoto(null); }}>
                <DialogContent className="max-w-[min(92vw,40rem)] p-2">
                    <DialogTitle className="sr-only">Docket photo</DialogTitle>
                    {photo && (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={photo} alt="Docket photo" className="max-h-[80vh] w-full rounded-lg object-contain" />
                    )}
                </DialogContent>
            </Dialog>
        </Dialog>
    );
}
