"use client";

import * as React from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, Loader2, Lock, Receipt, Sparkles } from "lucide-react";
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
import { SalesMismatchBadge } from "./sales-entry-badges";
import { formatWhen, salesTaskQueryKey, useSalesTask, type SaleRow } from "./sales-entry-summary";

/* ============================================
   The person on the shift enters their sales (migration 051).

   1. Photograph the end-of-shift docket with the safe-drop slip beside it.
   2. The AI (Claude Sonnet via OpenRouter) reads the figures into the form.
   3. They check, correct anything misread, and submit.

   Resubmitting — a wrong photo, a misread figure — is allowed until they
   clock out. A $2.00+ gap between cash sales and the safe drop is shown here
   before they submit, and the owner is told when they do.
   ============================================ */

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
    const [imagePath, setImagePath] = React.useState<string | null>(null);
    const [previewUrl, setPreviewUrl] = React.useState<string | null>(null);
    const [extraction, setExtraction] = React.useState<{ model: string | null; payload: unknown; confidence: Record<string, number> } | null>(null);
    const [suspect, setSuspect] = React.useState<string[]>([]);
    const [warnings, setWarnings] = React.useState<string[]>([]);
    const [reading, setReading] = React.useState(false);

    // Seed from the saved entry each time the dialog opens.
    React.useEffect(() => {
        if (!open || !data) return;
        setDraft(toDraft(data.sale));
        setImagePath(data.sale?.image_path ?? null);
        setPreviewUrl(data.image_url);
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

    const handlePhoto = async (file: File) => {
        setReading(true);
        try {
            const blob = await downscale(file);
            const body = new FormData();
            body.append("file", blob, "docket.jpg");
            const res = await fetch(`/api/shift/${shiftId}/checklist/${itemId}/sales/extract`, {
                method: "POST",
                body,
                credentials: "include",
            });
            const payload = await res.json();
            if (!res.ok || !payload.success) throw new Error(payload.error || "The docket could not be read.");

            const result = payload.data as {
                status: string; model: string | null; image_path: string; warnings: string[]; suspectFields: string[];
                fields: Record<string, { value: string | number | null; confidence: number }>;
            };
            setImagePath(result.image_path);
            setPreviewUrl(URL.createObjectURL(blob));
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
                toast.success("Docket read — check the figures, then submit.");
            } else {
                setExtraction(null);
                toast.warning("The docket could not be read. Type the figures in.");
            }
        } catch (err) {
            toast.error(err instanceof Error ? err.message : "The docket could not be read.");
        } finally {
            setReading(false);
        }
    };

    const submit = useMutation({
        mutationFn: () => apiPut(`/shift/${shiftId}/checklist/${itemId}/sales`, {
            ...draft,
            image_path: imagePath,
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
    const submitDisabled = !canEdit || !imagePath || missing.length > 0 || submit.isPending || reading;

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2 text-violet-700 dark:text-violet-300">
                        <Receipt size={18} /> {taskText || "Sales Entry"}
                    </DialogTitle>
                    <DialogDescription>
                        Photograph the end-of-shift report <strong>and</strong> the safe-drop slip together. The figures are read for you — check them, then submit.
                    </DialogDescription>
                </DialogHeader>

                <DialogBody className="space-y-4">
                    {isLoading || !data ? (
                        <div className="flex items-center justify-center py-10 text-violet-500">
                            <Loader2 className="animate-spin" />
                        </div>
                    ) : (
                        <>
                            {data.sale && (
                                <p className="text-[11px] text-slate-500">
                                    Submitted {formatWhen(data.sale.submitted_at)}
                                    {data.sale.edit_count > 0 && <> · edited {formatWhen(data.sale.updated_at)} ({data.sale.edit_count}×)</>}
                                </p>
                            )}
                            {!canEdit && data.read_only_reason && (
                                <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 p-2 text-xs text-slate-600">
                                    <Lock size={14} /> {data.read_only_reason}
                                </div>
                            )}

                            {/* 1. Photo */}
                            <div className="flex items-center gap-3 rounded-xl border border-violet-200 bg-violet-50/60 p-3 dark:border-violet-500/30 dark:bg-violet-500/10">
                                {previewUrl ? (
                                    <a href={previewUrl} target="_blank" rel="noreferrer" className="shrink-0">
                                        {/* eslint-disable-next-line @next/next/no-img-element */}
                                        <img src={previewUrl} alt="Docket" className="h-20 w-16 rounded-md border border-violet-200 object-cover" />
                                    </a>
                                ) : (
                                    <div className="flex h-20 w-16 shrink-0 items-center justify-center rounded-md border border-dashed border-violet-300 text-violet-300">
                                        <Receipt size={22} />
                                    </div>
                                )}
                                <div className="min-w-0 flex-1 space-y-1.5">
                                    <p className="text-xs font-bold text-violet-800 dark:text-violet-200">
                                        {imagePath ? "Docket photo attached" : "Step 1 — photograph the docket"}
                                    </p>
                                    {canEdit && (
                                        <PhotoCapture
                                            size="sm"
                                            label="end-of-shift docket"
                                            busy={reading}
                                            hasPhoto={!!imagePath}
                                            onFile={(f) => void handlePhoto(f)}
                                        />
                                    )}
                                    {reading && (
                                        <p className="inline-flex items-center gap-1 text-[10px] font-semibold text-violet-600">
                                            <Sparkles size={11} /> Reading the docket…
                                        </p>
                                    )}
                                </div>
                            </div>

                            {warnings.length > 0 && (
                                <div className="space-y-0.5 rounded-lg border border-amber-200 bg-amber-50 p-2 text-[11px] text-amber-800">
                                    {warnings.map((w) => <p key={w}>{w}</p>)}
                                </div>
                            )}

                            {/* 2. Figures */}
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

                            {/* 3. The safe-drop check, live */}
                            <div className={cn(
                                "flex items-start gap-2 rounded-xl border p-3 text-xs",
                                variance.flagged
                                    ? "border-rose-300 bg-rose-50 text-rose-800"
                                    : "border-emerald-200 bg-emerald-50 text-emerald-800",
                            )}>
                                {variance.flagged ? <AlertTriangle size={16} className="mt-0.5 shrink-0" /> : <CheckCircle2 size={16} className="mt-0.5 shrink-0" />}
                                <div className="space-y-0.5">
                                    <p className="font-bold">
                                        Left in drawer above float: ${variance.drawer_variance.toFixed(2)}
                                        {variance.flagged && <SalesMismatchBadge amount={variance.drawer_variance} className="ml-2" />}
                                    </p>
                                    {variance.flagged
                                        ? variance.reasons.map((r) => <p key={r}>{r} The owner will be notified.</p>)
                                        : <p>Within ${threshold.toFixed(2)} — no mismatch.</p>}
                                </div>
                            </div>
                        </>
                    )}
                </DialogBody>

                <DialogFooter className="gap-2">
                    <Button variant="outline" onClick={() => onOpenChange(false)}>Close</Button>
                    {canEdit && (
                        <Button
                            onClick={() => submit.mutate()}
                            disabled={submitDisabled}
                            className="bg-violet-600 text-white hover:bg-violet-700"
                        >
                            {submit.isPending && <Loader2 size={14} className="mr-1 animate-spin" />}
                            {data?.sale ? "Resubmit sales" : "Submit sales"}
                        </Button>
                    )}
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
    return (
        <label className="block space-y-0.5" title={hint}>
            <span className={cn("text-[10px] font-bold uppercase tracking-wider text-slate-500", suspect && "text-amber-600")}>
                {label}{required && <span className="text-rose-500"> *</span>}
                {suspect && " — check"}
            </span>
            <Input
                value={value}
                inputMode={money ? "decimal" : undefined}
                disabled={disabled}
                onChange={(e) => onChange(e.target.value)}
                className={cn("h-9 text-sm tabular-nums", suspect && "border-amber-400 bg-amber-50")}
            />
        </label>
    );
}
