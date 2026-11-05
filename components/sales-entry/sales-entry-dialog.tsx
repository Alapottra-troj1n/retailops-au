"use client";

import * as React from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, Loader2, Lock, Plus, Receipt, RotateCw, X } from "lucide-react";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RequiredMark } from "@/components/ui/required-mark";
import { PhotoCapture } from "@/components/ui/photo-capture";
import { downscale } from "@/components/sales/docket-upload";
import { apiPut } from "@/lib/api-client";
import { cn, formatCurrency } from "@/lib/utils";
import { autoSafeDropNote, checkClerkSafeDrop, clerkRowsFromReading } from "@/lib/sales-entry";
import { formatWhen, salesTaskQueryKey, useSalesTask } from "./sales-entry-summary";

/* ============================================
   The person on the shift enters their sales.

   The same four fields as the owner's Add daily sales form, one row per
   clerk: Clerk, Cash sales, Card sales, Notes.

   Cash sales is the cash actually picked up from the clerk — the SAFE DROP.
   A docket photo is read as soon as it is added (no Read button): every clerk
   docket in it becomes a row, cash sales is filled with that clerk's safe
   drop, and the note is written for them ("Safe drop was short by $1.00 …").
   The POS cash figure stays out of sight; it is only what the safe drop is
   checked against, and a gap of the owner's limit or more warns the owner.

   Phone first: each clerk is a card (name and remove on one line, cash and
   card side by side, the note under them), the camera button is the first
   thing under the thumb, and the footer carries the total and Submit.
   From 640px the rows become the owner form's six-column grid.
   ============================================ */

const MAX_PHOTOS = 4;

/** One size for every tile in the photo strip, the "+" tile included. */
const TILE = "h-24 w-[4.5rem] rounded-xl sm:h-28 sm:w-[5.25rem]";

type Photo =
    | { key: string; kind: "saved"; path: string; url: string | null }
    | { key: string; kind: "new"; blob: Blob; url: string };

interface ClerkRow {
    key: string;
    shift_sale_id?: string;
    operator_label: string;
    /** Cash picked up from the clerk (the safe drop). This is the cash sales figure. */
    cash_sales: string;
    eftpos_sales: string;
    notes: string;
    /** POS CASH Sales from the docket, hidden; "" when typed in by hand. */
    pos_cash: string;
    /** The note is still the written-for-you one; stops updating once they type in it. */
    noteAuto: boolean;
}

function moneyOrNull(value: string): number | null {
    const n = Number(value);
    return value.trim() !== "" && Number.isFinite(n) ? n : null;
}

function rowSum(row: ClerkRow): number {
    return Math.round(((moneyOrNull(row.cash_sales) ?? 0) + (moneyOrNull(row.eftpos_sales) ?? 0) + Number.EPSILON) * 100) / 100;
}

function isBlankRow(row: ClerkRow): boolean {
    return !row.shift_sale_id && row.cash_sales.trim() === "" && row.eftpos_sales.trim() === "" && (row.noteAuto || row.notes.trim() === "");
}

/** Rewrites the note from the docket's POS cash and the cash sales, unless the person wrote their own. */
function withAutoNote(row: ClerkRow): ClerkRow {
    if (!row.noteAuto || row.pos_cash === "") return row;
    return { ...row, notes: autoSafeDropNote(moneyOrNull(row.pos_cash), moneyOrNull(row.cash_sales)) };
}

function emptyRow(index: number, key = `clerk-${index}`): ClerkRow {
    return { key, operator_label: `Clerk ${index + 1}`, cash_sales: "", eftpos_sales: "", notes: "", pos_cash: "", noteAuto: true };
}

type ExtractField = { value: string | number | null; confidence: number };
interface ExtractResult {
    status: string;
    image_path: string;
    image_paths?: string[];
    warnings: string[];
    fields: Record<string, ExtractField>;
    clerks?: Array<Record<string, ExtractField>>;
}

// The owner form's ledger cell: $ pinned left, the figure right-aligned in tabular numerals.
const moneyInput =
    "pl-7 text-right tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none";

/** A money input with a $ in front, so a bare "0.00" box is never a puzzle on a phone. */
function MoneyField({
    id,
    value,
    onChange,
    disabled,
    invalid,
}: {
    id: string;
    value: string;
    onChange: (v: string) => void;
    disabled: boolean;
    invalid?: boolean;
}) {
    return (
        <div className="relative">
            <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-[hsl(var(--muted-foreground))]">$</span>
            <Input
                id={id}
                type="number"
                inputMode="decimal"
                step="0.01"
                min="0"
                className={cn(moneyInput, invalid && "border-[hsl(var(--danger))]")}
                placeholder="0.00"
                value={value}
                onChange={(e) => onChange(e.target.value)}
                onWheel={(e) => e.currentTarget.blur()}
                disabled={disabled}
            />
        </div>
    );
}

export function SalesEntryDialog({
    open,
    onOpenChange,
    shiftId,
    itemId,
    taskText,
    onSaved,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    shiftId: string;
    itemId: string;
    taskText?: string;
    onSaved?: () => void;
}) {
    const queryClient = useQueryClient();
    const { data, isLoading } = useSalesTask(shiftId, itemId, open);

    const [rows, setRows] = React.useState<ClerkRow[]>([emptyRow(0)]);
    const [photos, setPhotos] = React.useState<Photo[]>([]);
    const [warnings, setWarnings] = React.useState<string[]>([]);
    const [preparing, setPreparing] = React.useState(false);
    const [reading, setReading] = React.useState(false);
    const [readFailed, setReadFailed] = React.useState(false);
    const addInputRef = React.useRef<HTMLInputElement>(null);

    // Seed rows and photos from what is saved.
    React.useEffect(() => {
        if (!open || !data) return;

        if (data.clerks && data.clerks.length > 0) {
            setRows(data.clerks.map((c, i) => {
                // Read from a docket (a POS-vs-drop difference was stored): cash sales
                // is the drop and the POS cash stays hidden for the check. Typed by
                // hand, or older rows: cash sales as saved, nothing to check against.
                const checked = c.difference !== null && c.difference !== undefined;
                const drop = c.safe_drop_total ?? "";
                const pos = checked ? (c.pos_cash_sales ?? "") : "";
                const cash = drop || c.cash_sales || "";
                const notes = c.notes || "";
                return {
                    key: c.shift_sale_id || `clerk-${i}`,
                    shift_sale_id: c.shift_sale_id,
                    operator_label: c.operator_label || `Clerk ${i + 1}`,
                    cash_sales: cash,
                    eftpos_sales: c.eftpos_sales || "",
                    notes,
                    pos_cash: pos,
                    noteAuto: notes === "" || (pos !== "" && notes === autoSafeDropNote(moneyOrNull(pos), moneyOrNull(cash))),
                };
            }));
        } else {
            setRows([emptyRow(0)]);
        }

        const fromServer = data.image_photos?.length
            ? data.image_photos
            : (Array.isArray(data.sale?.image_paths) && data.sale.image_paths.length
                ? data.sale.image_paths
                : data.sale?.image_path ? [data.sale.image_path] : []
            ).map((path: string, i: number) => ({ path, url: data.image_urls?.[i] ?? null }));

        setPhotos(fromServer.map((p: { path: string; url: string | null }) => ({ key: p.path, kind: "saved" as const, path: p.path, url: p.url })));
        setWarnings([]);
        setReadFailed(false);
    }, [open, data]);

    const canEdit = !!data?.can_edit;
    const threshold = data?.threshold ?? 2;
    const newCount = photos.filter((p) => p.kind === "new").length;
    const room = MAX_PHOTOS - photos.length;

    const rowsInPlay = rows.filter((r) => !isBlankRow(r));
    const activeRows = rowsInPlay.length > 0 ? rowsInPlay : rows;
    const total = activeRows.reduce((sum, r) => sum + rowSum(r), 0);

    const clerkOk = activeRows.every((r) => r.operator_label.trim() !== "");
    const tenderOk = activeRows.every((r) => r.cash_sales.trim() !== "" || r.eftpos_sales.trim() !== "");

    const checkOf = (r: ClerkRow) => checkClerkSafeDrop({
        operator_label: r.operator_label.trim() || "Clerk",
        pos_cash_sales: moneyOrNull(r.pos_cash),
        safe_drop_total: moneyOrNull(r.cash_sales),
    }, threshold);
    const mismatched = activeRows.filter((r) => checkOf(r).flagged);

    const blocker = (() => {
        if (reading) return "Reading your receipts…";
        if (newCount > 0) return `${newCount === 1 ? "A photo was" : "Some photos were"} not read. Tap Try again, or remove ${newCount === 1 ? "it" : "them"}.`;
        for (const r of activeRows) {
            if (!r.operator_label.trim()) return "Every clerk needs a name.";
            if (r.cash_sales.trim() === "" && r.eftpos_sales.trim() === "") return `Enter cash, card, or both for ${r.operator_label.trim()}.`;
        }
        return null;
    })();

    const addRow = () => {
        setRows((prev) => [...prev, emptyRow(prev.length, `clerk-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`)]);
    };

    const removeRow = (key: string) => {
        setRows((prev) => (prev.length <= 1 ? [emptyRow(0)] : prev.filter((r) => r.key !== key)));
    };

    const updateRow = (key: string, field: "operator_label" | "cash_sales" | "eftpos_sales", value: string) => {
        setRows((prev) => prev.map((r) => (r.key === key ? withAutoNote({ ...r, [field]: value }) : r)));
    };

    /** Typing a note makes it theirs; clearing it hands it back to the automatic one. */
    const updateNote = (key: string, value: string) => {
        setRows((prev) => prev.map((r) => {
            if (r.key !== key) return r;
            return value.trim() === "" ? withAutoNote({ ...r, notes: "", noteAuto: true }) : { ...r, notes: value, noteAuto: false };
        }));
    };

    /**
     * Read every photo with AI (OpenRouter Claude Sonnet, Opus backup). Runs by
     * itself straight after photos are added. Every clerk docket found becomes a row.
     */
    const readPhotos = async (list: Photo[]) => {
        if (!list.some((p) => p.kind === "new")) return;
        setReading(true);
        setReadFailed(false);
        try {
            const body = new FormData();
            const kept = list.filter((p): p is Extract<Photo, { kind: "saved" }> => p.kind === "saved");
            const added = list.filter((p): p is Extract<Photo, { kind: "new" }> => p.kind === "new");
            kept.forEach((p) => body.append("keep_paths", p.path));
            added.forEach((p, i) => body.append("file", p.blob, `receipt-${i + 1}.jpg`));
            const res = await fetch(`/api/shift/${shiftId}/checklist/${itemId}/sales/extract`, { method: "POST", body, credentials: "include" });
            const payload = await res.json();
            if (!res.ok || !payload.success) throw new Error(payload.error || "The receipts could not be read.");

            const result = payload.data as ExtractResult;
            const paths = result.image_paths?.length ? result.image_paths : [result.image_path];
            const ordered = [...kept, ...added];
            setPhotos(ordered.map((p, i) => ({ key: paths[i] ?? p.key, kind: "saved" as const, path: paths[i], url: p.url })));
            setWarnings(result.warnings ?? []);

            const read = result.status === "unreadable" ? [] : clerkRowsFromReading(result.clerks, result.fields);
            if (read.length > 0) {
                setRows((prev) => read.map((c, i) => {
                    const before = prev[i];
                    const ownNote = before && !before.noteAuto && before.notes.trim() !== "";
                    return {
                        key: before?.key ?? `clerk-ai-${i}-${Date.now()}`,
                        shift_sale_id: before?.shift_sale_id,
                        operator_label: c.operator_label,
                        cash_sales: c.cash_sales,
                        eftpos_sales: c.eftpos_sales,
                        notes: ownNote ? before.notes : c.notes,
                        pos_cash: c.pos_cash_sales,
                        noteAuto: !ownNote,
                    };
                }));
                toast.success(read.length > 1 ? `${read.length} clerks read. Check the figures, then submit.` : "Receipt read. Check the figures, then submit.");
            } else {
                toast.warning("The receipts could not be read. Type the figures in below.");
            }
        } catch (err) {
            setReadFailed(true);
            toast.error(err instanceof Error ? err.message : "The receipts could not be read.");
        } finally {
            setReading(false);
        }
    };

    /** Add photos, then read them straight away. */
    const addPhotos = async (files: File[]) => {
        if (room <= 0) {
            toast.error(`Up to ${MAX_PHOTOS} photos. Remove one to add another.`);
            return;
        }
        if (files.length > room) toast.warning(`Only ${room} more photo${room === 1 ? "" : "s"} can be added.`);
        setPreparing(true);
        let next: Photo[] | null = null;
        try {
            const shrunk = await Promise.all(files.slice(0, room).map(async (file): Promise<Photo> => {
                const blob = await downscale(file);
                return { key: `new-${Date.now()}-${Math.random().toString(36).slice(2)}`, kind: "new", blob, url: URL.createObjectURL(blob) };
            }));
            next = [...photos, ...shrunk].slice(0, MAX_PHOTOS);
            setPhotos(next);
        } catch (err) {
            toast.error(err instanceof Error ? err.message : "That photo could not be used.");
        } finally {
            setPreparing(false);
        }
        if (next) await readPhotos(next);
    };

    const removePhoto = (key: string) => {
        setPhotos((current) => {
            const gone = current.find((p) => p.key === key);
            if (gone?.kind === "new") URL.revokeObjectURL(gone.url);
            const rest = current.filter((p) => p.key !== key);
            if (!rest.some((p) => p.kind === "new")) setReadFailed(false);
            return rest;
        });
    };

    const submit = useMutation({
        mutationFn: () => {
            const savedPaths = photos.flatMap((p) => (p.kind === "saved" ? [p.path] : []));
            const clerks = activeRows.map((r) => ({
                shift_sale_id: r.shift_sale_id,
                operator_label: r.operator_label.trim(),
                // Cash sales IS the safe drop. The hidden POS cash (when a docket was
                // read) is only what the server checks it against.
                safe_drop_total: r.cash_sales,
                // "" when typed by hand: nothing to check against, no warning.
                pos_cash_sales: r.pos_cash,
                eftpos_sales: r.eftpos_sales,
                notes: r.notes.trim() || null,
            }));
            return apiPut(`/shift/${shiftId}/checklist/${itemId}/sales`, {
                clerks,
                ...clerks[0],
                image_path: savedPaths[0] ?? null,
                image_paths: savedPaths,
            });
        },
        onSuccess: () => {
            toast.success("Sales submitted for the owner's approval. You can clock out once your other tasks are done.");
            queryClient.invalidateQueries({ queryKey: salesTaskQueryKey(shiftId, itemId) });
            queryClient.invalidateQueries({ queryKey: ["sales-shifts"] });
            queryClient.invalidateQueries({ queryKey: ["sales-summary"] });
            queryClient.invalidateQueries({ queryKey: ["sales"] });
            onSaved?.();
            onOpenChange(false);
        },
        onError: (err: Error) => toast.error(err?.message || "Could not submit sales."),
    });

    const busy = submit.isPending || reading || preparing;
    // Clerk | Cash sales | Card sales | Notes | Total | remove — the owner form's grid.
    const gridCols = "sm:grid-cols-[minmax(0,1.15fr)_minmax(0,0.8fr)_minmax(0,0.8fr)_minmax(0,1.25fr)_6rem_2.75rem]";
    const approval = data?.approval?.status;

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent variant="sheet" className="sm:max-w-4xl" onOpenAutoFocus={(e) => e.preventDefault()}>
                <DialogHeader className="space-y-1 border-b border-[hsl(var(--border))] pb-4 text-left">
                    <DialogTitle className="text-lg font-semibold tracking-tight">Enter sales</DialogTitle>
                    <DialogDescription className="text-sm text-[hsl(var(--muted-foreground))]">
                        {data?.sale ? (
                            <>
                                Submitted {formatWhen(data.sale.submitted_at)}
                                {data.entered_by_name && ` by ${data.entered_by_name}`}
                                {data.sale.edit_count > 0 && <> · edited {formatWhen(data.sale.updated_at)}</>}
                            </>
                        ) : (
                            taskText || "Photograph your docket, or type each clerk's sales."
                        )}
                    </DialogDescription>
                </DialogHeader>

                <DialogBody className="space-y-6 py-5">
                    {isLoading || !data ? (
                        <div className="flex items-center justify-center py-12 text-[hsl(var(--brand))]">
                            <Loader2 className="animate-spin" aria-label="Loading" />
                        </div>
                    ) : (
                        <>
                            {approval === "rejected" && (
                                <div role="alert" className="rounded-lg bg-[hsl(var(--danger-light))] px-3.5 py-3 text-sm text-[hsl(var(--danger-fg))]">
                                    <p className="font-semibold">The owner sent this back{data.approval?.decided_by_name ? ` (${data.approval.decided_by_name})` : ""}.</p>
                                    {data.approval?.rejection_reason && <p className="mt-0.5">“{data.approval.rejection_reason}”</p>}
                                    {canEdit && <p className="mt-1 text-xs">Fix it and resubmit. It goes back to the owner for approval.</p>}
                                </div>
                            )}
                            {approval === "pending" && data.sale && (
                                <p className="rounded-lg bg-[hsl(var(--warning-light))] px-3.5 py-2.5 text-sm text-[hsl(var(--warning-fg))]">
                                    Waiting for the owner to approve.{canEdit ? " You can still correct it until you clock out." : ""}
                                </p>
                            )}
                            {!canEdit && data.read_only_reason && (
                                <p className="flex items-center gap-2 rounded-lg bg-[hsl(var(--muted))] px-3.5 py-2.5 text-sm text-[hsl(var(--foreground))]">
                                    <Lock size={14} className="shrink-0 text-[hsl(var(--muted-foreground))]" aria-hidden="true" />
                                    {data.read_only_reason}
                                </p>
                            )}

                            {/* 1. Receipts — the camera is the first thing under the thumb. */}
                            <section aria-labelledby="sales-receipts" className="space-y-3">
                                <div className="flex items-baseline justify-between gap-2">
                                    <h3 id="sales-receipts" className="text-sm font-semibold">Receipt photos</h3>
                                    {photos.length > 0 && (
                                        <span className="text-xs tabular-nums text-[hsl(var(--muted-foreground))]">{photos.length} of {MAX_PHOTOS}</span>
                                    )}
                                </div>

                                {photos.length === 0 && canEdit && (
                                    <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--muted))]/50 px-4 py-6 text-center">
                                        <span className="flex h-11 w-11 items-center justify-center rounded-full bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))]">
                                            <Receipt size={20} aria-hidden="true" />
                                        </span>
                                        <p className="max-w-xs text-sm text-[hsl(var(--muted-foreground))]">
                                            Photograph the end-of-shift docket and the safe-drop slip. The figures fill in by themselves.
                                        </p>
                                        <PhotoCapture
                                            className="justify-center"
                                            label="receipt"
                                            busy={preparing}
                                            busyLabel="Preparing photo…"
                                            disabled={submit.isPending}
                                            onFiles={(files) => void addPhotos(files)}
                                            labels={{ take: "Take photo", gallery: "Gallery", choose: "Add receipt photo" }}
                                        />
                                    </div>
                                )}

                                {photos.length > 0 && (
                                    // One swipeable strip: the photos, then a "+" tile to add more.
                                    <ul className="-mx-4 flex snap-x gap-2.5 overflow-x-auto px-4 pb-1 no-scrollbar sm:mx-0 sm:gap-3 sm:px-0" aria-label="Receipt photos">
                                        {photos.map((p, i) => {
                                            const scanning = p.kind === "new" && reading;
                                            const unread = p.kind === "new" && !reading;
                                            return (
                                                <li key={p.key} className="relative shrink-0 snap-start">
                                                    <div className={cn(TILE, "relative overflow-hidden border bg-[hsl(var(--muted))]", unread ? "border-[hsl(var(--warning))]/60" : "border-[hsl(var(--border))]")}>
                                                        {p.url ? (
                                                            <a href={p.url} target="_blank" rel="noreferrer" className="block h-full w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[hsl(var(--ring))]/40">
                                                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                                                <img src={p.url} alt={`Receipt photo ${i + 1}`} className="h-full w-full object-cover" />
                                                            </a>
                                                        ) : (
                                                            <span className="flex h-full w-full items-center justify-center px-1.5 text-center text-[10px] leading-tight text-[hsl(var(--muted-foreground))]">
                                                                Removed after 30 days
                                                            </span>
                                                        )}

                                                        {/* Being read: the photo dims under a scan line. */}
                                                        {scanning && (
                                                            <div className="pointer-events-none absolute inset-0 bg-[hsl(var(--card))]/45" aria-hidden="true">
                                                                <span
                                                                    // Travels the tile's height: 6rem on a phone, 7rem from sm.
                                                                    className="animate-receipt-scan absolute inset-x-0 top-0 h-0.5 bg-[hsl(var(--brand))] shadow-[0_1px_6px_hsl(var(--brand)/0.45)] [--scan-distance:5.9rem] sm:[--scan-distance:6.9rem]"
                                                                />
                                                                <span className="absolute inset-x-1 bottom-1 flex items-center justify-center gap-1 rounded-md bg-[hsl(var(--card))] py-0.5 text-[10px] font-semibold text-[hsl(var(--foreground))]">
                                                                    <Loader2 size={10} className="animate-spin text-[hsl(var(--brand))]" />
                                                                    Reading
                                                                </span>
                                                            </div>
                                                        )}
                                                        {unread && (
                                                            <span className="pointer-events-none absolute inset-x-1 bottom-1 rounded-md bg-[hsl(var(--warning-light))] py-0.5 text-center text-[10px] font-semibold text-[hsl(var(--warning-fg))]">
                                                                Not read
                                                            </span>
                                                        )}
                                                    </div>

                                                    {canEdit && (
                                                        <button
                                                            type="button"
                                                            onClick={() => removePhoto(p.key)}
                                                            disabled={busy}
                                                            aria-label={`Remove photo ${i + 1}`}
                                                            // A 44px hit area in the tile's corner around a 24px disc on the photo.
                                                            className="group absolute right-0 top-0 flex h-11 w-11 items-start justify-end p-1.5 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-40"
                                                        >
                                                            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[hsl(var(--foreground))]/70 text-white backdrop-blur-sm transition-colors group-hover:bg-[hsl(var(--danger))] group-focus-visible:ring-2 group-focus-visible:ring-white group-focus-visible:ring-offset-1 group-focus-visible:ring-offset-[hsl(var(--foreground))]">
                                                                <X size={13} strokeWidth={2.5} aria-hidden="true" />
                                                            </span>
                                                        </button>
                                                    )}
                                                </li>
                                            );
                                        })}

                                        {/* Add more: one "+" tile. The phone's own picker offers camera or library. */}
                                        {canEdit && room > 0 && (
                                            <li className="shrink-0 snap-start">
                                                <input
                                                    ref={addInputRef}
                                                    type="file"
                                                    accept="image/*"
                                                    multiple
                                                    tabIndex={-1}
                                                    aria-hidden="true"
                                                    className="sr-only"
                                                    onChange={(e) => {
                                                        const files = Array.from(e.currentTarget.files ?? []);
                                                        e.currentTarget.value = "";
                                                        if (files.length) void addPhotos(files);
                                                    }}
                                                />
                                                <button
                                                    type="button"
                                                    onClick={() => addInputRef.current?.click()}
                                                    disabled={busy}
                                                    aria-label={`Add receipt photo (${room} more allowed)`}
                                                    className={cn(
                                                        TILE,
                                                        "flex flex-col items-center justify-center gap-1 border border-dashed border-[hsl(var(--brand))]/40 bg-[hsl(var(--brand-light))]/50 text-[hsl(var(--brand))]",
                                                        "transition-[background-color,border-color,transform] duration-150 hover:border-[hsl(var(--brand))]/70 hover:bg-[hsl(var(--brand-light))] active:scale-[0.97]",
                                                        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]/30",
                                                        "disabled:cursor-not-allowed disabled:border-[hsl(var(--border))] disabled:bg-[hsl(var(--muted))] disabled:text-[hsl(var(--muted-foreground))] disabled:active:scale-100",
                                                    )}
                                                >
                                                    {preparing
                                                        ? <Loader2 size={20} className="animate-spin" aria-hidden="true" />
                                                        : <Plus size={22} strokeWidth={2.25} aria-hidden="true" />}
                                                    <span className="hidden text-[11px] font-semibold sm:block">Add photo</span>
                                                </button>
                                            </li>
                                        )}
                                    </ul>
                                )}

                                {/* Under the strip, full width: what is happening to the photos. */}
                                {photos.length > 0 && (preparing || reading || (readFailed && newCount > 0)) && (
                                    <div role="status" aria-live="polite" className="flex min-h-11 items-center justify-between gap-3 rounded-lg bg-[hsl(var(--muted))] px-3 py-2 text-[13px]">
                                        {readFailed && newCount > 0 && !reading && !preparing ? (
                                            <>
                                                <span className="text-[hsl(var(--warning-fg))]">
                                                    {newCount === 1 ? "That photo was" : "Those photos were"} not read. Try again, or type the figures in below.
                                                </span>
                                                <Button variant="outline" size="sm" onClick={() => void readPhotos(photos)} disabled={busy} className="h-9 shrink-0 bg-[hsl(var(--card))]">
                                                    <RotateCw size={14} aria-hidden="true" /> Try again
                                                </Button>
                                            </>
                                        ) : (
                                            <span className="flex items-center gap-2 text-[hsl(var(--foreground))]">
                                                <Loader2 size={14} className="shrink-0 animate-spin text-[hsl(var(--brand))]" aria-hidden="true" />
                                                {preparing
                                                    ? "Preparing photo…"
                                                    : `Reading ${photos.length === 1 ? "your receipt" : `${photos.length} photos`}. The figures fill in below.`}
                                            </span>
                                        )}
                                    </div>
                                )}

                                {warnings.length > 0 && (
                                    <div className="space-y-0.5 rounded-lg bg-[hsl(var(--warning-light))] px-3 py-2 text-xs text-[hsl(var(--warning-fg))]">
                                        {warnings.map((w) => <p key={w}>{w}</p>)}
                                    </div>
                                )}
                            </section>

                            {/* 2. Sales per clerk — the owner's Add daily sales fields. */}
                            <section aria-labelledby="sales-clerks" className="space-y-3 border-t border-[hsl(var(--border))] pt-5">
                                <div>
                                    <h3 id="sales-clerks" className="text-sm font-semibold">Sales per clerk</h3>
                                    <p className="mt-0.5 text-xs text-[hsl(var(--muted-foreground))]">
                                        Cash sales is the cash you picked up from the clerk (the safe drop).
                                    </p>
                                </div>

                                <div className={cn("hidden gap-3 text-xs font-medium text-[hsl(var(--muted-foreground))] sm:grid", gridCols)}>
                                    <span>Clerk <RequiredMark filled={clerkOk} /></span>
                                    <span>Cash sales <RequiredMark filled={tenderOk} /></span>
                                    <span>Card sales <RequiredMark filled={tenderOk} /></span>
                                    <span>Notes</span>
                                    <span className="text-right">Total</span>
                                    <span className="sr-only">Remove</span>
                                </div>

                                <ul className="space-y-3">
                                    {rows.map((row) => {
                                        const blank = isBlankRow(row);
                                        const rowTenderOk = blank || row.cash_sales.trim() !== "" || row.eftpos_sales.trim() !== "";
                                        const rowClerkOk = blank || row.operator_label.trim() !== "";
                                        const check = checkOf(row);
                                        const removeButton = (
                                            <Button
                                                type="button"
                                                variant="ghost"
                                                size="icon"
                                                className="h-11 w-11 shrink-0 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--danger-light))] hover:text-[hsl(var(--danger-fg))] sm:h-10 sm:w-10"
                                                aria-label={`Remove ${row.operator_label || "clerk"}`}
                                                onClick={() => removeRow(row.key)}
                                                disabled={!canEdit || (rows.length === 1 && blank)}
                                            >
                                                <X size={16} aria-hidden="true" />
                                            </Button>
                                        );

                                        return (
                                            <li
                                                key={row.key}
                                                className={cn(
                                                    "rounded-xl border p-3.5 sm:rounded-none sm:border-0 sm:p-0",
                                                    check.flagged ? "border-[hsl(var(--danger))]/40" : "border-[hsl(var(--border))]",
                                                )}
                                            >
                                                <div className={cn("grid grid-cols-2 items-start gap-x-3 gap-y-3", gridCols)}>
                                                    {/* Phone: name and remove share the first line. */}
                                                    <div className="col-span-2 flex items-end gap-2 sm:col-span-1 sm:block">
                                                        <div className="min-w-0 flex-1">
                                                            <Label htmlFor={`${row.key}-clerk`} className="flex items-center gap-1 sm:sr-only">
                                                                Clerk <RequiredMark filled={rowClerkOk} />
                                                            </Label>
                                                            <Input
                                                                id={`${row.key}-clerk`}
                                                                className="mt-1.5 font-medium sm:mt-0"
                                                                placeholder="Clerk name"
                                                                value={row.operator_label}
                                                                onChange={(e) => updateRow(row.key, "operator_label", e.target.value)}
                                                                disabled={!canEdit}
                                                            />
                                                        </div>
                                                        <div className="sm:hidden">{removeButton}</div>
                                                    </div>

                                                    <div>
                                                        <Label htmlFor={`${row.key}-cash`} className="flex items-center gap-1 sm:sr-only">
                                                            Cash sales <RequiredMark filled={rowTenderOk} />
                                                        </Label>
                                                        <div className="mt-1.5 sm:mt-0">
                                                            <MoneyField id={`${row.key}-cash`} value={row.cash_sales} onChange={(v) => updateRow(row.key, "cash_sales", v)} disabled={!canEdit} invalid={check.flagged} />
                                                        </div>
                                                    </div>

                                                    <div>
                                                        <Label htmlFor={`${row.key}-card`} className="flex items-center gap-1 sm:sr-only">
                                                            Card sales <RequiredMark filled={rowTenderOk} />
                                                        </Label>
                                                        <div className="mt-1.5 sm:mt-0">
                                                            <MoneyField id={`${row.key}-card`} value={row.eftpos_sales} onChange={(v) => updateRow(row.key, "eftpos_sales", v)} disabled={!canEdit} />
                                                        </div>
                                                    </div>

                                                    <div className="col-span-2 sm:col-span-1">
                                                        <Label htmlFor={`${row.key}-notes`} className="sm:sr-only">Notes</Label>
                                                        {/* Two lines on a phone so the written-for-you note reads in full; one line in the desktop grid. */}
                                                        <textarea
                                                            id={`${row.key}-notes`}
                                                            rows={2}
                                                            className="mt-1.5 block w-full resize-none rounded-lg border border-[hsl(var(--border))] bg-transparent px-3 py-2 text-base leading-snug transition-colors placeholder:text-[hsl(var(--muted-foreground))] focus-visible:border-[hsl(var(--brand))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]/20 disabled:cursor-not-allowed disabled:opacity-50 sm:mt-0 sm:h-10 sm:overflow-hidden sm:whitespace-nowrap md:text-sm sm:leading-6"
                                                            placeholder="Optional notes"
                                                            title={row.notes || undefined}
                                                            value={row.notes}
                                                            onChange={(e) => updateNote(row.key, e.target.value)}
                                                            disabled={!canEdit}
                                                            maxLength={1000}
                                                        />
                                                    </div>

                                                    <div className="col-span-2 flex items-baseline justify-between border-t border-[hsl(var(--border))] pt-2.5 sm:col-span-1 sm:block sm:h-10 sm:border-0 sm:pt-0 sm:text-right sm:leading-10">
                                                        <span className="text-xs text-[hsl(var(--muted-foreground))] sm:hidden">Total</span>
                                                        <span className={cn("text-base font-semibold tabular-nums sm:text-sm sm:font-medium", blank && "text-[hsl(var(--muted-foreground))]")}>
                                                            {blank ? "—" : formatCurrency(rowSum(row))}
                                                        </span>
                                                    </div>

                                                    <div className="hidden sm:flex sm:justify-end">{removeButton}</div>
                                                </div>

                                                {check.flagged && (
                                                    <p role="alert" className="mt-2.5 flex items-start gap-1.5 text-xs font-medium text-[hsl(var(--danger-fg))]">
                                                        <AlertTriangle size={13} className="mt-px shrink-0" aria-hidden="true" />
                                                        Mismatch warning for {row.operator_label.trim() || "this clerk"}: the safe drop is {(check.difference ?? 0) > 0 ? "short" : "over"} by {formatCurrency(Math.abs(check.difference ?? 0))} against POS cash. The owner will be told.
                                                    </p>
                                                )}
                                            </li>
                                        );
                                    })}
                                </ul>

                                <Button type="button" variant="outline" className="h-11 w-full sm:h-9 sm:w-auto" onClick={addRow} disabled={!canEdit}>
                                    <Plus size={16} aria-hidden="true" /> Add another clerk
                                </Button>
                            </section>
                        </>
                    )}
                </DialogBody>

                <DialogFooter className="flex-col border-t border-[hsl(var(--border))] pb-[max(0.875rem,env(safe-area-inset-bottom))] sm:flex-row sm:items-center sm:justify-between">
                    {/* Phone: total and Submit stay in reach while the clerks scroll above. */}
                    <div className="flex items-baseline justify-between gap-3 sm:block">
                        <div className="min-w-0 text-[13px] leading-snug sm:text-sm">
                            {canEdit && blocker ? (
                                <span className="text-[hsl(var(--warning-fg))]">{blocker}</span>
                            ) : canEdit && mismatched.length > 0 ? (
                                <span className="font-medium text-[hsl(var(--danger-fg))]">
                                    Mismatch for {mismatched.map((r) => r.operator_label.trim() || "a clerk").join(", ")}. You can still submit.
                                </span>
                            ) : (
                                <span className="text-[hsl(var(--muted-foreground))]">
                                    Total{activeRows.length > 1 ? ` · ${activeRows.length} clerks` : ""}
                                </span>
                            )}
                        </div>
                        <span className="shrink-0 text-xl font-bold tabular-nums tracking-tight sm:hidden">{formatCurrency(total)}</span>
                    </div>
                    <div className="flex flex-col-reverse gap-2.5 sm:flex-row sm:items-center sm:gap-3">
                        <span className="hidden text-xl font-bold tabular-nums tracking-tight sm:inline">{formatCurrency(total)}</span>
                        {/* Phone: the sheet's ✕ and swipe-down close it; the footer keeps one action.
                            Read-only, Close is the only action, so it stays. */}
                        <Button variant="outline" onClick={() => onOpenChange(false)} className={cn("h-11 w-full sm:inline-flex sm:h-10 sm:w-auto", canEdit && "hidden")}>
                            Close
                        </Button>
                        {canEdit && (
                            <Button onClick={() => submit.mutate()} loading={submit.isPending} disabled={!!blocker || busy} className="h-11 w-full sm:h-10 sm:w-auto">
                                {approval === "rejected" ? "Resubmit for approval" : data?.sale ? "Resubmit sales" : "Submit sales"}
                            </Button>
                        )}
                    </div>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
