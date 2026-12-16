"use client";

import * as React from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, Clock, Loader2, Lock, Plus, Receipt, RotateCw, Sparkles, UploadCloud, X } from "lucide-react";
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
import { ConfirmationModal } from "@/components/ui/confirmation-modal";
import { PhotoViewer } from "@/components/ui/photo-viewer";
import { useConfirm } from "@/components/ui/use-confirm";
import { downscale } from "@/components/sales/docket-upload";
import { apiPut } from "@/lib/api-client";
import { cn, formatCurrency } from "@/lib/utils";
import { SALES_DEFAULT_CLERKS, autoSafeDropNote, checkClerkSafeDrop, clerkRowsFromReading, mergeReadClerks } from "@/lib/sales-entry";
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
    | { key: string; kind: "saved"; path: string; url: string | null; locked?: boolean }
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
    /** Approved by the owner (or closed after clock-out): shown, never changed or resubmitted. */
    locked: boolean;
    /** This clerk's own decision, once submitted. */
    approval?: "pending" | "approved" | "rejected";
    rejection_reason?: string | null;
    /** When the row was last saved (the owner's edit is refused if it changed since). */
    updated_at?: string | null;
}

function moneyOrNull(value: string): number | null {
    const n = Number(value);
    return value.trim() !== "" && Number.isFinite(n) ? n : null;
}

function rowSum(row: ClerkRow): number {
    return Math.round(((moneyOrNull(row.cash_sales) ?? 0) + (moneyOrNull(row.eftpos_sales) ?? 0) + Number.EPSILON) * 100) / 100;
}

/** What a saved clerk looked like when the form opened, to tell a change from a resend. */
function fingerprint(r: ClerkRow): string {
    return JSON.stringify([r.operator_label.trim(), r.cash_sales.trim(), r.eftpos_sales.trim(), r.notes.trim(), r.pos_cash.trim()]);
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
    return { key, operator_label: `Clerk ${index + 1}`, cash_sales: "", eftpos_sales: "", notes: "", pos_cash: "", noteAuto: true, locked: false };
}

type ExtractField = { value: string | number | null; confidence: number };
interface ExtractResult {
    status: string;
    image_path: string;
    image_paths?: string[];
    warnings: string[];
    fields: Record<string, ExtractField>;
    clerks?: Array<Record<string, ExtractField>>;
    /** Photos this reading covered: only the new ones. */
    read_count?: number;
}

/** What the photo panel shows while new photos go up and are read. */
type ReadStage = { stage: "uploading"; pct: number } | { stage: "reading" } | null;

/**
 * POST the new photos with real upload progress (fetch has none), so the
 * panel can say "Uploading 40%" and then "Reading" once the server has them.
 */
function postWithProgress(url: string, body: FormData, onUploaded: (pct: number) => void): Promise<{ status: number; json: unknown }> {
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", url);
        xhr.withCredentials = true;
        xhr.upload.onprogress = (e) => {
            if (e.lengthComputable) onUploaded(Math.min(100, Math.round((e.loaded / e.total) * 100)));
        };
        xhr.upload.onload = () => onUploaded(100);
        xhr.onload = () => {
            let json: unknown = null;
            try { json = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
            resolve({ status: xhr.status, json });
        };
        xhr.onerror = () => reject(new Error("The photo could not be sent. Check your connection and try again."));
        xhr.ontimeout = () => reject(new Error("Reading took too long. Try again, or type the figures in."));
        xhr.timeout = 90_000;
        xhr.send(body);
    });
}

/** Seconds since `from`, ticking once a second while `on`. */
function useElapsed(on: boolean): number {
    const [seconds, setSeconds] = React.useState(0);
    React.useEffect(() => {
        if (!on) { setSeconds(0); return; }
        const started = Date.now();
        const t = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
        return () => clearInterval(t);
    }, [on]);
    return seconds;
}

const APPROVAL_CHIP: Record<"pending" | "approved" | "rejected", { label: string; className: string; Icon: typeof Clock }> = {
    approved: { label: "Approved", className: "bg-[hsl(var(--success-light))] text-[hsl(var(--success-fg))]", Icon: CheckCircle2 },
    pending: { label: "Waiting for owner", className: "bg-[hsl(var(--warning-light))] text-[hsl(var(--warning-fg))]", Icon: Clock },
    rejected: { label: "Sent back", className: "bg-[hsl(var(--danger-light))] text-[hsl(var(--danger-fg))]", Icon: AlertTriangle },
};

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
    review = false,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    shiftId: string;
    itemId: string;
    taskText?: string;
    onSaved?: () => void;
    /**
     * The owner (or Sales Full access) editing a staff entry (2026-11-26):
     * every clerk and photo can change, clerks can be added or removed, and
     * the footer offers Save draft (nothing approved) and Save & approve.
     */
    review?: boolean;
}) {
    const queryClient = useQueryClient();
    const { data, isLoading } = useSalesTask(shiftId, itemId, open);

    const [rows, setRows] = React.useState<ClerkRow[]>([emptyRow(0)]);
    const [photos, setPhotos] = React.useState<Photo[]>([]);
    /** The photo whose ✕ was tapped, waiting for the user to confirm. */
    const [photoToRemove, setPhotoToRemove] = React.useState<{ key: string; index: number; saved: boolean } | null>(null);
    /** The photo open in the viewer, by key; Previous / Next walk the others. */
    const [viewingKey, setViewingKey] = React.useState<string | null>(null);
    const [warnings, setWarnings] = React.useState<string[]>([]);
    const [preparing, setPreparing] = React.useState(false);
    const [reading, setReading] = React.useState(false);
    const [readStage, setReadStage] = React.useState<ReadStage>(null);
    // Saved clerks and photos as they were when the form opened.
    const [initial, setInitial] = React.useState<{ rows: Record<string, string>; photos: string[] }>({ rows: {}, photos: [] });
    const elapsed = useElapsed(reading);
    const [readFailed, setReadFailed] = React.useState(false);
    const addInputRef = React.useRef<HTMLInputElement>(null);

    // Seed rows and photos from what is saved.
    React.useEffect(() => {
        if (!open || !data) return;

        // The owner's number of clerk rows (Settings → Sales Entry); blank ones are never submitted.
        const want = !review && data.can_edit && !data.only_rejected ? (data.default_clerks ?? SALES_DEFAULT_CLERKS) : 0;
        const pad = (list: ClerkRow[]) => {
            const out = [...list];
            while (out.length < want) out.push(emptyRow(out.length, `clerk-new-${out.length}`));
            return out.length > 0 ? out : [emptyRow(0)];
        };

        let seeded: ClerkRow[];
        if (data.clerks && data.clerks.length > 0) {
            seeded = pad(data.clerks.map((c, i) => {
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
                    // Each clerk is decided on its own: an approved one is final.
                    // The owner's edit opens every clerk, approved ones included.
                    locked: review ? false : !(c.can_edit ?? data.can_edit),
                    approval: c.approval_status,
                    rejection_reason: c.rejection_reason ?? null,
                    updated_at: c.updated_at ?? null,
                };
            }));
        } else {
            seeded = pad([]);
        }
        setRows(seeded);

        const fromServer = data.image_photos?.length
            ? data.image_photos
            : (Array.isArray(data.sale?.image_paths) && data.sale.image_paths.length
                ? data.sale.image_paths
                : data.sale?.image_path ? [data.sale.image_path] : []
            ).map((path: string, i: number) => ({ path, url: data.image_urls?.[i] ?? null }));

        setPhotos(fromServer.map((p: { path: string; url: string | null; locked?: boolean }) => ({ key: p.path, kind: "saved" as const, path: p.path, url: p.url, locked: !review && !!p.locked })));
        // What was saved when the form opened: a change is measured against this.
        setInitial({
            rows: Object.fromEntries(seeded.filter((r) => r.shift_sale_id).map((r) => [r.shift_sale_id as string, fingerprint(r)])),
            photos: fromServer.map((p: { path: string }) => p.path),
        });
        setWarnings([]);
        setReadFailed(false);
    }, [open, data, review]);


    const canEdit = review ? !!data?.can_review : !!data?.can_edit;
    const threshold = data?.threshold ?? 2;
    const newCount = photos.filter((p) => p.kind === "new").length;
    const room = MAX_PHOTOS - photos.length;

    const canAdd = canEdit && (review || !data?.only_rejected);
    const rowsInPlay = rows.filter((r) => !isBlankRow(r));
    // What a submit sends: the clerks still open. Approved clerks are shown, never resent.
    const activeRows = rowsInPlay.filter((r) => !r.locked);
    const total = rowsInPlay.reduce((sum, r) => sum + rowSum(r), 0);
    const approvedCount = rows.filter((r) => r.approval === "approved").length;
    const isChanged = (r: ClerkRow) => !r.shift_sale_id || initial.rows[r.shift_sale_id] !== fingerprint(r);
    // What this submit actually sends to the owner: new or changed clerks, and any sent back.
    const toSubmit = activeRows.filter((r) => isChanged(r) || r.approval === "rejected");
    const savedPaths = photos.flatMap((p) => (p.kind === "saved" ? [p.path] : []));
    const removedSaved = Object.keys(initial.rows).filter((id) => !rows.some((r) => r.shift_sale_id === id));
    const photosChanged = savedPaths.length !== initial.photos.length || savedPaths.some((p) => !initial.photos.includes(p));

    const dirty = (review ? activeRows.some(isChanged) : toSubmit.length > 0) || removedSaved.length > 0 || photosChanged;
    // The owner's edit: clerks not yet approved (Save draft leaves them waiting).
    const undecided = rowsInPlay.filter((r) => r.approval !== "approved");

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
        if (activeRows.length === 0) return "Enter a clerk's sales to submit.";
        // The owner may approve unchanged figures; only the employee needs a change.
        if (!review && !dirty) return "Nothing has changed. Edit a clerk or add the next one.";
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

    const [confirm, confirmDialog] = useConfirm();
    /** Asks first when the clerk has figures or is already saved; a blank row just goes. */
    const askRemoveRow = async (row: ClerkRow) => {
        if (!isBlankRow(row)) {
            const name = row.operator_label.trim() || "this clerk";
            const ok = await confirm({
                title: `Remove ${name}?`,
                description: row.shift_sale_id
                    ? "Their saved sales are deleted when you save or submit."
                    : "The figures typed for them are cleared.",
                confirmLabel: "Remove clerk",
            });
            if (!ok) return;
        }
        removeRow(row.key);
    };
    const removeRow = (key: string) => {
        setRows((prev) => {
            if (prev.find((r) => r.key === key)?.locked) return prev;
            return prev.length <= 1 ? [emptyRow(0)] : prev.filter((r) => r.key !== key);
        });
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
     * Read the NEW photos with AI (OpenRouter Claude Sonnet, Opus backup). Runs
     * by itself straight after photos are added. Photos already read are never
     * sent again (they were paid for once); the new reading is merged into the
     * rows on screen: a clerk with the same name is completed, otherwise the
     * next blank row is filled, else a row is added. Approved rows are untouched.
     */
    const readPhotos = async (list: Photo[]) => {
        if (!list.some((p) => p.kind === "new")) return;
        setReading(true);
        setReadFailed(false);
        setReadStage({ stage: "uploading", pct: 0 });
        try {
            const body = new FormData();
            const kept = list.filter((p): p is Extract<Photo, { kind: "saved" }> => p.kind === "saved");
            const added = list.filter((p): p is Extract<Photo, { kind: "new" }> => p.kind === "new");
            kept.forEach((p) => body.append("keep_paths", p.path));
            added.forEach((p, i) => body.append("file", p.blob, `receipt-${i + 1}.jpg`));
            const res = await postWithProgress(`/api/shift/${shiftId}/checklist/${itemId}/sales/extract`, body, (pct) => {
                setReadStage(pct >= 100 ? { stage: "reading" } : { stage: "uploading", pct });
            });
            const payload = res.json as { success?: boolean; error?: string; data?: ExtractResult } | null;
            if (res.status >= 400 || !payload?.success || !payload.data) throw new Error(payload?.error || "The receipts could not be read.");

            const result = payload.data;
            const paths = result.image_paths?.length ? result.image_paths : [result.image_path];
            const ordered = [...kept, ...added];
            setPhotos(ordered.map((p, i) => ({
                key: paths[i] ?? p.key,
                kind: "saved" as const,
                path: paths[i],
                url: p.url,
                locked: p.kind === "saved" ? p.locked : false,
            })));
            setWarnings(result.warnings ?? []);

            const read = result.status === "unreadable" ? [] : clerkRowsFromReading(result.clerks, result.fields);
            if (read.length > 0) {
                setRows((prev) => mergeReadClerks(prev, read, (i) => emptyRow(i, `clerk-ai-${i}-${Date.now()}`)));
                toast.success(read.length > 1 ? `${read.length} clerks read. Check the figures, then submit.` : "Receipt read. Check the figures, then submit.");
            } else {
                toast.warning("The receipts could not be read. Type the figures in below.");
            }
        } catch (err) {
            setReadFailed(true);
            toast.error(err instanceof Error ? err.message : "The receipts could not be read.");
        } finally {
            setReading(false);
            setReadStage(null);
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
            if (gone?.kind === "saved" && gone.locked) return current;
            if (gone?.kind === "new") URL.revokeObjectURL(gone.url);
            const rest = current.filter((p) => p.key !== key);
            if (!rest.some((p) => p.kind === "new")) setReadFailed(false);
            return rest;
        });
    };

    const refreshSales = () => {
        queryClient.invalidateQueries({ queryKey: salesTaskQueryKey(shiftId, itemId) });
        queryClient.invalidateQueries({ queryKey: ["sales-approvals"] });
        queryClient.invalidateQueries({ queryKey: ["sales-shifts"] });
        queryClient.invalidateQueries({ queryKey: ["sales-summary"] });
        queryClient.invalidateQueries({ queryKey: ["sales"] });
    };

    /**
     * The owner's save. Draft keeps the changes and approves nothing, and the
     * form stays open (fix Clerk 1, save, fix Clerk 2, then approve both).
     * Approve saves and approves every clerk shown, then closes.
     */
    const reviewSave = useMutation({
        mutationFn: (approve: boolean) => apiPut<{ status: "approved" | "draft"; changed: number; approved: number }>(
            `/shift/${shiftId}/checklist/${itemId}/sales/review`,
            {
                approve,
                loaded_ids: Object.keys(initial.rows),
                image_paths: photos.flatMap((p) => (p.kind === "saved" ? [p.path] : [])),
                clerks: rowsInPlay.map((r) => ({
                    shift_sale_id: r.shift_sale_id,
                    updated_at: r.shift_sale_id ? (r.updated_at ?? null) : undefined,
                    operator_label: r.operator_label.trim(),
                    safe_drop_total: r.cash_sales,
                    pos_cash_sales: r.pos_cash,
                    eftpos_sales: r.eftpos_sales,
                    notes: r.notes.trim() || null,
                })),
            },
        ),
        onSuccess: (result, approve) => {
            refreshSales();
            onSaved?.();
            if (approve) {
                toast.success("Saved and approved. It now counts in your totals.");
                onOpenChange(false);
            } else {
                toast.success("Draft saved. Nothing is approved yet. Edit the next clerk, then Save & approve.");
            }
        },
        onError: (err: Error) => toast.error(err?.message || "Could not save."),
    });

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
            return apiPut<{ progress?: { missing: number; done: boolean } }>(`/shift/${shiftId}/checklist/${itemId}/sales`, {
                clerks,
                ...clerks[0],
                image_path: savedPaths[0] ?? null,
                image_paths: savedPaths,
            });
        },
        onSuccess: (result) => {
            const names = toSubmit.map((r) => r.operator_label.trim()).filter(Boolean).join(", ");
            const missing = result?.progress?.missing ?? 0;
            toast.success(names
                ? `${names} sent for the owner's approval.${missing > 0 ? ` Enter ${missing === 1 ? "1 more clerk" : `${missing} more clerks`} before you clock out.` : " You can clock out."}`
                : "Changes saved.");
            queryClient.invalidateQueries({ queryKey: salesTaskQueryKey(shiftId, itemId) });
            queryClient.invalidateQueries({ queryKey: ["sales-shifts"] });
            queryClient.invalidateQueries({ queryKey: ["sales-summary"] });
            queryClient.invalidateQueries({ queryKey: ["sales"] });
            onSaved?.();
            onOpenChange(false);
        },
        onError: (err: Error) => toast.error(err?.message || "Could not submit sales."),
    });

    const busy = submit.isPending || reviewSave.isPending || reading || preparing;
    // The owner's edit: leaving with unsaved changes asks first.
    const [confirmClose, setConfirmClose] = React.useState(false);
    const requestClose = (next: boolean) => {
        if (!next && review && dirty && !reviewSave.isPending) { setConfirmClose(true); return; }
        onOpenChange(next);
    };
    // Clerk | Cash sales | Card sales | Notes | Total | remove — the owner form's grid.
    const gridCols = "sm:grid-cols-[minmax(0,1.15fr)_minmax(0,0.8fr)_minmax(0,0.8fr)_minmax(0,1.25fr)_6rem_2.75rem]";
    const approval = data?.approval?.status;

    return (
        <Dialog open={open} onOpenChange={requestClose}>
            <DialogContent variant="sheet" className="sm:max-w-4xl" onOpenAutoFocus={(e) => e.preventDefault()}>
                <DialogHeader className="space-y-1 border-b border-[hsl(var(--border))] pb-4 text-left">
                    <DialogTitle className="text-lg font-semibold tracking-tight">{review ? "Edit sales" : "Enter sales"}</DialogTitle>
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
                            {review && (
                                <div className="space-y-1 rounded-lg bg-[hsl(var(--muted))] px-3.5 py-3 text-sm">
                                    <p className="font-medium text-[hsl(var(--foreground))]">
                                        You are editing {data.entered_by_name || "the employee"}&apos;s sales. Change any clerk, add or remove one, and add receipt photos.
                                    </p>
                                    <p className="text-[hsl(var(--muted-foreground))]">
                                        <span className="font-medium text-[hsl(var(--foreground))]">Save draft</span> keeps your changes without approving, so you can fix one clerk, save, then the next.{" "}
                                        <span className="font-medium text-[hsl(var(--foreground))]">Save &amp; approve</span> approves every clerk here and counts them in the totals.
                                    </p>
                                    {approval === "rejected" && data.approval?.rejection_reason && (
                                        <p className="text-[hsl(var(--danger-fg))]">Sent back: “{data.approval.rejection_reason}”</p>
                                    )}
                                </div>
                            )}
                            {!review && approval === "rejected" && (
                                <div role="alert" className="rounded-lg bg-[hsl(var(--danger-light))] px-3.5 py-3 text-sm text-[hsl(var(--danger-fg))]">
                                    <p className="font-semibold">The owner sent {(data.approval?.rejected ?? 1) > 1 ? "some clerks" : "a clerk"} back{data.approval?.decided_by_name ? ` (${data.approval.decided_by_name})` : ""}.</p>
                                    {data.approval?.rejection_reason && <p className="mt-0.5">“{data.approval.rejection_reason}”</p>}
                                    {canEdit && <p className="mt-1 text-xs">Fix the clerk marked “Sent back” and resubmit. It goes back to the owner.</p>}
                                </div>
                            )}
                            {!review && approval === "pending" && data.sale && (
                                <p className="rounded-lg bg-[hsl(var(--warning-light))] px-3.5 py-2.5 text-sm text-[hsl(var(--warning-fg))]">
                                    {(data.approval?.waiting ?? 1) > 1 ? `${data.approval?.waiting} clerks are` : "A clerk is"} waiting for the owner to approve.{canEdit ? " You can still correct them until you clock out." : ""}
                                </p>
                            )}
                            {!review && (data.progress?.missing ?? 0) > 0 && data.sale && canAdd && (
                                <p className="flex items-start gap-2 rounded-lg bg-[hsl(var(--warning-light))] px-3.5 py-2.5 text-sm text-[hsl(var(--warning-fg))]">
                                    <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
                                    <span>
                                        This shift has {data.progress?.needed} clerks. Enter {data.progress?.missing === 1 ? "1 more clerk" : `${data.progress?.missing} more clerks`} below before you clock out.
                                    </span>
                                </p>
                            )}
                            {!review && approvedCount > 0 && canAdd && (
                                <p className="flex items-start gap-2 rounded-lg bg-[hsl(var(--success-light))] px-3.5 py-2.5 text-sm text-[hsl(var(--success-fg))]">
                                    <CheckCircle2 size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
                                    <span>{approvedCount === 1 ? "One clerk is" : `${approvedCount} clerks are`} approved. Until you clock out you can still add the next clerk or change one — a changed clerk goes back to the owner.</span>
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
                                                            <button
                                                                type="button"
                                                                onClick={() => setViewingKey(p.key)}
                                                                aria-label={`View receipt photo ${i + 1}`}
                                                                className="block h-full w-full cursor-zoom-in focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[hsl(var(--ring))]/40"
                                                            >
                                                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                                                <img src={p.url} alt={`Receipt photo ${i + 1}`} className="h-full w-full object-cover" />
                                                            </button>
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

                                                    {p.kind === "saved" && p.locked && (
                                                        <span className="pointer-events-none absolute left-1 top-1 flex h-6 w-6 items-center justify-center rounded-full bg-[hsl(var(--foreground))]/70 text-white" title="Belongs to an approved clerk">
                                                            <Lock size={12} aria-label="Approved — kept" />
                                                        </span>
                                                    )}
                                                    {canEdit && !(p.kind === "saved" && p.locked) && (
                                                        <button
                                                            type="button"
                                                            onClick={() => setPhotoToRemove({ key: p.key, index: i + 1, saved: p.kind === "saved" })}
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
                                    <div role="status" aria-live="polite" className="flex min-h-11 items-center justify-between gap-3 rounded-lg border border-[hsl(var(--brand))]/20 bg-[hsl(var(--brand-light))]/50 px-3 py-2.5 text-[13px]">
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
                                            <ReadingProgress preparing={preparing} stage={readStage} elapsed={elapsed} newCount={newCount} />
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
                                                onClick={() => void askRemoveRow(row)}
                                                disabled={!canEdit || row.locked || (rows.length === 1 && blank)}
                                            >
                                                <X size={16} aria-hidden="true" />
                                            </Button>
                                        );

                                        return (
                                            <li
                                                key={row.key}
                                                className={cn(
                                                    "rounded-xl border p-3.5 sm:rounded-none sm:border-0 sm:p-0",
                                                    check.flagged && !row.locked ? "border-[hsl(var(--danger))]/40" : "border-[hsl(var(--border))]",
                                                    row.locked && "bg-[hsl(var(--muted))]/40 sm:-mx-2 sm:rounded-lg sm:px-2 sm:py-2",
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
                                                                disabled={!canEdit || row.locked}
                                                            />
                                                        </div>
                                                        <div className="sm:hidden">{removeButton}</div>
                                                    </div>

                                                    <div>
                                                        <Label htmlFor={`${row.key}-cash`} className="flex items-center gap-1 sm:sr-only">
                                                            Cash sales <RequiredMark filled={rowTenderOk} />
                                                        </Label>
                                                        <div className="mt-1.5 sm:mt-0">
                                                            <MoneyField id={`${row.key}-cash`} value={row.cash_sales} onChange={(v) => updateRow(row.key, "cash_sales", v)} disabled={!canEdit || row.locked} invalid={check.flagged} />
                                                        </div>
                                                    </div>

                                                    <div>
                                                        <Label htmlFor={`${row.key}-card`} className="flex items-center gap-1 sm:sr-only">
                                                            Card sales <RequiredMark filled={rowTenderOk} />
                                                        </Label>
                                                        <div className="mt-1.5 sm:mt-0">
                                                            <MoneyField id={`${row.key}-card`} value={row.eftpos_sales} onChange={(v) => updateRow(row.key, "eftpos_sales", v)} disabled={!canEdit || row.locked} />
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
                                                            disabled={!canEdit || row.locked}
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

                                                {row.approval && (() => {
                                                    const changedApproved = !review && row.approval === "approved" && !row.locked && isChanged(row);
                                                    const chip = changedApproved
                                                        ? { label: "Changed — goes back to the owner", className: APPROVAL_CHIP.pending.className, Icon: Clock }
                                                        : review && row.approval === "pending"
                                                            ? { ...APPROVAL_CHIP.pending, label: "Waiting for approval" }
                                                            : APPROVAL_CHIP[row.approval];
                                                    return (
                                                        <div className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                                                            <span className={cn("inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium", chip.className)}>
                                                                <chip.Icon size={12} aria-hidden="true" /> {chip.label}
                                                            </span>
                                                            {row.locked && row.approval === "approved" && (
                                                                <span className="text-xs text-[hsl(var(--muted-foreground))]">Locked — counted in the totals.</span>
                                                            )}
                                                            {row.approval === "rejected" && row.rejection_reason && (
                                                                <span className="text-xs text-[hsl(var(--danger-fg))]">“{row.rejection_reason}”</span>
                                                            )}
                                                            {review && isChanged(row) && (
                                                                <span className="text-xs font-medium text-[hsl(var(--warning-fg))]">Edited, not saved yet</span>
                                                            )}
                                                        </div>
                                                    );
                                                })()}
                                                {check.flagged && !row.locked && (
                                                    <p role="alert" className="mt-2.5 flex items-start gap-1.5 text-xs font-medium text-[hsl(var(--danger-fg))]">
                                                        <AlertTriangle size={13} className="mt-px shrink-0" aria-hidden="true" />
                                                        Mismatch warning for {row.operator_label.trim() || "this clerk"}: the safe drop is {(check.difference ?? 0) > 0 ? "short" : "over"} by {formatCurrency(Math.abs(check.difference ?? 0))} against POS cash.{review ? "" : " The owner will be told."}
                                                    </p>
                                                )}
                                            </li>
                                        );
                                    })}
                                </ul>

                                <Button type="button" variant="outline" className="h-11 w-full sm:h-9 sm:w-auto" onClick={addRow} disabled={!canAdd}>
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
                                    Mismatch for {mismatched.map((r) => r.operator_label.trim() || "a clerk").join(", ")}. You can still {review ? "save" : "submit"}.
                                </span>
                            ) : (
                                <span className="text-[hsl(var(--muted-foreground))]">
                                    Total{rowsInPlay.length > 1 ? ` · ${rowsInPlay.length} clerks` : ""}{review ? (dirty ? " · unsaved changes" : "") : toSubmit.length > 0 && toSubmit.length < rowsInPlay.length ? ` · sending ${toSubmit.length} to the owner` : ""}
                                </span>
                            )}
                        </div>
                        <span className="shrink-0 text-xl font-bold tabular-nums tracking-tight sm:hidden">{formatCurrency(total)}</span>
                    </div>
                    <div className="flex flex-col-reverse gap-2.5 sm:flex-row sm:items-center sm:gap-3">
                        <span className="hidden text-xl font-bold tabular-nums tracking-tight sm:inline">{formatCurrency(total)}</span>
                        {/* Phone: the sheet's ✕ and swipe-down close it; the footer keeps one action.
                            Read-only, Close is the only action, so it stays. */}
                        <Button variant="outline" onClick={() => requestClose(false)} className={cn("h-11 w-full sm:inline-flex sm:h-10 sm:w-auto", canEdit && "hidden")}>
                            Close
                        </Button>
                        {canEdit && review && (
                            <>
                                {undecided.length > 0 && (
                                    <Button
                                        variant="outline"
                                        onClick={() => reviewSave.mutate(false)}
                                        loading={reviewSave.isPending && reviewSave.variables === false}
                                        disabled={!!blocker || busy || !dirty}
                                        className="h-11 w-full sm:h-10 sm:w-auto"
                                    >
                                        Save draft
                                    </Button>
                                )}
                                <Button
                                    onClick={() => reviewSave.mutate(true)}
                                    loading={reviewSave.isPending && reviewSave.variables === true}
                                    disabled={!!blocker || busy || (undecided.length === 0 && !dirty)}
                                    className="h-11 w-full sm:h-10 sm:w-auto"
                                >
                                    {undecided.length === 0 ? "Save changes" : dirty ? "Save & approve" : undecided.length > 1 ? `Approve ${undecided.length} clerks` : "Approve"}
                                </Button>
                            </>
                        )}
                        {canEdit && !review && (
                            <Button onClick={() => submit.mutate()} loading={submit.isPending} disabled={!!blocker || busy} className="h-11 w-full sm:h-10 sm:w-auto">
                                {toSubmit.length === 1 && !toSubmit[0].shift_sale_id
                                    ? `Submit ${toSubmit[0].operator_label.trim() || "clerk"}`
                                    : toSubmit.length > 1 && toSubmit.every((r) => !r.shift_sale_id)
                                        ? `Submit ${toSubmit.length} clerks`
                                        : approval === "rejected" ? "Resubmit for approval" : data?.sale ? "Save changes" : "Submit sales"}
                            </Button>
                        )}
                    </div>
                </DialogFooter>
            </DialogContent>
            <ConfirmationModal
                isOpen={confirmClose}
                onClose={() => setConfirmClose(false)}
                onConfirm={() => { setConfirmClose(false); onOpenChange(false); }}
                variant="danger"
                title="Discard your changes?"
                description="You have changes that are not saved. Use Save draft to keep them without approving."
                confirmLabel="Discard"
            />
            {(() => {
                // Every photo that can still be shown (purged ones have no link).
                const viewable = photos.flatMap((p, i) => (p.url ? [{ key: p.key, src: p.url, label: `Receipt photo ${i + 1}` }] : []));
                const at = viewingKey ? viewable.findIndex((v) => v.key === viewingKey) : -1;
                return (
                    <PhotoViewer
                        photos={viewable}
                        openAt={at >= 0 ? at : null}
                        onClose={() => setViewingKey(null)}
                        title="Receipt photo"
                    />
                );
            })()}
            {confirmDialog}
            <ConfirmationModal
                isOpen={photoToRemove !== null}
                onClose={() => setPhotoToRemove(null)}
                onConfirm={() => {
                    if (photoToRemove) removePhoto(photoToRemove.key);
                    setPhotoToRemove(null);
                }}
                variant="danger"
                title={`Remove receipt photo ${photoToRemove?.index ?? ""}?`}
                description={
                    photoToRemove?.saved
                        ? "The photo is taken off this sales entry when you save. Figures already filled in stay as they are."
                        : "This photo has not been saved yet. Figures already filled in stay as they are."
                }
                confirmLabel="Remove photo"
            />
        </Dialog>
    );
}

/**
 * The reading panel: three honest steps, each shown as it happens.
 *   Preparing (the photo is shrunk on the phone) → Uploading n% (real
 *   progress) → Reading with AI (the server has it; seconds tick so a slow
 *   read never looks frozen, and after 20s it says so).
 */
function ReadingProgress({ preparing, stage, elapsed, newCount }: { preparing: boolean; stage: ReadStage; elapsed: number; newCount: number }) {
    const step = preparing ? 0 : stage?.stage === "uploading" ? 1 : 2;
    const steps = [
        { label: "Preparing", Icon: Receipt },
        { label: stage?.stage === "uploading" ? `Uploading ${stage.pct}%` : "Uploading", Icon: UploadCloud },
        { label: "Reading", Icon: Sparkles },
    ];
    const what = newCount === 1 ? "your new photo" : `${newCount} new photos`;
    return (
        <div className="w-full space-y-2">
            <ol className="flex items-center gap-1.5" aria-label="Progress">
                {steps.map((s, i) => (
                    <li key={s.label} className="flex min-w-0 flex-1 items-center gap-1.5">
                        <span className={cn(
                            "flex h-6 w-6 shrink-0 items-center justify-center rounded-full",
                            i < step ? "bg-[hsl(var(--brand))] text-white" : i === step ? "bg-[hsl(var(--brand))]/15 text-[hsl(var(--brand))]" : "bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))]",
                        )}>
                            {i < step ? <CheckCircle2 size={14} aria-hidden="true" /> : i === step ? <Loader2 size={13} className="animate-spin" aria-hidden="true" /> : <s.Icon size={13} aria-hidden="true" />}
                        </span>
                        <span className={cn("truncate text-xs", i === step ? "font-semibold text-[hsl(var(--foreground))]" : "text-[hsl(var(--muted-foreground))]")}>{s.label}</span>
                        {i < steps.length - 1 && <span className={cn("h-px flex-1", i < step ? "bg-[hsl(var(--brand))]/50" : "bg-[hsl(var(--border))]")} aria-hidden="true" />}
                    </li>
                ))}
            </ol>
            {stage?.stage === "uploading" && (
                <div className="h-1 overflow-hidden rounded-full bg-[hsl(var(--muted))]" aria-hidden="true">
                    <div className="h-full rounded-full bg-[hsl(var(--brand))] transition-[width] duration-200" style={{ width: `${stage.pct}%` }} />
                </div>
            )}
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
                {preparing
                    ? "Getting the photo ready…"
                    : step === 1
                        ? `Sending ${what}…`
                        : elapsed < 20
                            ? `Reading ${what}${elapsed > 2 ? ` · ${elapsed}s` : ""}. Photos already read are not read again. The figures fill in below.`
                            : `Still reading · ${elapsed}s. A blurry or long docket takes longer — you can also type the figures in.`}
            </p>
        </div>
    );
}
