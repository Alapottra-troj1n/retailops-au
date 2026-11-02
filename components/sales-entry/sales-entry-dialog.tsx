"use client";

import * as React from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2, Lock, Plus, ScanText, X } from "lucide-react";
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
import { formatWhen, salesTaskQueryKey, useSalesTask } from "./sales-entry-summary";

/* ============================================
   The person on the shift enters their sales.

   1. Photos are optional: take/upload docket photos and AI reads them
      (OpenRouter Claude Sonnet / Opus fallback), or type manually below.
   2. Sales per clerk: Clerk, Cash sales, Card sales, Notes.
   3. "Add another clerk" adds another clerk row, exactly like the Add Daily Sales dialog.
   ============================================ */

const MAX_PHOTOS = 4;

type Photo =
    | { key: string; kind: "saved"; path: string; url: string | null }
    | { key: string; kind: "new"; blob: Blob; url: string };

interface ClerkRow {
    key: string;
    shift_sale_id?: string;
    operator_label: string;
    cash_sales: string;
    eftpos_sales: string;
    notes: string;
}

function money(value: string): number {
    const n = Number(value);
    return value.trim() !== "" && Number.isFinite(n) ? n : 0;
}

function rowSum(row: ClerkRow): number {
    return Math.round((money(row.cash_sales) + money(row.eftpos_sales) + Number.EPSILON) * 100) / 100;
}

function isBlankRow(row: ClerkRow): boolean {
    return (
        !row.shift_sale_id &&
        row.cash_sales.trim() === "" &&
        row.eftpos_sales.trim() === "" &&
        row.notes.trim() === ""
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

    const [rows, setRows] = React.useState<ClerkRow[]>([
        { key: "clerk-0", operator_label: "Clerk 1", cash_sales: "", eftpos_sales: "", notes: "" },
    ]);
    const [photos, setPhotos] = React.useState<Photo[]>([]);
    const [warnings, setWarnings] = React.useState<string[]>([]);
    const [preparing, setPreparing] = React.useState(false);
    const [reading, setReading] = React.useState(false);

    // Seed rows and photos from saved data
    React.useEffect(() => {
        if (!open || !data) return;

        if (data.clerks && data.clerks.length > 0) {
            setRows(
                data.clerks.map((c, i) => ({
                    key: c.shift_sale_id || `clerk-${i}`,
                    shift_sale_id: c.shift_sale_id,
                    operator_label: c.operator_label || `Clerk ${i + 1}`,
                    cash_sales: c.cash_sales || "",
                    eftpos_sales: c.eftpos_sales || "",
                    notes: c.notes || "",
                })),
            );
        } else if (data.sale) {
            setRows([
                {
                    key: data.sale.shift_sale_id || "clerk-0",
                    shift_sale_id: data.sale.shift_sale_id,
                    operator_label: data.sale.operator_label || "Clerk 1",
                    cash_sales: data.sale.cash_sales !== null && data.sale.cash_sales !== undefined ? String(data.sale.cash_sales) : "",
                    eftpos_sales: data.sale.eftpos_sales !== null && data.sale.eftpos_sales !== undefined ? String(data.sale.eftpos_sales) : "",
                    notes: data.sale.notes || "",
                },
            ]);
        } else {
            setRows([
                {
                    key: "clerk-0",
                    operator_label: "Clerk 1",
                    cash_sales: "",
                    eftpos_sales: "",
                    notes: "",
                },
            ]);
        }

        const fromServer = data.image_photos?.length
            ? data.image_photos
            : (Array.isArray(data.sale?.image_paths) && data.sale.image_paths.length
                ? data.sale.image_paths
                : data.sale?.image_path ? [data.sale.image_path] : []
            ).map((path: string, i: number) => ({ path, url: data.image_urls?.[i] ?? null }));

        setPhotos(fromServer.map((p: { path: string; url: string | null }) => ({ key: p.path, kind: "saved" as const, path: p.path, url: p.url })));
        setWarnings([]);
    }, [open, data]);

    const canEdit = !!data?.can_edit;
    const newCount = photos.filter((p) => p.kind === "new").length;
    const room = MAX_PHOTOS - photos.length;

    const rowsInPlay = rows.filter((r) => !isBlankRow(r));
    const activeRows = rowsInPlay.length > 0 ? rowsInPlay : rows;
    const totalDaySales = activeRows.reduce((sum, r) => sum + rowSum(r), 0);

    const clerkOk = activeRows.length > 0 && activeRows.every((r) => r.operator_label.trim() !== "");
    const tenderOk = activeRows.length > 0 && activeRows.every((r) => r.cash_sales.trim() !== "" || r.eftpos_sales.trim() !== "");

    const blocker = (() => {
        if (newCount > 0) return `Read the new photo${newCount === 1 ? "" : "s"} before submitting.`;
        for (const r of activeRows) {
            if (!r.operator_label.trim()) return "Every clerk needs a name.";
            if (r.cash_sales.trim() === "" && r.eftpos_sales.trim() === "") {
                return `Enter cash, card, or both for ${r.operator_label.trim()}.`;
            }
        }
        return null;
    })();

    const addRow = () => {
        setRows((prev) => [
            ...prev,
            {
                key: `clerk-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                operator_label: `Clerk ${prev.length + 1}`,
                cash_sales: "",
                eftpos_sales: "",
                notes: "",
            },
        ]);
    };

    const removeRow = (key: string) => {
        setRows((prev) => {
            if (prev.length <= 1) {
                return [{
                    key: "clerk-0",
                    operator_label: "Clerk 1",
                    cash_sales: "",
                    eftpos_sales: "",
                    notes: "",
                }];
            }
            return prev.filter((r) => r.key !== key);
        });
    };

    const updateRow = (key: string, field: keyof ClerkRow, value: string) => {
        setRows((prev) => prev.map((r) => (r.key === key ? { ...r, [field]: value } : r)));
    };

    /** Add photos to the list */
    const addPhotos = async (files: File[]) => {
        if (room <= 0) {
            toast.error(`Up to ${MAX_PHOTOS} photos. Remove one to add another.`);
            return;
        }
        if (files.length > room) toast.warning(`Only ${room} more photo${room === 1 ? "" : "s"} can be added.`);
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

    /** Remove photo */
    const removePhoto = (key: string) => {
        setPhotos((current) => {
            const gone = current.find((p) => p.key === key);
            if (gone?.kind === "new") URL.revokeObjectURL(gone.url);
            return current.filter((p) => p.key !== key);
        });
    };

    /** Read photos with AI (OpenRouter Claude Sonnet / Opus) */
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
            const paths = result.image_paths?.length ? result.image_paths : [result.image_path];
            const ordered = [...kept, ...added];
            setPhotos(ordered.map((p, i) => ({ key: paths[i] ?? p.key, kind: "saved" as const, path: paths[i], url: p.url })));
            setWarnings(result.warnings ?? []);

            if (result.status !== "unreadable") {
                const operator = result.fields.operator_label?.value ? String(result.fields.operator_label.value) : "";
                const cash = result.fields.cash_sales?.value !== null && result.fields.cash_sales?.value !== undefined ? String(result.fields.cash_sales.value) : "";
                const eftpos = result.fields.eftpos_sales?.value !== null && result.fields.eftpos_sales?.value !== undefined ? String(result.fields.eftpos_sales.value) : "";
                const notes = result.fields.notes?.value ? String(result.fields.notes.value) : "";

                setRows((prev) => {
                    const first = prev[0] || { key: "clerk-0", operator_label: "", cash_sales: "", eftpos_sales: "", notes: "" };
                    const updatedFirst: ClerkRow = {
                        ...first,
                        operator_label: operator || first.operator_label || "Clerk 1",
                        cash_sales: cash || first.cash_sales,
                        eftpos_sales: eftpos || first.eftpos_sales,
                        notes: notes || first.notes,
                    };
                    return [updatedFirst, ...prev.slice(1)];
                });
                toast.success("Receipts read by AI — check the figures, then submit.");
            } else {
                toast.warning("The receipts could not be read. Enter the figures manually.");
            }
        } catch (err) {
            toast.error(err instanceof Error ? err.message : "The receipts could not be read.");
        } finally {
            setReading(false);
        }
    };

    const submit = useMutation({
        mutationFn: () => {
            const savedPaths = photos.flatMap((p) => (p.kind === "saved" ? [p.path] : []));
            const first = activeRows[0];

            return apiPut(`/shift/${shiftId}/checklist/${itemId}/sales`, {
                clerks: activeRows.map((r) => ({
                    shift_sale_id: r.shift_sale_id,
                    operator_label: r.operator_label.trim(),
                    cash_sales: r.cash_sales,
                    eftpos_sales: r.eftpos_sales,
                    notes: r.notes.trim() || null,
                })),
                operator_label: first.operator_label.trim(),
                cash_sales: first.cash_sales,
                eftpos_sales: first.eftpos_sales,
                notes: first.notes.trim() || null,
                image_path: savedPaths[0] ?? null,
                image_paths: savedPaths,
            });
        },
        onSuccess: () => {
            toast.success("Sales submitted. You can clock out once your other tasks are done.");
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
    const gridCols = "sm:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)_minmax(0,0.85fr)_minmax(0,1.15fr)_6.5rem_2.5rem]";

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent variant="sheet" className="sm:max-w-4xl" onOpenAutoFocus={(e) => e.preventDefault()}>
                <DialogHeader className="space-y-1 border-b border-[hsl(var(--border))] text-left pb-4">
                    <DialogTitle className="text-lg font-semibold tracking-tight">Enter sales</DialogTitle>
                    <DialogDescription className="text-sm text-[hsl(var(--muted-foreground))]">
                        {data?.sale ? (
                            <>
                                Submitted {formatWhen(data.sale.submitted_at)}
                                {data.entered_by_name && ` by ${data.entered_by_name}`}
                                {data.sale.edit_count > 0 && <> · edited {formatWhen(data.sale.updated_at)}</>}
                            </>
                        ) : (
                            taskText || "Enter sales figures per clerk, or upload docket photos to fill with AI."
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
                            {!canEdit && data.read_only_reason && (
                                <div className="flex items-center gap-2 rounded-lg bg-[hsl(var(--muted))] px-3 py-2.5 text-sm text-[hsl(var(--foreground))]">
                                    <Lock size={14} className="shrink-0 text-[hsl(var(--muted-foreground))]" aria-hidden="true" />
                                    {data.read_only_reason}
                                </div>
                            )}

                            {/* 1. Receipts (Optional) */}
                            <section className="space-y-3">
                                <div className="flex items-baseline justify-between gap-2">
                                    <h3 className="text-xs font-semibold text-[hsl(var(--foreground))]">
                                        Receipt photos <span className="font-normal text-[hsl(var(--muted-foreground))]">(optional)</span>
                                    </h3>
                                    {photos.length > 0 && (
                                        <span className="text-xs tabular-nums text-[hsl(var(--muted-foreground))]">
                                            {photos.length}/{MAX_PHOTOS} photos
                                        </span>
                                    )}
                                </div>
                                <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                    Photograph the docket and AI will read the sales figures, or enter the figures manually below.
                                </p>

                                {photos.length > 0 && (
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
                                                    <span className="absolute inset-x-1 bottom-1 rounded bg-[hsl(var(--warning-light))] px-1 py-0.5 text-center text-[10px] font-bold uppercase tracking-wider text-[hsl(var(--warning-fg))]">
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
                                )}

                                {canEdit && (
                                    <div className="flex flex-wrap items-center gap-2">
                                        {room > 0 && (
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
                                                    : { take: "Take photo", gallery: "Upload photo", choose: "Add receipt photo" }}
                                            />
                                        )}
                                        {newCount > 0 && (
                                            <Button onClick={() => void readPhotos()} loading={reading} disabled={busy && !reading} className="h-11 sm:h-9">
                                                {!reading && <ScanText size={16} aria-hidden="true" />}
                                                {reading ? "Reading with AI…" : photos.length > newCount ? `Read all ${photos.length} photos` : `Read ${newCount} photo${newCount === 1 ? "" : "s"}`}
                                            </Button>
                                        )}
                                    </div>
                                )}
                                {warnings.length > 0 && (
                                    <div className="space-y-0.5 rounded-lg bg-[hsl(var(--warning-light))] px-3 py-2 text-xs text-[hsl(var(--warning-fg))]">
                                        {warnings.map((w) => <p key={w}>{w}</p>)}
                                    </div>
                                )}
                            </section>

                            {/* 2. Sales per clerk — exactly identical to the Add Daily Sales dialog */}
                            <section className="space-y-4 border-t border-[hsl(var(--border))] pt-5">
                                <div>
                                    <h3 className="text-sm font-semibold text-[hsl(var(--foreground))]">Sales per clerk</h3>
                                    <p className="mt-0.5 text-xs text-[hsl(var(--muted-foreground))]">
                                        Enter cash, card, or both for each clerk.
                                    </p>
                                </div>

                                {/* Column headings on wide screens */}
                                <div className={cn("hidden gap-3 text-xs font-medium text-[hsl(var(--muted-foreground))] sm:grid", gridCols)}>
                                    <span>Clerk <RequiredMark filled={clerkOk} /></span>
                                    <span>Cash sales <RequiredMark filled={tenderOk} /></span>
                                    <span>Card sales <RequiredMark filled={tenderOk} /></span>
                                    <span>Notes</span>
                                    <span className="text-right">Total</span>
                                    <span className="sr-only">Remove</span>
                                </div>

                                <div className="space-y-3 sm:space-y-4">
                                    {rows.map((row) => {
                                        const rowTotal = rowSum(row);
                                        const blank = isBlankRow(row);
                                        const rowTenderOk = blank || row.cash_sales.trim() !== "" || row.eftpos_sales.trim() !== "";
                                        const rowClerkOk = blank || row.operator_label.trim() !== "";

                                        return (
                                            <div
                                                key={row.key}
                                                className={cn(
                                                    "grid grid-cols-2 items-start gap-3 rounded-xl border border-[hsl(var(--border))] p-3",
                                                    "sm:rounded-lg sm:border-0 sm:p-0",
                                                    gridCols,
                                                )}
                                            >
                                                <div className="col-span-2 sm:col-span-1">
                                                    <Label htmlFor={`${row.key}-clerk`} className="flex items-center gap-1 sm:sr-only">
                                                        Clerk <RequiredMark filled={rowClerkOk} />
                                                    </Label>
                                                    <Input
                                                        id={`${row.key}-clerk`}
                                                        className="mt-1.5 sm:mt-0"
                                                        placeholder="Clerk name"
                                                        value={row.operator_label}
                                                        onChange={(e) => updateRow(row.key, "operator_label", e.target.value)}
                                                        disabled={!canEdit}
                                                    />
                                                </div>

                                                <div>
                                                    <Label htmlFor={`${row.key}-cash`} className="flex items-center gap-1 sm:sr-only">
                                                        Cash sales <RequiredMark filled={rowTenderOk} />
                                                    </Label>
                                                    <Input
                                                        id={`${row.key}-cash`}
                                                        type="number"
                                                        inputMode="decimal"
                                                        step="0.01"
                                                        className="mt-1.5 sm:mt-0 tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                                                        placeholder="0.00"
                                                        value={row.cash_sales}
                                                        onChange={(e) => updateRow(row.key, "cash_sales", e.target.value)}
                                                        onWheel={(e) => e.currentTarget.blur()}
                                                        disabled={!canEdit}
                                                    />
                                                </div>

                                                <div>
                                                    <Label htmlFor={`${row.key}-card`} className="flex items-center gap-1 sm:sr-only">
                                                        Card sales <RequiredMark filled={rowTenderOk} />
                                                    </Label>
                                                    <Input
                                                        id={`${row.key}-card`}
                                                        type="number"
                                                        inputMode="decimal"
                                                        step="0.01"
                                                        className="mt-1.5 sm:mt-0 tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                                                        placeholder="0.00"
                                                        value={row.eftpos_sales}
                                                        onChange={(e) => updateRow(row.key, "eftpos_sales", e.target.value)}
                                                        onWheel={(e) => e.currentTarget.blur()}
                                                        disabled={!canEdit}
                                                    />
                                                </div>

                                                <div className="col-span-2 sm:col-span-1">
                                                    <Label htmlFor={`${row.key}-notes`} className="sm:sr-only">Notes</Label>
                                                    <Input
                                                        id={`${row.key}-notes`}
                                                        className="mt-1.5 sm:mt-0"
                                                        placeholder="Optional notes"
                                                        value={row.notes}
                                                        onChange={(e) => updateRow(row.key, "notes", e.target.value)}
                                                        disabled={!canEdit}
                                                    />
                                                </div>

                                                <div className="min-w-0 sm:flex sm:h-10 sm:flex-col sm:justify-center">
                                                    <span className="text-[10px] font-black uppercase tracking-widest text-[hsl(var(--muted-foreground))] sm:hidden">
                                                        Total
                                                    </span>
                                                    <span
                                                        className={cn(
                                                            "block text-sm font-medium tabular-nums sm:text-right",
                                                            blank && "text-[hsl(var(--muted-foreground))]",
                                                        )}
                                                    >
                                                        {blank ? "—" : formatCurrency(rowTotal)}
                                                    </span>
                                                </div>

                                                <div className="flex items-center justify-end sm:h-10">
                                                    <Button
                                                        type="button"
                                                        variant="ghost"
                                                        size="icon"
                                                        className="h-11 w-11 sm:h-9 sm:w-9 hover:bg-[hsl(var(--danger-light))] hover:text-[hsl(var(--danger-fg))] focus-visible:text-[hsl(var(--danger-fg))]"
                                                        aria-label={`Remove ${row.operator_label || "clerk"}`}
                                                        onClick={() => removeRow(row.key)}
                                                        disabled={!canEdit || (rows.length === 1 && blank)}
                                                    >
                                                        <X size={16} />
                                                    </Button>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>

                                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[hsl(var(--border))] pt-4">
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        className="h-11 sm:h-9"
                                        onClick={addRow}
                                        disabled={!canEdit}
                                    >
                                        <Plus size={14} /> Add another clerk
                                    </Button>
                                    {activeRows.length > 1 && (
                                        <div className="flex items-baseline gap-3">
                                            <span className="text-sm text-[hsl(var(--muted-foreground))]">
                                                Day total · {activeRows.length} clerks
                                            </span>
                                            <span className="text-xl font-bold tabular-nums tracking-tight">
                                                {formatCurrency(totalDaySales)}
                                            </span>
                                        </div>
                                    )}
                                </div>
                            </section>
                        </>
                    )}
                </DialogBody>

                <DialogFooter className="flex flex-col gap-2.5 border-t border-[hsl(var(--border))] pt-4 sm:flex-row sm:items-center sm:justify-between">
                    <div className="text-xs text-[hsl(var(--muted-foreground))]">
                        {canEdit && blocker && (
                            <span className="text-sm text-[hsl(var(--warning-fg))]">{blocker}</span>
                        )}
                    </div>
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
