"use client";

import React from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Save, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RequiredMark } from "@/components/ui/required-mark";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { apiPost, apiPut } from "@/lib/api-client";
import { readFigures, roundMoney } from "@/lib/sales-engine";
import { formatCurrency, cn } from "@/lib/utils";
import {
    ShiftReviewForm,
    DocketDetail,
    emptyShiftValues,
    type ShiftFormValues,
    type FieldConfidence,
} from "./shift-review-form";
import { DocketUpload, type DocketDraft } from "./docket-upload";

/**
 * The shift form, for recording a day's clerks or correcting one of them.
 *
 * ADDING records several clerks at once. A trading day is one row in the
 * owner's spreadsheet with a column per clerk, so entering it a clerk at a
 * time — reopening the dialog, retyping the date — was making the app slower
 * than the paper it replaces. One date, a row per clerk, one save.
 *
 * EDITING stays one record. The rows above become separate `ShiftSale` rows on
 * save, and a correction applies to exactly one of them; offering the list
 * again here would raise "which of these am I editing?" for no gain.
 *
 * Lives in a dialog rather than its own page: recording a day is a small,
 * frequent act done while looking at the week, and bouncing out to a route and
 * back loses that context.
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

/** One clerk's line while adding. Each becomes its own `ShiftSale` on save. */
interface ClerkRow {
    /** Stable across re-renders so removing a row does not re-key the others. */
    key: string;
    operator_label: string;
    cash_sales: string;
    eftpos_sales: string;
    notes: string;
}

function money(value: string): number {
    const n = Number(value);
    return value.trim() !== "" && Number.isFinite(n) ? n : 0;
}

/**
 * A row nobody has entered figures into — skipped on save rather than rejected.
 *
 * Deliberately ignores the clerk name. Names now arrive pre-filled as "Clerk 1",
 * "Clerk 2", … so the label no longer signals whether anyone touched the row —
 * counting it would make every freshly added row look filled-in and then fail
 * validation for having no takings, blocking the save.
 */
function isBlankRow(row: ClerkRow): boolean {
    return (
        row.cash_sales.trim() === "" &&
        row.eftpos_sales.trim() === "" &&
        row.notes.trim() === ""
    );
}

/** Fills the form from a saved row — numbers become strings, nulls become blank. */
function valuesFromShift(shift: ShiftRecord): ShiftFormValues {
    const values = emptyShiftValues();

    for (const name of Object.keys(values)) {
        const raw = shift[name];
        values[name] = raw === null || raw === undefined ? "" : String(Number(raw));
    }

    return values;
}

interface ShiftFormPanelProps {
    /** Pre-selected date for a new shift, or the shift's own date when editing. */
    tradingDate: string;
    /** Present when correcting an existing shift. */
    shift?: ShiftRecord | null;
    onSaved: () => void;
    onCancel: () => void;
}

export function ShiftFormPanel({ tradingDate, shift, onSaved, onCancel }: ShiftFormPanelProps) {
    const queryClient = useQueryClient();
    const editing = !!shift;

    const [date, setDate] = React.useState(shift?.trading_date ?? tradingDate);

    /**
     * Row keys — NOT the array index, and not a module-level counter.
     *
     * An index key makes React reuse the wrong input when a middle row is
     * removed, so the row below inherits the deleted row's text.
     *
     * A module counter looked fine and was not: module state and component
     * state have different lifetimes. Fast Refresh reloads the module — resetting
     * the counter to zero — while preserving `rows`, so the next row added came
     * back as `row-1` alongside the `row-1` already on screen. The server and
     * the browser also evaluate the module separately, each with its own count.
     *
     * `useId` is stable across SSR and hydration (these keys end up in `id`
     * attributes, so a random prefix would mismatch), and the ref lives and dies
     * with the rows it is numbering.
     */
    const uid = React.useId();
    const nextRowKey = React.useRef(0);

    /**
     * `position` is the row's place in the list, and only decides its default
     * name: the first row arrives as "Clerk 1", the second as "Clerk 2", and so
     * on. Most venues number their drawers rather than naming them, so typing
     * the same two words on every entry was pure friction — and it is a real
     * value, not a placeholder, so an untouched row still saves correctly.
     *
     * Kept separate from `key`, which counts every row ever minted and must
     * never be reused; two rows can legitimately hold the same default name
     * after one in the middle is removed.
     */
    const makeRow = React.useCallback((position: number): ClerkRow => {
        const key = `${uid}-${nextRowKey.current}`;
        nextRowKey.current += 1;
        return {
            key,
            operator_label: `Clerk ${position + 1}`,
            cash_sales: "",
            eftpos_sales: "",
            notes: "",
        };
    }, [uid]);

    // Editing drives one record through `values`; adding drives N through
    // `rows`, with `values` holding only the optional docket detail — which
    // applies to a single docket and so is sent only when there is one row.
    const [values, setValues] = React.useState<ShiftFormValues>(() =>
        shift ? valuesFromShift(shift) : emptyShiftValues(),
    );
    const [operatorLabel, setOperatorLabel] = React.useState(shift?.operator_label ?? "");
    const [notes, setNotes] = React.useState(shift?.notes ?? "");
    const [rows, setRows] = React.useState<ClerkRow[]>(() => [makeRow(0)]);

    const [confidence, setConfidence] = React.useState<FieldConfidence | undefined>();
    const [docket, setDocket] = React.useState<DocketDraft | undefined>();

    const setValue = React.useCallback((name: string, value: string) => {
        setValues((prev) => ({ ...prev, [name]: value }));
    }, []);

    const setRow = (key: string, field: keyof Omit<ClerkRow, "key">, value: string) => {
        setRows((prev) => prev.map((row) => (row.key === key ? { ...row, [field]: value } : row)));
    };

    // The new row is built HERE, in the handler, never inside the updater.
    // Minting a key is a side effect, and React replays and double-invokes
    // updaters precisely to catch impure ones — a replay would have burned a
    // second key for a row that only gets added once.
    const addRow = () => {
        const row = makeRow(rows.length);
        setRows((prev) => [...prev, row]);
    };

    // Never below one row: an empty list leaves nothing to type into and no
    // obvious way back, and "add a clerk" is the only thing this dialog does.
    const removeRow = (key: string) => {
        // The replacement only ever stands in for a cleared first row, so it is
        // always position 0 — "Clerk 1".
        const replacement = makeRow(0);
        setRows((prev) =>
            prev.length === 1 ? [replacement] : prev.filter((row) => row.key !== key),
        );
    };

    const invalidate = () => {
        queryClient.invalidateQueries({ queryKey: ["sales-summary"] });
        queryClient.invalidateQueries({ queryKey: ["sales-shifts"] });
        queryClient.invalidateQueries({ queryKey: ["sales"] });
    };

    /**
     * Pre-fills the form from an extracted docket.
     *
     * One docket is one clerk's shift, so this fills the FIRST row and leaves
     * any others alone. An unreadable image still attaches its photo and leaves
     * the form blank — the owner keys the shift in with the docket on screen
     * beside them, which is strictly better than no upload at all.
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
            const [first, ...rest] = prev;
            return [
                {
                    ...first,
                    operator_label: draft.fields.operator_label?.value
                        ? String(draft.fields.operator_label.value)
                        : first.operator_label,
                    cash_sales: next.cash_sales || first.cash_sales,
                    eftpos_sales: next.eftpos_sales || first.eftpos_sales,
                },
                ...rest,
            ];
        });

        if (draft.fields.trading_date?.value) setDate(String(draft.fields.trading_date.value));

        toast.success(
            draft.status === "needs_review"
                ? "Docket read — some figures need checking"
                : "Docket read — check the figures before saving",
        );
    };

    const update = useMutation({
        mutationFn: (payload: Record<string, unknown>) =>
            apiPut(`/sales/shifts/${shift!.shift_sale_id}`, payload),
        onSuccess: () => {
            toast.success("Sales updated");
            invalidate();
            onSaved();
        },
        onError: (err: Error) => toast.error(err.message || "Could not update the sales"),
    });

    const create = useMutation({
        mutationFn: async (payloads: Record<string, unknown>[]) => {
            // Sequential, deliberately — NOT Promise.all. Each POST rebuilds the
            // day's SalesData row by re-reading every shift for that date, so two
            // running at once on the same date would each compute a total from
            // before the other's insert landed and the later write would win.
            let saved = 0;

            for (const payload of payloads) {
                try {
                    await apiPost("/sales/shifts", payload);
                    saved += 1;
                } catch (err) {
                    const message = err instanceof Error ? err.message : "Could not record the sales";
                    // Say what DID save. Silently reporting only the failure
                    // invites the owner to retype rows that are already in.
                    throw new Error(
                        saved > 0
                            ? `Saved ${saved} of ${payloads.length}. “${payload.operator_label}” failed: ${message}`
                            : message,
                    );
                }
            }

            return saved;
        },
        onSuccess: (saved) => {
            toast.success(saved === 1 ? "Daily sales recorded" : `${saved} clerk sales recorded`);
            invalidate();
            onSaved();
        },
        onError: (err: Error) => {
            // Some rows may have landed before the failure, so the tables behind
            // the dialog are stale either way.
            invalidate();
            toast.error(err.message || "Could not record the sales");
        },
    });

    const saving = editing ? update.isPending : create.isPending;

    // ── What is savable ────────────────────────────────────────────────────
    // A shift needs a clerk and at least one tender. Everything else is optional
    // — including the register and shift number, which the spreadsheet has never
    // had and which a summary entry legitimately leaves blank.

    const filledRows = rows.filter((row) => !isBlankRow(row));

    const rowError = (() => {
        for (const row of filledRows) {
            if (row.operator_label.trim() === "") return "Every row needs a clerk name.";
            if (row.cash_sales.trim() === "" && row.eftpos_sales.trim() === "") {
                return `Enter cash, card, or both for ${row.operator_label.trim()}.`;
            }
        }
        return null;
    })();

    /*
      What the red asterisks answer to.

      Each one is derived from the SAME predicate that decides whether Save is
      enabled, rather than restated beside the label — an asterisk that stays red
      on a field the form is happy with, or goes black on one it is not, is worse
      than no asterisk at all.

      Cash and card are a pair: a shift needs one tender or the other, so both
      marks clear together and one line under them says so.
    */
    const clerkOk = editing
        ? operatorLabel.trim() !== ""
        : filledRows.length > 0 && filledRows.every((row) => row.operator_label.trim() !== "");

    const tenderOk = editing
        ? values.cash_sales !== "" || values.eftpos_sales !== ""
        : filledRows.length > 0 &&
          filledRows.every(
              (row) => row.cash_sales.trim() !== "" || row.eftpos_sales.trim() !== "",
          );

    // The date carries an asterisk, so it has to be able to block the save —
    // it was not checked at all before, and a cleared date field went to the API
    // as an empty trading_date.
    const canSave =
        date.trim() !== "" &&
        (editing ? clerkOk && tenderOk : filledRows.length > 0 && !rowError);

    const rowsTotal = roundMoney(
        filledRows.reduce((sum, row) => sum + money(row.cash_sales) + money(row.eftpos_sales), 0),
    );

    // The docket detail describes one drawer. It is offered — and sent — only
    // while there is a single clerk; the note below covers the case where it was
    // filled in first and a second clerk added afterwards.
    const detailApplies = rows.length === 1;

    // The detail section reconciles the drawer against the tenders, and while
    // adding, the tenders live on the row rather than in `values`. Without this
    // merge every check would compare the docket's nett against a cash and card
    // of zero and report a shift that balances perfectly as broken.
    const detailValues = React.useMemo(
        () => ({
            ...values,
            cash_sales: rows[0]?.cash_sales ?? "",
            eftpos_sales: rows[0]?.eftpos_sales ?? "",
        }),
        [values, rows],
    );

    const handleSave = () => {
        // `readFigures` is the same function the route uses, so the client and
        // the server agree on which blank fields mean zero (cash, card, float —
        // NOT NULL columns) and which mean "not captured" (gross, nett, drawer,
        // GST — nullable). Deriving that here by hand would eventually send a
        // null at a NOT NULL column, and only on the edit path.
        if (editing) {
            // Every field is sent explicitly, including nulls: omitting a
            // cleared field would silently keep its old value.
            const figures = readFigures(values) as unknown as Record<string, unknown>;

            update.mutate({
                trading_date: date,
                operator_label: operatorLabel.trim(),
                notes: notes.trim() || null,
                ...figures,
            });
            return;
        }

        const payloads = filledRows.map((row, index) => {
            // Only the first row can carry docket detail, and only when it is
            // the only row — the float, drawer and GST split came off one
            // docket and cannot be shared out between clerks.
            const detail = detailApplies && index === 0 ? values : {};
            const figures = readFigures({
                ...detail,
                cash_sales: row.cash_sales,
                eftpos_sales: row.eftpos_sales,
            }) as unknown as Record<string, unknown>;

            const fromDocket = detailApplies && index === 0 ? docket : undefined;

            return {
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
            };
        });

        create.mutate(payloads);
    };

    const footer = (
        <div className="space-y-3">
            {rowError && filledRows.length > 0 && (
                <p className="text-sm text-amber-700 dark:text-amber-400">{rowError}</p>
            )}
            <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={onCancel} disabled={saving}>
                    Cancel
                </Button>
                <Button onClick={handleSave} disabled={!canSave || saving}>
                    <Save size={16} />
                    {saving
                        ? "Saving…"
                        : editing
                            ? "Save changes"
                            : filledRows.length > 1
                                ? `Save ${filledRows.length} clerks`
                                : "Save sales"}
                </Button>
            </div>
        </div>
    );

    // ── Editing: one record, the full review form ──────────────────────────
    if (editing) {
        return (
            <div className="space-y-6">
                <ShiftReviewForm
                    values={values}
                    onChange={setValue}
                    confidence={confidence}
                    disabled={saving}
                    header={
                        <Card>
                            <CardHeader>
                                <CardTitle className="text-base">Sales</CardTitle>
                            </CardHeader>
                            <CardContent className="space-y-4">
                                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                                    <div>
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
                                    </div>
                                    <div>
                                        <Label htmlFor="operator_label">
                                            Clerk <RequiredMark filled={clerkOk} />
                                        </Label>
                                        <Input
                                            id="operator_label"
                                            className="mt-1.5"
                                            placeholder="Clerk 2"
                                            value={operatorLabel}
                                            onChange={(e) => setOperatorLabel(e.target.value)}
                                            disabled={saving}
                                        />
                                    </div>
                                </div>

                                <div>
                                    <Label htmlFor="notes">Notes</Label>
                                    <Input
                                        id="notes"
                                        className="mt-1.5"
                                        placeholder="Optional"
                                        value={notes}
                                        onChange={(e) => setNotes(e.target.value)}
                                        disabled={saving}
                                    />
                                </div>
                            </CardContent>
                        </Card>
                    }
                />
                {footer}
            </div>
        );
    }

    // ── Adding: one date, a row per clerk ──────────────────────────────────
    return (
        <div className="space-y-6">
            {DOCKET_PHOTO_ENABLED && detailApplies && (
                <Card>
                    <CardHeader>
                        <CardTitle className="text-base">Start from a photo</CardTitle>
                        <p className="text-sm text-muted-foreground">
                            Photograph the docket and the figures below fill in for you.
                            Nothing is saved until you have checked them.
                        </p>
                    </CardHeader>
                    <CardContent className="space-y-3">
                        <DocketUpload onExtracted={applyDraft} disabled={saving} />

                        {docket && (
                            <div className="overflow-hidden rounded-lg border border-border">
                                {/* Signed on demand — the bucket is private, so
                                    there is no durable URL to hold. */}
                                <img
                                    src={`/api/sales/dockets/preview?bucket=${encodeURIComponent(docket.image_bucket)}&path=${encodeURIComponent(docket.image_path)}`}
                                    alt="The uploaded docket"
                                    className="max-h-96 w-full bg-muted object-contain"
                                />
                            </div>
                        )}
                    </CardContent>
                </Card>
            )}

            {/* No card heading above this: "Day" over a field labelled "Date"
                was two words for one thing, and the field says what it is. */}
            <Card>
                <CardContent className="pt-6">
                    <div className="sm:max-w-xs">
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
                        <p className="mt-1 text-xs text-muted-foreground">
                            Every clerk below is recorded against this date.
                        </p>
                    </div>
                </CardContent>
            </Card>

            <Card>
                <CardHeader>
                    <CardTitle className="text-base">Sales per Clerk</CardTitle>
                    <p className="text-sm text-muted-foreground">
                        One row per clerk, named Clerk 1, Clerk 2 and so on — rename any
                        of them if your venue uses names. For a shared drawer type it as
                        one clerk; &ldquo;Clerk 1 and 2&rdquo; then gets its own column in
                        the sales view.
                    </p>
                </CardHeader>
                <CardContent className="space-y-4">
                    {/* Column headings on wide screens only; each input keeps its
                        own label below that, so the narrow layout is still
                        readable rather than four unlabelled boxes. */}
                    <div className="hidden gap-3 px-1 text-xs font-medium text-muted-foreground sm:grid sm:grid-cols-[minmax(0,1.1fr)_minmax(0,0.85fr)_minmax(0,0.85fr)_minmax(0,1.2fr)_5rem_2rem]">
                        {/* One heading covers every row, so these marks answer
                            for all of them: red while ANY filled row still owes
                            the field. The per-row labels below carry the same
                            marks per row, for the narrow layout where the
                            headings are hidden. */}
                        <span>Clerk <RequiredMark filled={clerkOk} /></span>
                        <span>Cash sales <RequiredMark filled={tenderOk} /></span>
                        <span>Card sales <RequiredMark filled={tenderOk} /></span>
                        <span>Notes</span>
                        <span className="text-right">Total</span>
                        <span className="sr-only">Remove</span>
                    </div>

                    {rows.map((row, index) => {
                        const rowTotal = roundMoney(money(row.cash_sales) + money(row.eftpos_sales));
                        const blank = isBlankRow(row);
                        // A row nobody has touched owes nothing yet — it is
                        // skipped on save rather than rejected — so its marks sit
                        // quiet until the row is in play.
                        const rowClerkOk = blank || row.operator_label.trim() !== "";
                        const rowTenderOk =
                            blank || row.cash_sales.trim() !== "" || row.eftpos_sales.trim() !== "";

                        return (
                            <div
                                key={row.key}
                                className={cn(
                                    "grid grid-cols-1 items-start gap-3 sm:grid-cols-[minmax(0,1.1fr)_minmax(0,0.85fr)_minmax(0,0.85fr)_minmax(0,1.2fr)_5rem_2rem]",
                                    index > 0 && "border-t border-border pt-4 sm:border-0 sm:pt-0",
                                )}
                            >
                                <div>
                                    <Label htmlFor={`${row.key}-clerk`} className="sm:sr-only">
                                        Clerk <RequiredMark filled={rowClerkOk} />
                                    </Label>
                                    <Input
                                        id={`${row.key}-clerk`}
                                        className="mt-1.5 sm:mt-0"
                                        placeholder={`Clerk ${index + 1}`}
                                        value={row.operator_label}
                                        onChange={(e) => setRow(row.key, "operator_label", e.target.value)}
                                        disabled={saving}
                                    />
                                </div>

                                <div>
                                    <Label htmlFor={`${row.key}-cash`} className="sm:sr-only">
                                        Cash sales <RequiredMark filled={rowTenderOk} />
                                    </Label>
                                    <Input
                                        id={`${row.key}-cash`}
                                        type="number"
                                        inputMode="decimal"
                                        step="0.01"
                                        className="mt-1.5 sm:mt-0"
                                        value={row.cash_sales}
                                        onChange={(e) => setRow(row.key, "cash_sales", e.target.value)}
                                        disabled={saving}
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
                                        disabled={saving}
                                    />
                                </div>

                                <div>
                                    <Label htmlFor={`${row.key}-notes`} className="sm:sr-only">
                                        Notes
                                    </Label>
                                    <Input
                                        id={`${row.key}-notes`}
                                        className="mt-1.5 sm:mt-0"
                                        placeholder="Optional"
                                        value={row.notes}
                                        onChange={(e) => setRow(row.key, "notes", e.target.value)}
                                        disabled={saving}
                                    />
                                </div>

                                <div className="flex items-center justify-between sm:h-9 sm:justify-end">
                                    <span className="text-xs text-muted-foreground sm:hidden">Total</span>
                                    <span
                                        className={cn(
                                            "text-sm font-medium tabular-nums",
                                            blank && "text-muted-foreground",
                                        )}
                                    >
                                        {blank ? "—" : formatCurrency(rowTotal)}
                                    </span>
                                </div>

                                <div className="flex sm:h-9 sm:items-center">
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        aria-label={`Remove ${row.operator_label.trim() || `row ${index + 1}`}`}
                                        onClick={() => removeRow(row.key)}
                                        disabled={saving || (rows.length === 1 && blank)}
                                    >
                                        <X size={16} />
                                    </Button>
                                </div>
                            </div>
                        );
                    })}

                    <p className="text-xs text-muted-foreground">
                        Each clerk needs a name and cash, card, or both. Rows you leave
                        empty are ignored.
                    </p>

                    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
                        <Button variant="outline" size="sm" onClick={addRow} disabled={saving}>
                            <Plus size={14} /> Add another clerk
                        </Button>

                        <div className="flex items-center gap-3">
                            <span className="text-sm text-muted-foreground">
                                Total sales
                                {filledRows.length > 1 && (
                                    <span> · {filledRows.length} clerks</span>
                                )}
                            </span>
                            <span className="text-lg font-semibold tabular-nums">
                                {formatCurrency(rowsTotal)}
                            </span>
                        </div>
                    </div>
                </CardContent>
            </Card>

            {detailApplies ? (
                <DocketDetail
                    values={detailValues}
                    onChange={setValue}
                    confidence={confidence}
                    disabled={saving}
                />
            ) : (
                <p className="text-sm text-muted-foreground">
                    Drawer and GST figures are recorded per docket, so they are only
                    available when you are entering a single clerk.
                </p>
            )}

            {footer}
        </div>
    );
}
