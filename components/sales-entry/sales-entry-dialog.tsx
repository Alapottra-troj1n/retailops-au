"use client";

import * as React from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, Loader2, Lock, ScanText, X } from "lucide-react";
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
import { Input } from "@/components/ui";
import { PhotoCapture } from "@/components/ui/photo-capture";
import { downscale } from "@/components/sales/docket-upload";
import { apiPut } from "@/lib/api-client";
import { computeSalesVariance } from "@/lib/sales-entry";
import { cn } from "@/lib/utils";
import { formatWhen, salesTaskQueryKey, useSalesTask, type SaleRow } from "./sales-entry-summary";

/* ============================================
   The person on the shift enters their sales (migrations 051, 052).

   1. Add the receipt photos — the end-of-shift report and the safe-drop
      slip, together or apart, up to 4. The camera takes one per tap; the
      gallery takes several at once.
   2. Read them: all photos go to the AI in one call (Sonnet, Opus backup).
   3. Check the figures, correct anything misread, submit.

   Resubmitting — a wrong photo, a misread figure — is allowed until they
   clock out. A safe drop off by the owner's limit or more is shown here
   before they submit, and the owner is told when they do.
   Theme tokens only (DESIGN.md).
   ============================================ */

const MAX_PHOTOS = 4;

/**
 * One receipt photo in the editor. "saved" is already in storage (from a
 * submitted entry or an earlier read); "new" is shrunk on the phone and has not
 * been read yet. Either kind can be removed; a read covers both.
 */
type Photo =
    | { key: string; kind: "saved"; path: string; url: string | null }
    | { key: string; kind: "new"; blob: Blob; url: string };

const LABEL = "text-[10px] font-black uppercase tracking-[0.1em] text-[hsl(var(--muted-foreground))]";

/** The fields shown for checking. The rest of the AI's reading rides along unseen. */
const MONEY_FIELDS: Array<{ key: string; label: string; hint?: string }> = [
    { key: "cash_sales", label: "Cash sales", hint: "NETT SALES: CASH Sales amount" },
    { key: "eftpos_sales", label: "EFTPOS sales", hint: "NETT SALES: EFTPOS Sales amount" },
    { key: "nett_sales", label: "Nett sales" },
    { key: "opening_float", label: "Opening float" },
    { key: "safe_drop_total", label: "Safe drop (docket)", hint: "CASH RECONCILIATION: Less SAFE DROP" },
    { key: "safe_drop_slip_total", label: "Safe drop slip value", hint: "The small SAFE DROP slip: Value" },
    { key: "cash_in_drawer", label: "Cash in drawer" },
];

const TEXT_FIELDS: Array<{ key: string; label: string }> = [
    { key: "operator_label", label: "Clerk" },
    { key: "register_number", label: "Register" },
    { key: "shift_number", label: "Shift #" },
];

type Draft = Record<string, string>;

function toDraft(source: SaleRow | null | undefined): Draft {
    const out: Draft = {};
    if (!source) return out;
    for (const [k, v] of Object.entries(source)) {
        if (v === null || v === undefined) continue;
        if (typeof v === "object") continue;
        out[k] = String(v);
    }
    return out;
}

function num(v: string | undefined): number {
    const n = Number(v);
    return v === undefined || v === "" || !Number.isFinite(n) ? 0 : n;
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

    const [draft, setDraft] = React.useState<Draft>({});
    /** Every photo, in order: saved ones and new ones not read yet. */
    const [photos, setPhotos] = React.useState<Photo[]>([]);
    const [extraction, setExtraction] = React.useState<{ model: string | null; payload: unknown; confidence: Record<string, number> } | null>(null);
    const [suspect, setSuspect] = React.useState<string[]>([]);
    const [warnings, setWarnings] = React.useState<string[]>([]);
    const [preparing, setPreparing] = React.useState(false);
    const [reading, setReading] = React.useState(false);

    // Seed from the saved entry each time the dialog opens.
    React.useEffect(() => {
        if (!open || !data) return;
        const saved = data.sale;
        setDraft(toDraft(saved));
        const fromServer = data.image_photos?.length
            ? data.image_photos
            : (Array.isArray(saved?.image_paths) && saved.image_paths.length
                ? saved.image_paths
                : saved?.image_path ? [saved.image_path] : []
            ).map((path: string, i: number) => ({ path, url: data.image_urls?.[i] ?? null }));
        setPhotos(fromServer.map((p: { path: string; url: string | null }) => ({ key: p.path, kind: "saved" as const, path: p.path, url: p.url })));
        setExtraction(null);
        setSuspect([]);
        setWarnings([]);
    }, [open, data]);

    const canEdit = !!data?.can_edit;
    const threshold = data?.threshold ?? 2;
    const variance = computeSalesVariance(
        {
            cash_sales: num(draft.cash_sales),
            safe_drop_total: num(draft.safe_drop_total),
            safe_drop_slip_total: draft.safe_drop_slip_total ? num(draft.safe_drop_slip_total) : null,
        },
        threshold,
    );

    const newCount = photos.filter((p) => p.kind === "new").length;
    const room = MAX_PHOTOS - photos.length;

    /** Add photos to the end of the list; they are read with the rest on Read. */
    const addPhotos = async (files: File[]) => {
        if (room <= 0) {
            toast.error(`Up to ${MAX_PHOTOS} photos. Remove one to add another.`);
            return;
        }
        if (files.length > room) toast.warning(`Only ${room} more photo${room === 1 ? "" : "s"} can be added — the rest were left out.`);
        setPreparing(true);
        try {
            const shrunk = await Promise.all(files.slice(0, room).map(async (file): Promise<Photo> => {
                const blob = await downscale(file);
                return { key: `new-${Date.now()}-${Math.random().toString(36).slice(2)}`, kind: "new", blob, url: URL.createObjectURL(blob) };
            }));
            setPhotos((current) => [...current, ...shrunk].slice(0, MAX_PHOTOS));
        } catch (err) {
            toast.error(err instanceof Error ? err.message : "That photo could not be used.");
        } finally {
            setPreparing(false);
        }
    };

    /** Remove any photo. A saved one is deleted from storage when the entry is submitted. */
    const removePhoto = (key: string) => {
        setPhotos((current) => {
            const gone = current.find((p) => p.key === key);
            if (gone?.kind === "new") URL.revokeObjectURL(gone.url);
            return current.filter((p) => p.key !== key);
        });
    };

    /** Read every photo — the kept ones and the new ones — together. */
    const readPhotos = async () => {
        if (photos.length === 0) return;
        setReading(true);
        try {
            const body = new FormData();
            const kept = photos.filter((p): p is Extract<Photo, { kind: "saved" }> => p.kind === "saved");
            const added = photos.filter((p): p is Extract<Photo, { kind: "new" }> => p.kind === "new");
            kept.forEach((p) => body.append("keep_paths", p.path));
            added.forEach((p, i) => body.append("file", p.blob, `receipt-${i + 1}.jpg`));
            const res = await fetch(`/api/shift/${shiftId}/checklist/${itemId}/sales/extract`, {
                method: "POST",
                body,
                credentials: "include",
            });
            const payload = await res.json();
            if (!res.ok || !payload.success) throw new Error(payload.error || "The receipts could not be read.");

            const result = payload.data as {
                status: string; model: string | null; image_path: string; image_paths?: string[];
                warnings: string[]; suspectFields: string[];
                fields: Record<string, { value: string | number | null; confidence: number }>;
            };
            // The server returns kept paths first, then the new uploads in order.
            const paths = result.image_paths?.length ? result.image_paths : [result.image_path];
            const ordered = [...kept, ...added];
            setPhotos(ordered.map((p, i) => ({ key: paths[i] ?? p.key, kind: "saved" as const, path: paths[i], url: p.url })));
            setWarnings(result.warnings ?? []);
            setSuspect(result.suspectFields ?? []);

            if (result.status !== "unreadable") {
                const next: Draft = {};
                const confidence: Record<string, number> = {};
                for (const [k, f] of Object.entries(result.fields)) {
                    if (f.value !== null && f.value !== undefined) next[k] = String(f.value);
                    confidence[k] = f.confidence;
                }
                setDraft(next);
                setExtraction({ model: result.model, payload: result.fields, confidence });
                toast.success("Receipts read — check the figures, then submit.");
            } else {
                setExtraction(null);
                toast.warning("The receipts could not be read. Type the figures in.");
            }
        } catch (err) {
            toast.error(err instanceof Error ? err.message : "The receipts could not be read.");
        } finally {
            setReading(false);
        }
    };

    const submit = useMutation({
        mutationFn: () => apiPut(`/shift/${shiftId}/checklist/${itemId}/sales`, {
            ...draft,
            image_path: savedPaths[0] ?? null,
            image_paths: savedPaths,
            safe_drop_slip_total: draft.safe_drop_slip_total ?? null,
            extraction_model: extraction?.model ?? draft.extraction_model ?? null,
            extraction_payload: extraction?.payload ?? undefined,
            extraction_confidence: extraction?.confidence ?? undefined,
        }),
        onSuccess: () => {
            toast.success(variance.flagged
                ? "Sales submitted. The safe drop does not match — the owner has been told."
                : "Sales submitted. You can clock out once your other tasks are done.");
            queryClient.invalidateQueries({ queryKey: salesTaskQueryKey(shiftId, itemId) });
            onSaved?.();
            onOpenChange(false);
        },
        onError: (err: Error) => toast.error(err?.message || "Could not submit sales."),
    });

    const missing = ["cash_sales", "eftpos_sales", "safe_drop_total"].filter((k) => draft[k] === undefined || draft[k] === "");
    const savedPaths = photos.flatMap((p) => (p.kind === "saved" ? [p.path] : []));
    const busy = submit.isPending || reading || preparing;
    const blocker = photos.length === 0
        ? "Add at least one receipt photo."
        : newCount > 0
            ? `Read the new photo${newCount === 1 ? "" : "s"} before submitting.`
            : missing.length
                ? "Cash sales, EFTPOS sales and the safe drop are needed."
                : null;

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            {/* No auto-focus on open: it drew a focus ring on the first option,
                which read as a second selection, and opened the phone keyboard. */}
            <DialogContent variant="sheet" className="sm:max-w-lg" onOpenAutoFocus={(e) => e.preventDefault()}>
                <DialogHeader className="space-y-1 border-b border-[hsl(var(--border))] text-left">
                    <DialogTitle className="text-lg font-semibold tracking-tight">Enter sales</DialogTitle>
                    <DialogDescription className="text-sm text-[hsl(var(--muted-foreground))]">
                        {data?.sale
                            ? <>Submitted {formatWhen(data.sale.submitted_at)}{data.sale.edit_count > 0 && <> · edited {formatWhen(data.sale.updated_at)}</>}</>
                            : taskText || "Photograph your receipts, check the figures, then submit."}
                    </DialogDescription>
                </DialogHeader>

                <DialogBody className="space-y-6 py-5">
                    {isLoading || !data ? (
                        <div className="flex items-center justify-center py-12 text-[hsl(var(--brand))]">
                            <Loader2 className="animate-spin" aria-label="Loading" />
                        </div>
                    ) : (
                        <>
                            {!canEdit && data.read_only_reason && (
                                <div className="flex items-center gap-2 rounded-lg bg-[hsl(var(--muted))] px-3 py-2.5 text-sm text-[hsl(var(--foreground))]">
                                    <Lock size={14} className="shrink-0 text-[hsl(var(--muted-foreground))]" aria-hidden="true" /> {data.read_only_reason}
                                </div>
                            )}

                            {/* 1. Receipts */}
                            <section className="space-y-3">
                                <div className="flex items-baseline justify-between gap-2">
                                    <h3 className={LABEL}>Receipts</h3>
                                    <span className="text-[11px] tabular-nums text-[hsl(var(--muted-foreground))]">
                                        {photos.length}/{MAX_PHOTOS} photos
                                    </span>
                                </div>

                                {photos.length > 0 ? (
                                    <ul className="grid grid-cols-4 gap-2">
                                        {photos.map((p, i) => (
                                            <li key={p.key} className="relative">
                                                {p.url ? (
                                                    <a href={p.url} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-lg border border-[hsl(var(--border))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--brand))]/20">
                                                        {/* eslint-disable-next-line @next/next/no-img-element */}
                                                        <img src={p.url} alt={`Receipt photo ${i + 1}`} className="aspect-[3/4] w-full object-cover" />
                                                    </a>
                                                ) : (
                                                    <div className="flex aspect-[3/4] w-full items-center justify-center rounded-lg border border-dashed border-[hsl(var(--border))] px-1 text-center text-[10px] text-[hsl(var(--muted-foreground))]">
                                                        Photo removed after 30 days
                                                    </div>
                                                )}
                                                {p.kind === "new" && (
                                                    <span className="absolute inset-x-1 bottom-1 rounded bg-[hsl(var(--warning-light))] px-1 py-0.5 text-center text-[9px] font-bold uppercase tracking-wider text-[hsl(var(--warning-fg))]">
                                                        Not read
                                                    </span>
                                                )}
                                                {canEdit && (
                                                    <button
                                                        type="button"
                                                        onClick={() => removePhoto(p.key)}
                                                        disabled={busy}
                                                        aria-label={`Remove photo ${i + 1}`}
                                                        className="absolute -right-2 -top-2 flex h-7 w-7 items-center justify-center rounded-full border border-[hsl(var(--border))] bg-[hsl(var(--card))] text-[hsl(var(--foreground))] shadow-sm transition-colors hover:border-[hsl(var(--danger))]/40 hover:text-[hsl(var(--danger-fg))] disabled:opacity-50"
                                                    >
                                                        <X size={14} aria-hidden="true" />
                                                    </button>
                                                )}
                                            </li>
                                        ))}
                                    </ul>
                                ) : (
                                    <p className="rounded-lg border border-dashed border-[hsl(var(--border))] px-3 py-4 text-center text-sm text-[hsl(var(--muted-foreground))]">
                                        Photograph the end-of-shift report and the safe-drop slip — together or one each.
                                    </p>
                                )}

                                {canEdit && (
                                    <div className="flex flex-wrap items-center gap-2">
                                        {room > 0 ? (
                                            <PhotoCapture
                                                size="md"
                                                label="receipt"
                                                multiple
                                                busy={preparing}
                                                busyLabel="Preparing photos…"
                                                disabled={reading || submit.isPending}
                                                onFiles={(files) => void addPhotos(files)}
                                                labels={photos.length > 0
                                                    ? { take: "Take another", gallery: "Add more", choose: "Add more photos" }
                                                    : undefined}
                                            />
                                        ) : (
                                            <p className="text-xs text-[hsl(var(--muted-foreground))]">That is the limit of {MAX_PHOTOS}. Remove one to add another.</p>
                                        )}
                                        {newCount > 0 && (
                                            <Button onClick={() => void readPhotos()} loading={reading} disabled={busy && !reading} className="h-11 sm:h-9">
                                                {!reading && <ScanText size={16} aria-hidden="true" />}
                                                {reading ? "Reading…" : photos.length > newCount ? `Read all ${photos.length} photos` : `Read ${newCount} photo${newCount === 1 ? "" : "s"}`}
                                            </Button>
                                        )}
                                    </div>
                                )}
                                {canEdit && photos.length > 0 && (
                                    <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                        Tap ✕ to remove a photo. Removed photos are deleted when you submit.
                                    </p>
                                )}
                                {warnings.length > 0 && (
                                    <div className="space-y-0.5 rounded-lg bg-[hsl(var(--warning-light))] px-3 py-2 text-xs text-[hsl(var(--warning-fg))]">
                                        {warnings.map((w) => <p key={w}>{w}</p>)}
                                    </div>
                                )}
                            </section>

                            {/* 2. Figures */}
                            <section className="space-y-3">
                                <h3 className={LABEL}>Figures</h3>
                                <div className="grid grid-cols-3 gap-2">
                                    {TEXT_FIELDS.map((f) => (
                                        <FieldInput
                                            key={f.key}
                                            label={f.label}
                                            value={draft[f.key] ?? ""}
                                            disabled={!canEdit}
                                            onChange={(v) => setDraft((d) => ({ ...d, [f.key]: v }))}
                                        />
                                    ))}
                                </div>
                                <div className="grid grid-cols-2 gap-2">
                                    {MONEY_FIELDS.map((f) => (
                                        <FieldInput
                                            key={f.key}
                                            label={f.label}
                                            hint={f.hint}
                                            money
                                            value={draft[f.key] ?? ""}
                                            disabled={!canEdit}
                                            suspect={suspect.includes(f.key)}
                                            required={["cash_sales", "eftpos_sales", "safe_drop_total"].includes(f.key)}
                                            onChange={(v) => setDraft((d) => ({ ...d, [f.key]: v }))}
                                        />
                                    ))}
                                </div>
                            </section>

                            {/* 3. The safe-drop check, live */}
                            <section
                                aria-live="polite"
                                className={cn(
                                    "flex items-start gap-2.5 rounded-xl px-3.5 py-3 text-sm",
                                    variance.flagged
                                        ? "bg-[hsl(var(--danger-light))] text-[hsl(var(--danger-fg))]"
                                        : "bg-[hsl(var(--success-light))] text-[hsl(var(--success-fg))]",
                                )}
                            >
                                {variance.flagged
                                    ? <AlertTriangle size={18} className="mt-0.5 shrink-0" aria-hidden="true" />
                                    : <CheckCircle2 size={18} className="mt-0.5 shrink-0" aria-hidden="true" />}
                                <div className="space-y-0.5">
                                    <p className="font-semibold tabular-nums">
                                        Left in drawer above float: ${variance.drawer_variance.toFixed(2)}
                                    </p>
                                    {variance.flagged
                                        ? <>
                                            {variance.reasons.map((r) => <p key={r} className="text-xs">{r}</p>)}
                                            <p className="text-xs font-medium">The owner is notified when you submit.</p>
                                        </>
                                        : <p className="text-xs">Within ${threshold.toFixed(2)} — no mismatch.</p>}
                                </div>
                            </section>
                        </>
                    )}
                </DialogBody>

                <DialogFooter className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-end sm:gap-3">
                    {canEdit && blocker && (
                        <p className="text-xs text-[hsl(var(--muted-foreground))] sm:mr-auto">{blocker}</p>
                    )}
                    <div className="flex flex-col-reverse gap-2.5 sm:flex-row sm:gap-3">
                        <Button variant="outline" onClick={() => onOpenChange(false)} className="h-11 w-full sm:h-10 sm:w-auto">
                            Close
                        </Button>
                        {canEdit && (
                            <Button
                                onClick={() => submit.mutate()}
                                loading={submit.isPending}
                                disabled={!!blocker || busy}
                                className="h-11 w-full sm:h-10 sm:w-auto"
                            >
                                {data?.sale ? "Resubmit sales" : "Submit sales"}
                            </Button>
                        )}
                    </div>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

function FieldInput({
    label,
    hint,
    value,
    onChange,
    disabled,
    money,
    suspect,
    required,
}: {
    label: string;
    hint?: string;
    value: string;
    onChange: (v: string) => void;
    disabled?: boolean;
    money?: boolean;
    suspect?: boolean;
    required?: boolean;
}) {
    const id = React.useId();
    return (
        <div className="space-y-1" title={hint}>
            <label htmlFor={id} className="flex items-center gap-1 text-xs font-medium text-[hsl(var(--foreground))]">
                {label}
                {required && <span className="text-[hsl(var(--danger))]" aria-hidden="true">*</span>}
                {suspect && <span className="ml-auto text-[10px] font-semibold text-[hsl(var(--warning-fg))]">Check</span>}
            </label>
            <Input
                id={id}
                value={value}
                inputMode={money ? "decimal" : undefined}
                disabled={disabled}
                required={required}
                aria-invalid={suspect || undefined}
                onChange={(e) => onChange(e.target.value)}
                className={cn("tabular-nums", suspect && "border-[hsl(var(--warning))] bg-[hsl(var(--warning-light))]")}
            />
        </div>
    );
}
