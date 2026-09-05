"use client";

import React from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Save, Plus, X, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RequiredMark } from "@/components/ui/required-mark";
import { DialogBody, DialogFooter } from "@/components/ui/dialog";
import { apiPost, apiPut } from "@/lib/api-client";
import { readFigures, roundMoney } from "@/lib/sales-engine";
import { formatCurrency, cn } from "@/lib/utils";
import {
    DocketDetail,
    emptyShiftValues,
    type ShiftFormValues,
    type FieldConfidence,
} from "./shift-review-form";
import { DocketUpload, type DocketDraft } from "./docket-upload";

/**
 * The day form: one trading date, a row per clerk, one save.
 *
 * A trading day is one row in the owner's spreadsheet with a column per clerk,
 * so the form is built the same way — and it is the SAME form whether the day
 * is new or already recorded. Editing used to open a single saved record in a
 * one-record form, which meant a day saved with only "Clerk 1" could never gain
 * a "Clerk 2" from Edit. Now Edit opens every saved clerk as a row: change a
 * figure, remove a row, add another clerk, save once.
 *
 * On save, each kind of row takes its own road: a changed saved row is a PUT
 * (partial — only the fields on the row, so a docket's drawer and GST figures
 * survive), a removed saved row goes through the bulk delete, and a filled new
 * row is a POST. They run in sequence, never in parallel: every write rebuilds
 * the day's rollup from all of that day's shifts, and two at once would race.
 *
 * PHOTO ENTRY IS OFF BY DEFAULT — see DOCKET_PHOTO_ENABLED below.
 */

/**
 * Docket photography is hidden until a real vision provider is configured.
 *
 * Without `ANTHROPIC_API_KEY` the extractor falls back to a stub that returns a
 * fixed sample docket whatever image it is given — useful for developing the
 * review flow, actively misleading in front of a user, who would watch it fill
 * in plausible figures that have nothing to do with their photograph.
 *
 * Gated on an env flag rather than commented out so the code stays compiled and
 * tested. To turn it on: set ANTHROPIC_API_KEY, then
 * NEXT_PUBLIC_DOCKET_PHOTO_ENABLED=true, and restart.
 */
const DOCKET_PHOTO_ENABLED = process.env.NEXT_PUBLIC_DOCKET_PHOTO_ENABLED === "true";

/** A saved shift, as the list hands it back for editing. */
export interface ShiftRecord {
    shift_sale_id: string;
    trading_date: string;
    operator_label: string;
    notes: string | null;
    [figure: string]: unknown;
}

/** The fields a row carries; a saved row also remembers what it was loaded with. */
interface RowFields {
    operator_label: string;
    cash_sales: string;
    eftpos_sales: string;
    notes: string;
}

/** One clerk's line. A saved row carries its id; a new row becomes a `ShiftSale` on save. */
interface ClerkRow extends RowFields {
    /** Stable across re-renders so removing a row does not re-key the others. */
    key: string;
    /** Present on a row loaded from the database. */
    shift_sale_id?: string;
    /** What the saved row looked like when the form opened, for change detection. */
    original?: RowFields;
    /** A saved row marked for deletion; carried out on save, undoable until then. */
    removed?: boolean;
}

function money(value: string): number {
    const n = Number(value);
    return value.trim() !== "" && Number.isFinite(n) ? n : 0;
}

/** A saved number as the input shows it: nulls blank, "0" kept — a zero drawer is a figure. */
function numberField(raw: unknown): string {
    return raw === null || raw === undefined || raw === "" ? "" : String(Number(raw));
}

/**
 * A new row nobody has entered figures into — skipped on save rather than
 * rejected. Deliberately ignores the clerk name, which arrives pre-filled.
 */
function isBlankRow(row: ClerkRow): boolean {
    return (
        !row.shift_sale_id &&
        row.cash_sales.trim() === "" &&
        row.eftpos_sales.trim() === "" &&
        row.notes.trim() === ""
    );
}

function sameFields(a: RowFields, b: RowFields): boolean {
    return (
        a.operator_label.trim() === b.operator_label.trim() &&
        money(a.cash_sales) === money(b.cash_sales) &&
        money(a.eftpos_sales) === money(b.eftpos_sales) &&
        a.notes.trim() === b.notes.trim()
    );
}

/** Fills the docket detail from a saved row — numbers become strings, nulls become blank. */
function valuesFromShift(shift: ShiftRecord): ShiftFormValues {
    const values = emptyShiftValues();
    for (const name of Object.keys(values)) values[name] = numberField(shift[name]);
    return values;
}

interface ShiftFormPanelProps {
    /** The trading day the form is about. */
    tradingDate: string;
    /** The day's saved clerks, if any. */
    records?: ShiftRecord[];
    /** The saved clerk the owner clicked Edit on: focused and highlighted. */
    focusShiftId?: string | null;
    /** Open with a fresh clerk row already added. */
    startWithNewRow?: boolean;
    /** Whether saved clerks may be removed from here. */
    canDelete?: boolean;
    /**
     * Show the date field. Only the page-level "Add daily sales" button opens
     * the form without a day in mind; a row's Edit or Add already named its
     * date, and re-asking there was a field to get wrong for no reason.
     */
    allowDateChange?: boolean;
    /** What a day already holds, for the blank form opened from the page button. */
    existingForDate?: (date: string) => ShiftRecord[];
    onSaved: () => void;
    onCancel: () => void;
}

/**
 * Renders the dialog's BODY and FOOTER as siblings — the body scrolls, the
 * footer with Cancel and Save stays pinned — so it must sit directly inside a
 * DialogContent.
 */
export function ShiftFormPanel({
    tradingDate,
    records = [],
    focusShiftId = null,
    startWithNewRow = false,
    canDelete = false,
    allowDateChange = true,
    existingForDate,
    onSaved,
    onCancel,
}: ShiftFormPanelProps) {
    const queryClient = useQueryClient();
    const [date, setDate] = React.useState(tradingDate);

    // Clerks already recorded on the chosen day that are NOT in this form —
    // the blank "Add daily sales" case. New rows number on from them.
    const alreadyOnDay = records.length === 0 && existingForDate ? existingForDate(date) : [];

    /**
     * Row keys — NOT the array index, and not a module-level counter.
     *
     * An index key makes React reuse the wrong input when a middle row is
     * removed. A module counter is reset by Fast Refresh and evaluated
     * separately on the server and the client. `useId` is stable across SSR
     * and hydration (these keys end up in `id` attributes), and the ref lives
     * and dies with the rows it numbers.
     */
    const uid = React.useId();
    const nextRowKey = React.useRef(0);

    /** A fresh row's fields. Most venues number their drawers, so the default
     *  name is a real value rather than a placeholder — an untouched row still
     *  saves correctly. */
    const blankFields = (position: number): RowFields => ({
        operator_label: `Clerk ${position + 1}`,
        cash_sales: "",
        eftpos_sales: "",
        notes: "",
    });

    // Minted in event handlers only — a ref read during render is what the
    // initial rows below avoid by carrying deterministic keys instead.
    const makeRow = React.useCallback((position: number): ClerkRow => {
        const key = `${uid}-${nextRowKey.current}`;
        nextRowKey.current += 1;
        return { key, ...blankFields(position) };
    }, [uid]);

    const [rows, setRows] = React.useState<ClerkRow[]>(() => {
        const saved: ClerkRow[] = records.map((record) => {
            const fields: RowFields = {
                operator_label: record.operator_label,
                cash_sales: numberField(record.cash_sales),
                eftpos_sales: numberField(record.eftpos_sales),
                notes: record.notes ?? "",
            };
            return { key: `${uid}-saved-${record.shift_sale_id}`, shift_sale_id: record.shift_sale_id, original: fields, ...fields };
        });
        // A new day always opens with a row to type into; an existing day only
        // when the owner arrived through Add.
        return saved.length === 0 || startWithNewRow
            ? [...saved, { key: `${uid}-init`, ...blankFields(saved.length + alreadyOnDay.length) }]
            : saved;
    });

    // The docket detail (float, drawer, GST) describes ONE drawer, so it is
    // offered only while the day holds a single clerk. For a single saved
    // clerk it opens with that record's figures.
    const singleSaved = records.length === 1 ? records[0] : null;
    const [values, setValues] = React.useState<ShiftFormValues>(() =>
        singleSaved ? valuesFromShift(singleSaved) : emptyShiftValues(),
    );
    const originalValues = React.useMemo(
        () => (singleSaved ? valuesFromShift(singleSaved) : null),
        [singleSaved],
    );
    const [confidence, setConfidence] = React.useState<FieldConfidence | undefined>();
    const [docket, setDocket] = React.useState<DocketDraft | undefined>();

    // The clicked clerk gets the caret, on the figure most likely being fixed.
    const focusRef = React.useRef<HTMLInputElement>(null);
    React.useEffect(() => {
        const el = focusRef.current;
        if (!el) return;
        const id = window.setTimeout(() => { el.focus(); el.select(); }, 50);
        return () => window.clearTimeout(id);
    }, []);

    const setValue = React.useCallback((name: string, value: string) => {
        setValues((prev) => ({ ...prev, [name]: value }));
    }, []);

    const setRow = (key: string, field: keyof RowFields, value: string) => {
        setRows((prev) => prev.map((row) => (row.key === key ? { ...row, [field]: value } : row)));
    };

    // Built HERE, in the handler, never inside the updater: minting a key is a
    // side effect and React replays updaters to catch impure ones.
    const addRow = () => {
        // Numbered on from every clerk the day will hold: the rows here plus
        // any already recorded that this form is adding to.
        const position = rows.filter((r) => !r.removed).length + alreadyOnDay.length;
        const row = makeRow(position);
        setRows((prev) => [...prev, row]);
    };

    /**
     * A new row disappears; a saved row is marked for deletion and struck
     * through, undoable until Save. Never below one row on a day with nothing
     * saved: an empty list leaves nothing to type into.
     */
    const removeRow = (key: string) => {
        const target = rows.find((r) => r.key === key);
        if (!target) return;
        if (target.shift_sale_id) {
            setRows((prev) => prev.map((r) => (r.key === key ? { ...r, removed: !r.removed } : r)));
            return;
        }
        const replacement = makeRow(0);
        setRows((prev) => {
            const next = prev.filter((r) => r.key !== key);
            return next.length === 0 ? [replacement] : next;
        });
    };

    const invalidate = () => {
        queryClient.invalidateQueries({ queryKey: ["sales-summary"] });
        queryClient.invalidateQueries({ queryKey: ["sales-shifts"] });
        queryClient.invalidateQueries({ queryKey: ["sales"] });
    };

    /**
     * Pre-fills the form from an extracted docket. One docket is one clerk's
     * shift, so this fills the FIRST new row and leaves any others alone.
     */
    const applyDraft = (draft: DocketDraft) => {
        setDocket(draft);

        if (draft.status === "unreadable") {
            toast.warning(draft.warnings[0] ?? "The docket could not be read — enter the figures by hand.");
            return;
        }

        const next = emptyShiftValues();
        const trust: FieldConfidence = {};
        for (const [name, field] of Object.entries(draft.fields)) {
            if (name in next && field.value !== null) {
                next[name] = String(field.value);
                trust[name] = field.confidence;
            }
        }
        setValues(next);
        setConfidence(trust);

        setRows((prev) => {
            const index = prev.findIndex((r) => !r.shift_sale_id);
            if (index < 0) return prev;
            const first = prev[index];
            const filled: ClerkRow = {
                ...first,
                operator_label: draft.fields.operator_label?.value
                    ? String(draft.fields.operator_label.value)
                    : first.operator_label,
                cash_sales: next.cash_sales || first.cash_sales,
                eftpos_sales: next.eftpos_sales || first.eftpos_sales,
            };
            return prev.map((r, i) => (i === index ? filled : r));
        });

        if (draft.fields.trading_date?.value) setDate(String(draft.fields.trading_date.value));

        toast.success(
            draft.status === "needs_review"
                ? "Docket read — some figures need checking"
                : "Docket read — check the figures before saving",
        );
    };

    // ── What is on the table ───────────────────────────────────────────────

    const activeRows = rows.filter((r) => !r.removed);
    const savedRows = activeRows.filter((r) => r.shift_sale_id);
    const newRows = activeRows.filter((r) => !r.shift_sale_id);
    const filledNew = newRows.filter((r) => !isBlankRow(r));
    const removedRows = rows.filter((r) => r.removed && r.shift_sale_id);
    const dateMoved = date.trim() !== tradingDate;

    // Only one clerk on the day → the drawer detail applies to it.
    const detailApplies = activeRows.length === 1 && removedRows.length === 0;
    const detailChanged =
        !!singleSaved && !!originalValues && JSON.stringify(values) !== JSON.stringify(originalValues);

    const changedSaved = savedRows.filter(
        (r) => dateMoved || !sameFields(r, r.original!) || (detailApplies && detailChanged && r.shift_sale_id === singleSaved?.shift_sale_id),
    );

    // The rows that must be complete: every saved row still on the day, and
    // every new row someone has started.
    const rowsInPlay = [...savedRows, ...filledNew];

    const rowError = (() => {
        for (const row of rowsInPlay) {
            if (row.operator_label.trim() === "") return "Every clerk needs a name.";
            if (row.cash_sales.trim() === "" && row.eftpos_sales.trim() === "") {
                return `Enter cash, card, or both for ${row.operator_label.trim()}.`;
            }
        }
        return null;
    })();

    const clerkOk = rowsInPlay.length > 0 && rowsInPlay.every((r) => r.operator_label.trim() !== "");
    const tenderOk =
        rowsInPlay.length > 0 &&
        rowsInPlay.every((r) => r.cash_sales.trim() !== "" || r.eftpos_sales.trim() !== "");

    const hasChanges = filledNew.length > 0 || changedSaved.length > 0 || removedRows.length > 0;
    const canSave = date.trim() !== "" && hasChanges && !rowError;

    const dayTotal = roundMoney(
        rowsInPlay.reduce((sum, r) => sum + money(r.cash_sales) + money(r.eftpos_sales), 0),
    );

    // The detail section reconciles the drawer against the tenders, which live
    // on the row; merged here so a balanced shift does not read as broken.
    // Plain, not memoised: `activeRows` is derived fresh each render, so a memo
    // keyed on it would never hold.
    const onlyRow = activeRows[0];
    const detailValues: ShiftFormValues = {
        ...values,
        cash_sales: onlyRow?.cash_sales ?? "",
        eftpos_sales: onlyRow?.eftpos_sales ?? "",
    };

    // ── Saving ─────────────────────────────────────────────────────────────

    const save = useMutation({
        mutationFn: async () => {
            const done = { updated: 0, removed: 0, added: 0 };
            const step = async (label: string, run: () => Promise<unknown>) => {
                try {
                    await run();
                } catch (err) {
                    const message = err instanceof Error ? err.message : "Could not save";
                    const progress = [
                        done.updated && `${done.updated} updated`,
                        done.removed && `${done.removed} removed`,
                        done.added && `${done.added} added`,
                    ].filter(Boolean).join(", ");
                    // Say what DID land: silently reporting only the failure
                    // invites the owner to retype rows that are already in.
                    throw new Error(progress ? `${progress} before “${label}” failed: ${message}` : `“${label}”: ${message}`);
                }
            };

            for (const row of changedSaved) {
                await step(row.operator_label.trim(), async () => {
                    const tender = readFigures({ cash_sales: row.cash_sales, eftpos_sales: row.eftpos_sales });
                    // Partial by default so a docket's drawer and GST figures
                    // survive a cash correction. The single-clerk day sends the
                    // whole detail because that detail is on screen and editable.
                    const figures = detailApplies && row.shift_sale_id === singleSaved?.shift_sale_id
                        ? (readFigures({ ...values, cash_sales: row.cash_sales, eftpos_sales: row.eftpos_sales }) as unknown as Record<string, unknown>)
                        : { cash_sales: tender.cash_sales, eftpos_sales: tender.eftpos_sales };
                    await apiPut(`/sales/shifts/${row.shift_sale_id}`, {
                        trading_date: date,
                        operator_label: row.operator_label.trim(),
                        notes: row.notes.trim() || null,
                        ...figures,
                    });
                    done.updated += 1;
                });
            }

            if (removedRows.length > 0) {
                await step("remove clerks", async () => {
                    await apiPost("/sales/shifts/bulk", { shift_sale_ids: removedRows.map((r) => r.shift_sale_id) });
                    done.removed += removedRows.length;
                });
            }

            for (const [index, row] of filledNew.entries()) {
                await step(row.operator_label.trim(), async () => {
                    // Only a lone new clerk carries docket detail: the float,
                    // drawer and GST split came off one docket and cannot be
                    // shared between clerks.
                    const withDetail = detailApplies && !singleSaved && index === 0;
                    const figures = readFigures({
                        ...(withDetail ? values : {}),
                        cash_sales: row.cash_sales,
                        eftpos_sales: row.eftpos_sales,
                    }) as unknown as Record<string, unknown>;
                    const fromDocket = withDetail ? docket : undefined;

                    await apiPost("/sales/shifts", {
                        trading_date: date,
                        operator_label: row.operator_label.trim(),
                        notes: row.notes.trim() || null,
                        // Provenance is set at creation and never rewritten by an edit.
                        source: fromDocket ? "image" : "manual",
                        register_number: fromDocket?.fields?.register_number?.value ?? null,
                        shift_number: fromDocket?.fields?.shift_number?.value ?? null,
                        shift_identifier: fromDocket?.fields?.shift_identifier?.value ?? null,
                        receipt_number: fromDocket?.fields?.receipt_number?.value ?? null,
                        image_bucket: fromDocket?.image_bucket ?? null,
                        image_path: fromDocket?.image_path ?? null,
                        extraction_payload: fromDocket ? fromDocket.fields : null,
                        extraction_confidence: fromDocket ? confidence ?? null : null,
                        ...figures,
                    });
                    done.added += 1;
                });
            }

            return done;
        },
        onSuccess: (done) => {
            const parts = [
                done.added && `${done.added} ${done.added === 1 ? "clerk" : "clerks"} added`,
                done.updated && `${done.updated} updated`,
                done.removed && `${done.removed} removed`,
            ].filter(Boolean);
            toast.success(parts.length ? `Sales saved · ${parts.join(" · ")}` : "Sales saved");
            invalidate();
            onSaved();
        },
        onError: (err: Error) => {
            // Some steps may have landed before the failure; the tables behind
            // the dialog are stale either way.
            invalidate();
            toast.error(err.message || "Could not save the sales");
        },
    });

    const saving = save.isPending;

    const changeSummary = [
        filledNew.length && `${filledNew.length} new`,
        changedSaved.length && `${changedSaved.length} changed`,
        removedRows.length && `${removedRows.length} to remove`,
    ].filter(Boolean).join(" · ");

    const saveLabel = saving
        ? "Saving…"
        : records.length === 0
            ? filledNew.length > 1 ? `Save ${filledNew.length} clerks` : "Save sales"
            : "Save changes";

    const gridCols = "sm:grid-cols-[minmax(0,1.1fr)_minmax(0,0.85fr)_minmax(0,0.85fr)_minmax(0,1.2fr)_5rem_2.25rem]";

    return (
        <>
        <DialogBody className="space-y-6 py-5">
            {DOCKET_PHOTO_ENABLED && detailApplies && !singleSaved && (
                <section className="space-y-3">
                    <h3 className="text-sm font-semibold text-[hsl(var(--foreground))]">Start from a photo</h3>
                    <p className="text-xs text-[hsl(var(--muted-foreground))]">
                        Photograph the docket and the figures below fill in for you. Nothing is saved until you have checked them.
                    </p>
                    <DocketUpload onExtracted={applyDraft} disabled={saving} />
                    {docket && (
                        <div className="overflow-hidden rounded-lg border border-[hsl(var(--border))]">
                            {/* Signed on demand — the bucket is private, so there is no durable URL to hold. */}
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                                src={`/api/sales/dockets/preview?bucket=${encodeURIComponent(docket.image_bucket)}&path=${encodeURIComponent(docket.image_path)}`}
                                alt="The uploaded docket"
                                className="max-h-96 w-full bg-[hsl(var(--muted))] object-contain"
                            />
                        </div>
                    )}
                </section>
            )}

            {/* Date — only when the form was opened without a day in mind. */}
            {allowDateChange && (
                <section className="sm:max-w-xs">
                    <Label htmlFor="trading_date">
                        Date <RequiredMark filled={date.trim() !== ""} />
                    </Label>
                    <Input
                        id="trading_date"
                        type="date"
                        className="mt-1.5"
                        value={date}
                        onChange={(e) => setDate(e.target.value)}
                        disabled={saving}
                    />
                    <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
                        {records.length > 0 && dateMoved
                            ? `Every clerk on this day moves to ${date}.`
                            : alreadyOnDay.length > 0
                                ? `${alreadyOnDay.length} ${alreadyOnDay.length === 1 ? "clerk is" : "clerks are"} already recorded on this day (${alreadyOnDay.map((r) => r.operator_label).join(", ")}). The rows below are added to them — use Edit on the day to change those.`
                                : "Every clerk below is recorded against this date."}
                    </p>
                </section>
            )}

            {/* Clerks */}
            <section className={cn("space-y-4", allowDateChange && "border-t border-[hsl(var(--border))] pt-5")}>
                <div>
                    <h3 className="text-sm font-semibold text-[hsl(var(--foreground))]">Sales per clerk</h3>
                    <p className="mt-0.5 text-xs text-[hsl(var(--muted-foreground))]">
                        One row per clerk — rename any of them if your venue uses names. For a shared drawer type it as one clerk; &ldquo;Clerk 1 and 2&rdquo; then gets its own column in the sales view.
                    </p>
                </div>

                {/* Column headings on wide screens; each input keeps its own label
                    below that, so the narrow layout is never four unlabelled boxes. */}
                <div className={cn("hidden gap-3 px-1 text-xs font-medium text-[hsl(var(--muted-foreground))] sm:grid", gridCols)}>
                    <span>Clerk <RequiredMark filled={clerkOk} /></span>
                    <span>Cash sales <RequiredMark filled={tenderOk} /></span>
                    <span>Card sales <RequiredMark filled={tenderOk} /></span>
                    <span>Notes</span>
                    <span className="text-right">Total</span>
                    <span className="sr-only">Remove</span>
                </div>

                <div className="space-y-4">
                    {rows.map((row, index) => {
                        const rowTotal = roundMoney(money(row.cash_sales) + money(row.eftpos_sales));
                        const blank = isBlankRow(row);
                        const saved = !!row.shift_sale_id;
                        const focused = saved && row.shift_sale_id === focusShiftId;
                        const changed = saved && !!row.original && !sameFields(row, row.original);
                        const rowClerkOk = blank || row.operator_label.trim() !== "";
                        const rowTenderOk = blank || row.cash_sales.trim() !== "" || row.eftpos_sales.trim() !== "";
                        const disabled = saving || !!row.removed;

                        return (
                            <div
                                key={row.key}
                                className={cn(
                                    "relative grid grid-cols-1 items-start gap-3 rounded-lg",
                                    gridCols,
                                    index > 0 && "border-t border-[hsl(var(--border))] pt-4 sm:border-0 sm:pt-0",
                                    focused && "sm:-mx-2 sm:px-2 sm:py-2 sm:bg-[hsl(var(--brand-light))]/40 sm:ring-1 sm:ring-inset sm:ring-[hsl(var(--brand))]/30",
                                    row.removed && "opacity-60",
                                )}
                            >
                                <div>
                                    <Label htmlFor={`${row.key}-clerk`} className="flex items-center gap-2 sm:sr-only">
                                        Clerk <RequiredMark filled={rowClerkOk} />
                                    </Label>
                                    <div className="relative">
                                        <Input
                                            id={`${row.key}-clerk`}
                                            className={cn("mt-1.5 sm:mt-0", row.removed && "line-through")}
                                            placeholder={`Clerk ${index + 1}`}
                                            value={row.operator_label}
                                            onChange={(e) => setRow(row.key, "operator_label", e.target.value)}
                                            disabled={disabled}
                                        />
                                    </div>
                                    {(saved || row.removed) && (
                                        <p className="mt-1 text-[10px] font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                                            {row.removed ? "Will be removed" : changed ? "Changed" : "Saved"}
                                        </p>
                                    )}
                                </div>

                                <div>
                                    <Label htmlFor={`${row.key}-cash`} className="sm:sr-only">
                                        Cash sales <RequiredMark filled={rowTenderOk} />
                                    </Label>
                                    <Input
                                        ref={focused ? focusRef : undefined}
                                        id={`${row.key}-cash`}
                                        type="number"
                                        inputMode="decimal"
                                        step="0.01"
                                        className="mt-1.5 sm:mt-0"
                                        value={row.cash_sales}
                                        onChange={(e) => setRow(row.key, "cash_sales", e.target.value)}
                                        disabled={disabled}
                                    />
                                </div>

                                <div>
                                    <Label htmlFor={`${row.key}-card`} className="sm:sr-only">
                                        Card sales <RequiredMark filled={rowTenderOk} />
                                    </Label>
                                    <Input
                                        id={`${row.key}-card`}
                                        type="number"
                                        inputMode="decimal"
                                        step="0.01"
                                        className="mt-1.5 sm:mt-0"
                                        value={row.eftpos_sales}
                                        onChange={(e) => setRow(row.key, "eftpos_sales", e.target.value)}
                                        disabled={disabled}
                                    />
                                </div>

                                <div>
                                    <Label htmlFor={`${row.key}-notes`} className="sm:sr-only">Notes</Label>
                                    <Input
                                        id={`${row.key}-notes`}
                                        className="mt-1.5 sm:mt-0"
                                        placeholder="Optional"
                                        value={row.notes}
                                        onChange={(e) => setRow(row.key, "notes", e.target.value)}
                                        disabled={disabled}
                                    />
                                </div>

                                <div className="flex items-center justify-between sm:h-10 sm:justify-end">
                                    <span className="text-xs text-[hsl(var(--muted-foreground))] sm:hidden">Total</span>
                                    <span className={cn("text-sm font-medium tabular-nums", (blank || row.removed) && "text-[hsl(var(--muted-foreground))]", row.removed && "line-through")}>
                                        {blank ? "—" : formatCurrency(rowTotal)}
                                    </span>
                                </div>

                                <div className="flex sm:h-10 sm:items-center">
                                    {row.removed ? (
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            className="h-9 gap-1 px-2 text-xs sm:h-9"
                                            aria-label={`Keep ${row.operator_label.trim()}`}
                                            onClick={() => removeRow(row.key)}
                                            disabled={saving}
                                        >
                                            <Undo2 size={14} /> Undo
                                        </Button>
                                    ) : (
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            className="h-9 w-9"
                                            aria-label={`Remove ${row.operator_label.trim() || `row ${index + 1}`}`}
                                            title={saved && !canDelete ? "You cannot delete recorded sales" : undefined}
                                            onClick={() => removeRow(row.key)}
                                            disabled={saving || (saved && !canDelete) || (!saved && activeRows.length === 1 && blank)}
                                        >
                                            <X size={16} />
                                        </Button>
                                    )}
                                </div>
                            </div>
                        );
                    })}
                </div>

                <p className="text-xs text-[hsl(var(--muted-foreground))]">
                    Each clerk needs a name and cash, card, or both. New rows you leave empty are ignored.
                </p>

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[hsl(var(--border))] pt-4">
                    <Button variant="outline" size="sm" className="h-9" onClick={addRow} disabled={saving}>
                        <Plus size={14} /> Add another clerk
                    </Button>
                    <div className="flex items-center gap-3">
                        <span className="text-sm text-[hsl(var(--muted-foreground))]">
                            Day total
                            {rowsInPlay.length > 1 && <span> · {rowsInPlay.length} clerks</span>}
                        </span>
                        <span className="text-lg font-semibold tabular-nums">{formatCurrency(dayTotal)}</span>
                    </div>
                </div>
            </section>

            {detailApplies ? (
                <DocketDetail values={detailValues} onChange={setValue} confidence={confidence} disabled={saving} />
            ) : (
                <p className="text-xs text-[hsl(var(--muted-foreground))]">
                    Drawer and GST figures are recorded per docket, so they are only available when the day has a single clerk.
                </p>
            )}

        </DialogBody>

        {/* Pinned under the scrolling body: on a long day the Save button must
            never be somewhere below the fold. */}
        <DialogFooter className="gap-2 border-t border-[hsl(var(--border))] sm:items-center sm:justify-between">
            <div className="min-w-0 text-xs text-[hsl(var(--muted-foreground))]">
                {rowError && rowsInPlay.length > 0 ? (
                    <span className="text-sm text-[hsl(var(--warning-fg))]">{rowError}</span>
                ) : (
                    changeSummary || (records.length > 0 ? "No changes yet" : "")
                )}
            </div>
            <div className="flex flex-col-reverse gap-2 sm:flex-row">
                <Button variant="outline" className="h-11 sm:h-10" onClick={onCancel} disabled={saving}>
                    Cancel
                </Button>
                <Button className="h-11 sm:h-10" onClick={() => save.mutate()} disabled={!canSave || saving}>
                    <Save size={16} />
                    {saveLabel}
                </Button>
            </div>
        </DialogFooter>
        </>
    );
}
