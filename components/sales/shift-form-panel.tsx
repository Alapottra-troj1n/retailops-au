"use client";

import React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Save, Plus, X, Undo2, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RequiredMark } from "@/components/ui/required-mark";
import { DialogBody, DialogFooter } from "@/components/ui/dialog";
import { apiGet, apiPost, apiPut } from "@/lib/api-client";
import { clerkRowsFromReading } from "@/lib/sales-entry";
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
 * ENTRY ORDER, ALWAYS. Clerk 1, then Clerk 2, then Clerk 3 — the order the
 * venue numbers its drawers in and the order the owner's spreadsheet reads
 * across, so "Add another clerk" appends at the bottom and a row never moves
 * once it is on the day. The API sorts a day's shifts by created_at ascending
 * to match, which is also what stopped the rows reshuffling: the old tie-break
 * was shift_number, null on every hand-typed sale, so Postgres returned the
 * clerks in whatever order it liked and an update could reorder them.
 *
 * The same order reaches the calendar cell and the delete confirmation, because
 * all three read the one list.
 *
 * On save, each kind of row takes its own road: a changed saved row is a PUT
 * (partial — only the fields on the row, so a docket's drawer and GST figures
 * survive), a removed saved row goes through the bulk delete, and a filled new
 * row is a POST. They run in sequence, never in parallel: every write rebuilds
 * the day's rollup from all of that day's shifts, and two at once would race.
 *
 * PHOTO ENTRY appears when a real AI reader is configured (useDocketReading).
 */

/**
 * Docket photography shows only when the server has a real AI reader
 * (OpenRouter or Anthropic key). Without one the extractor falls back to a
 * stub that returns a fixed sample docket whatever the photo shows, which in
 * front of an owner would fill in plausible figures that are not theirs.
 * NEXT_PUBLIC_DOCKET_PHOTO_ENABLED=true still forces it on (development).
 */
function useDocketReading(): boolean {
    const forced = process.env.NEXT_PUBLIC_DOCKET_PHOTO_ENABLED === "true";
    const { data } = useQuery({
        queryKey: ["docket-reading-configured"],
        queryFn: () => apiGet<{ configured: boolean }>("/sales/dockets/extract"),
        staleTime: 10 * 60_000,
        enabled: !forced,
    });
    return forced || !!data?.configured;
}

/** A saved shift, as the list hands it back for editing. */
export interface ShiftRecord {
    shift_sale_id: string;
    trading_date: string;
    operator_label: string;
    notes: string | null;
    entered_by?: string | null;
    entered_by_employee_id?: string | null;
    entered_by_name?: string | null;
    entered_at?: string | null;
    submitted_at?: string | null;
    created_at?: string | null;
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

/** Which field of which row wants the caret once the dialog has settled. */
interface PendingFocus {
    key: string;
    field: "clerk" | "cash";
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

/** Cash plus card for a set of row fields, rounded once. */
function rowSum(fields: RowFields): number {
    return roundMoney(money(fields.cash_sales) + money(fields.eftpos_sales));
}

/** Fills the docket detail from a saved row — numbers become strings, nulls become blank. */
function valuesFromShift(shift: ShiftRecord): ShiftFormValues {
    const values = emptyShiftValues();
    for (const name of Object.keys(values)) values[name] = numberField(shift[name]);
    return values;
}

interface MoneyInputProps {
    id: string;
    value: string;
    onChange: (value: string) => void;
    disabled?: boolean;
    invalid?: boolean;
    className?: string;
    /** Struck through while the row is waiting to be removed. */
    struck?: boolean;
}

/**
 * A takings field, set like a ledger cell: the dollar sign pinned to the left
 * edge, the figure right-aligned in tabular numerals so a column of them lines
 * up on the decimal point.
 *
 * `type="number"` is kept because it earns the numeric keypad on a phone, which
 * is where most of these are typed. Its two desktop habits are not acceptable
 * on a form that records money, so both are removed: the spinner arrows, which
 * offer to nudge a day's takings by a cent per click, and the wheel, which
 * changes a focused field silently while the owner is only trying to scroll
 * past it to the row below.
 */
function MoneyInput({ id, value, onChange, disabled, invalid, className, struck }: MoneyInputProps) {
    return (
        <div className={cn("relative", className)}>
            <span
                aria-hidden
                className={cn(
                    "pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2 text-sm",
                    disabled
                        ? "text-[hsl(var(--muted-foreground))]/50"
                        : "text-[hsl(var(--muted-foreground))]",
                )}
            >
                $
            </span>
            <Input
                id={id}
                type="number"
                inputMode="decimal"
                step="0.01"
                value={value}
                disabled={disabled}
                aria-invalid={invalid || undefined}
                onChange={(e) => onChange(e.target.value)}
                onWheel={(e) => e.currentTarget.blur()}
                className={cn(
                    "pl-7 text-right tabular-nums",
                    "[appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none",
                    struck && "line-through",
                )}
            />
        </div>
    );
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
 * DialogContent. The `<form>` between them is what makes Enter save from any
 * field, which is how a keypad-heavy entry screen is expected to behave; it
 * carries the flex sizing through so the body still scrolls under the footer.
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
    const docketReading = useDocketReading();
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
        // when the owner arrived through Add. It goes at the END, after the
        // clerks already recorded: it is the next clerk of the day, and the
        // number it is given (Clerk 3 on a two-clerk day) only reads correctly
        // where the sequence puts it.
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

    /**
     * Where the caret goes, as one queue rather than three focus effects.
     *
     * On open: the clicked clerk's cash figure when the calendar named one, or
     * the blank row's cash figure when there is one to type into. Nothing at
     * all when the grid's pencil opened the whole day — it named no clerk, so
     * selecting one clerk's cash would put a real figure one keystroke from
     * being overwritten.
     *
     * Afterwards: whatever "Add another clerk" just created.
     */
    const [pendingFocus, setPendingFocus] = React.useState<PendingFocus | null>(() => {
        if (focusShiftId) return { key: `${uid}-saved-${focusShiftId}`, field: "cash" };
        if (records.length === 0 || startWithNewRow) return { key: `${uid}-init`, field: "cash" };
        return null;
    });

    React.useEffect(() => {
        if (!pendingFocus) return;
        // Radix moves focus into the dialog as it opens, so a focus set in the
        // same tick is taken back off us.
        const id = window.setTimeout(() => {
            const el = document.getElementById(
                `${pendingFocus.key}-${pendingFocus.field}`,
            ) as HTMLInputElement | null;
            el?.focus();
            el?.select();
            // Cleared HERE, not beside the setTimeout above: clearing it there
            // re-runs this effect immediately, and the cleanup of the previous
            // run cancels the timer before it can ever fire.
            setPendingFocus(null);
        }, 60);
        return () => window.clearTimeout(id);
    }, [pendingFocus]);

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
        // Appended, never prepended: the row is "Clerk 3" and it belongs after
        // Clerk 2. The caret follows it down so the sequence costs nothing to
        // keep — that is what the prepend was buying, and this buys it without
        // renumbering the day.
        setRows((prev) => [...prev, row]);
        setPendingFocus({ key: row.key, field: "clerk" });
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

    /**
     * Puts one saved row back the way it was found.
     *
     * Cancel is all-or-nothing, which on a four-clerk day makes a single
     * mistyped figure cost every correction typed beside it. On the lone-clerk
     * day the drawer and GST detail belongs to that same record, so it is
     * restored with it.
     */
    const revertRow = (key: string) => {
        const target = rows.find((r) => r.key === key);
        if (!target?.original) return;
        setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...r.original! } : r)));
        if (originalValues && target.shift_sale_id === singleSaved?.shift_sale_id) {
            setValues(originalValues);
        }
    };

    const invalidate = () => {
        queryClient.invalidateQueries({ queryKey: ["sales-summary"] });
        queryClient.invalidateQueries({ queryKey: ["sales-shifts"] });
        queryClient.invalidateQueries({ queryKey: ["sales"] });
    };

    /**
     * Pre-fills the form from a docket photo, read as soon as it is chosen.
     *
     * One photo can hold several clerk dockets; each becomes a row. Cash sales
     * is the clerk's SAFE DROP — the cash actually picked up — and the note
     * says how it compares with the POS cash ("Safe drop was short by $1.00 …").
     * The rows fill the blank new rows first, then are added after them; saved
     * clerks are never touched. The drawer and GST detail is filled only when
     * the photo held one clerk, since it describes a single drawer.
     */
    const applyDraft = (draft: DocketDraft) => {
        setDocket(draft);

        if (draft.status === "unreadable") {
            toast.warning(draft.warnings[0] ?? "The docket could not be read — enter the figures by hand.");
            return;
        }

        const read = clerkRowsFromReading(draft.clerks, draft.fields);
        if (read.length === 0) {
            toast.warning("No clerk figures were found on that photo — enter them by hand.");
            return;
        }

        if (read.length === 1) {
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
        }

        // Keys minted here in the handler, never inside an updater (see addRow).
        const blanks = rows.filter((r) => !r.shift_sale_id && !r.removed && isBlankRow(r));
        const kept = rows.filter((r) => !blanks.includes(r));
        const filled = read.map((c, i): ClerkRow => ({
            ...(blanks[i] ?? makeRow(kept.length + i + alreadyOnDay.length)),
            operator_label: c.operator_label,
            cash_sales: c.cash_sales,
            eftpos_sales: c.eftpos_sales,
            notes: c.notes,
        }));
        setRows([...kept, ...filled]);

        if (draft.fields.trading_date?.value) setDate(String(draft.fields.trading_date.value));

        toast.success(
            read.length > 1
                ? `${read.length} clerks read — check the figures before saving`
                : draft.status === "needs_review"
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

    /**
     * Has this saved row itself been edited?
     *
     * Deliberately excludes `dateMoved`, which changes every row on the day at
     * once: marking all of them "changed" and offering each an undo that cannot
     * undo the date would be a lie. The date has its own line of copy for that.
     */
    const rowEdited = (row: ClerkRow): boolean =>
        !!row.shift_sale_id &&
        !!row.original &&
        (!sameFields(row, row.original) ||
            (detailApplies && detailChanged && row.shift_sale_id === singleSaved?.shift_sale_id));

    const changedSaved = savedRows.filter((r) => dateMoved || rowEdited(r));

    // The rows that must be complete: every saved row still on the day, and
    // every new row someone has started.
    const rowsInPlay = [...savedRows, ...filledNew];

    /** A row in play with a name but no tender at all — the one blocking state. */
    const rowMissingTender = (row: ClerkRow): boolean =>
        rowsInPlay.includes(row) &&
        row.cash_sales.trim() === "" &&
        row.eftpos_sales.trim() === "";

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

    const dayTotal = roundMoney(rowsInPlay.reduce((sum, r) => sum + rowSum(r), 0));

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

            // In the order they appear on screen, so created_at ends up in the
            // same sequence as the rows and the day reads back exactly as it
            // was typed.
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

    // Clerk · Cash · Card · Notes · Total · Actions. Total is wide enough for
    // "was $4,780.00" underneath the figure; Actions for two icon buttons,
    // since a changed row offers undo as well as remove.
    const gridCols =
        "sm:grid-cols-[minmax(0,1.15fr)_minmax(0,0.8fr)_minmax(0,0.8fr)_minmax(0,1.05fr)_6.5rem_5rem]";

    return (
        <form
            className="flex min-h-0 flex-1 flex-col"
            onSubmit={(e) => {
                e.preventDefault();
                if (canSave && !saving) save.mutate();
            }}
        >
        <DialogBody className="space-y-6 py-5">
            {docketReading && records.length === 0 && (
                <section className="space-y-3">
                    <h3 className="text-sm font-semibold text-[hsl(var(--foreground))]">Start from a photo</h3>
                    <p className="text-xs text-[hsl(var(--muted-foreground))]">
                        Photograph the dockets (several clerks in one photo is fine). Each clerk fills a row, with the safe drop as cash sales. Nothing is saved until you have checked it.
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
                    {/* Only on the way in. On an existing day the heading above
                        has already said how many clerks are recorded, and a
                        paragraph explaining what a row is would be read past
                        every single time a figure needs correcting. */}
                    {records.length === 0 && (
                        <p className="mt-0.5 text-xs text-[hsl(var(--muted-foreground))]">
                            One row per clerk — rename any of them if your venue uses names. For a shared drawer type it as one clerk; &ldquo;Clerk 1 and 2&rdquo; then gets its own column in the sales view.
                        </p>
                    )}
                </div>

                {/* Column headings on wide screens; each input keeps its own label
                    below that, so the narrow layout is never four unlabelled boxes. */}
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
                        const saved = !!row.shift_sale_id;
                        const focused = saved && row.shift_sale_id === focusShiftId;
                        const edited = rowEdited(row);
                        const rowClerkOk = blank || row.operator_label.trim() !== "";
                        const missingTender = rowMissingTender(row);
                        const rowTenderOk = blank || !missingTender;
                        const disabled = saving || !!row.removed;
                        const name = row.operator_label.trim() || "this clerk";

                        /*
                          What the Total column says beneath the figure.

                          Nothing at rest. The row used to carry a permanent
                          "SAVED" eyebrow under every clerk's name, which told
                          the owner what they already knew and pushed the rows
                          apart to say it. A row only has something to report
                          once it has been touched — and the useful thing to
                          report is what the figure WAS.
                        */
                        const wasTotal = row.original ? rowSum(row.original) : null;
                        const note = row.removed
                            ? "Removing"
                            : edited
                                ? wasTotal !== null && wasTotal !== rowTotal
                                    ? `was ${formatCurrency(wasTotal)}`
                                    : "Changed"
                                : null;

                        return (
                            <div
                                key={row.key}
                                className={cn(
                                    // A bordered block per clerk on a phone, where
                                    // four stacked fields otherwise run into the next
                                    // clerk's four with nothing to say where one ends.
                                    // On a wide screen the clerks are already a table,
                                    // so the block dissolves back into a grid row.
                                    "grid grid-cols-2 items-start gap-3 rounded-xl border border-[hsl(var(--border))] p-3",
                                    "sm:rounded-lg sm:border-0 sm:p-0",
                                    gridCols,
                                    focused &&
                                        "border-[hsl(var(--brand))]/40 bg-[hsl(var(--brand-light))]/60 sm:-mx-2 sm:bg-[hsl(var(--brand-light))]/40 sm:px-2 sm:py-2 sm:ring-1 sm:ring-inset sm:ring-[hsl(var(--brand))]/30",
                                    // A wash, not the old 60% opacity: dimming a row
                                    // takes its contrast down with it, and rose says
                                    // what is about to happen where grey only says
                                    // "inactive".
                                    row.removed &&
                                        "border-[hsl(var(--danger))]/40 bg-[hsl(var(--danger-light))] sm:-mx-2 sm:px-2 sm:py-2",
                                )}
                            >
                                <div className="col-span-2 sm:col-span-1">
                                    <Label htmlFor={`${row.key}-clerk`} className="flex items-center gap-1 sm:sr-only">
                                        Clerk <RequiredMark filled={rowClerkOk} />
                                    </Label>
                                    <Input
                                        id={`${row.key}-clerk`}
                                        className={cn("mt-1.5 sm:mt-0", row.removed && "line-through")}
                                        placeholder="Clerk name"
                                        value={row.operator_label}
                                        onChange={(e) => setRow(row.key, "operator_label", e.target.value)}
                                        disabled={disabled}
                                    />
                                    {(() => {
                                        const rec = records.find((r) => r.shift_sale_id === row.shift_sale_id);
                                        if (!rec || (!rec.entered_by_name && !rec.submitted_at && !rec.created_at)) return null;
                                        const stamp = rec.entered_at || rec.submitted_at || rec.created_at;
                                        return (
                                            <p className="mt-1 text-[11px] text-[hsl(var(--muted-foreground))] truncate">
                                                {rec.entered_by_name ? `Entered by ${rec.entered_by_name}` : "Entered"}
                                                {stamp && (
                                                    <> · {new Date(stamp).toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit", hour12: true })}</>
                                                )}
                                            </p>
                                        );
                                    })()}
                                </div>

                                <div>
                                    <Label htmlFor={`${row.key}-cash`} className="flex items-center gap-1 sm:sr-only">
                                        Cash sales <RequiredMark filled={rowTenderOk} />
                                    </Label>
                                    <MoneyInput
                                        id={`${row.key}-cash`}
                                        className="mt-1.5 sm:mt-0"
                                        value={row.cash_sales}
                                        onChange={(v) => setRow(row.key, "cash_sales", v)}
                                        disabled={disabled}
                                        invalid={missingTender}
                                        struck={row.removed}
                                    />
                                </div>

                                <div>
                                    <Label htmlFor={`${row.key}-card`} className="flex items-center gap-1 sm:sr-only">
                                        Card sales <RequiredMark filled={rowTenderOk} />
                                    </Label>
                                    <MoneyInput
                                        id={`${row.key}-card`}
                                        className="mt-1.5 sm:mt-0"
                                        value={row.eftpos_sales}
                                        onChange={(v) => setRow(row.key, "eftpos_sales", v)}
                                        disabled={disabled}
                                        invalid={missingTender}
                                        struck={row.removed}
                                    />
                                </div>

                                <div className="col-span-2 sm:col-span-1">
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

                                <div className="min-w-0 sm:flex sm:h-10 sm:flex-col sm:justify-center">
                                    <span className="text-[10px] font-black uppercase tracking-widest text-[hsl(var(--muted-foreground))] sm:hidden">
                                        Total
                                    </span>
                                    <span
                                        className={cn(
                                            "block text-sm font-medium tabular-nums sm:text-right",
                                            (blank || row.removed) && "text-[hsl(var(--muted-foreground))]",
                                            row.removed && "line-through",
                                        )}
                                    >
                                        {blank ? "—" : formatCurrency(rowTotal)}
                                    </span>
                                    {note && (
                                        <span
                                            className={cn(
                                                "block text-[11px] tabular-nums sm:text-right",
                                                row.removed
                                                    ? "text-[hsl(var(--danger-fg))]"
                                                    : "text-[hsl(var(--warning-fg))]",
                                            )}
                                        >
                                            {note}
                                        </span>
                                    )}
                                </div>

                                <div className="flex items-center justify-end gap-0.5 sm:h-10">
                                    {/* Offered only once there is something to put
                                        back, so the row is two controls wide only
                                        when it needs to be. */}
                                    {edited && !row.removed && (
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="icon"
                                            // 44px on a phone, per the project's
                                            // tap-target rule; back to the row's
                                            // own 36px line on a wide screen.
                                            className="h-11 w-11 sm:h-9 sm:w-9"
                                            aria-label={`Undo changes to ${name}`}
                                            title={`Undo changes to ${name}`}
                                            onClick={() => revertRow(row.key)}
                                            disabled={saving}
                                        >
                                            <RotateCcw size={16} />
                                        </Button>
                                    )}
                                    {/* ONE button that changes, never two that
                                        swap: rendering a separate "Keep" button
                                        for the removed state destroyed the node
                                        the click had just focused, so removing a
                                        clerk from the keyboard dropped you back
                                        at the top of the dialog and you could
                                        not undo it with the next keystroke. */}
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size={row.removed ? "sm" : "icon"}
                                        className={cn(
                                            "h-11 sm:h-9",
                                            row.removed
                                                ? "gap-1 px-2 text-xs"
                                                : "w-11 sm:w-9 hover:bg-[hsl(var(--danger-light))] hover:text-[hsl(var(--danger-fg))] focus-visible:text-[hsl(var(--danger-fg))]",
                                        )}
                                        aria-label={
                                            row.removed
                                                ? `Keep ${name}`
                                                : saved
                                                    ? `Remove ${name} from this day`
                                                    : "Clear this row"
                                        }
                                        title={
                                            saved && !canDelete && !row.removed
                                                ? "You cannot delete recorded sales"
                                                : undefined
                                        }
                                        onClick={() => removeRow(row.key)}
                                        disabled={
                                            saving ||
                                            (!row.removed && saved && !canDelete) ||
                                            (!saved && activeRows.length === 1 && blank)
                                        }
                                    >
                                        {row.removed ? (
                                            <>
                                                <Undo2 size={14} /> Keep
                                            </>
                                        ) : (
                                            <X size={16} />
                                        )}
                                    </Button>
                                </div>
                            </div>
                        );
                    })}
                </div>

                {/* Only while there is a new row it could be about. */}
                {newRows.length > 0 && (
                    <p className="text-xs text-[hsl(var(--muted-foreground))]">
                        Each clerk needs a name and cash, card, or both. New rows you leave empty are ignored.
                    </p>
                )}

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[hsl(var(--border))] pt-4">
                    <Button type="button" variant="outline" size="sm" className="h-11 sm:h-9" onClick={addRow} disabled={saving}>
                        <Plus size={14} /> Add another clerk
                    </Button>
                    {/* Only once the day has clerks to add UP. With one clerk the
                        day total is that clerk's total, printed again seventy
                        pixels below itself, and a repeated figure invites the
                        reader to look for the difference between them. */}
                    {rowsInPlay.length > 1 && (
                        <div className="flex items-baseline gap-3">
                            <span className="text-sm text-[hsl(var(--muted-foreground))]">
                                Day total · {rowsInPlay.length} clerks
                            </span>
                            <span className="text-xl font-bold tabular-nums tracking-tight">
                                {formatCurrency(dayTotal)}
                            </span>
                        </div>
                    )}
                </div>
            </section>

            {detailApplies ? (
                <DocketDetail values={detailValues} onChange={setValue} confidence={confidence} disabled={saving} />
            ) : (
                <p className="border-t border-[hsl(var(--border))] pt-4 text-xs text-[hsl(var(--muted-foreground))]">
                    Drawer and GST figures are recorded per docket, so they are only available when the day has a single clerk.
                </p>
            )}

        </DialogBody>

        {/* Pinned under the scrolling body: on a long day the Save button must
            never be somewhere below the fold. The status line sits ABOVE the
            buttons on a phone — DialogFooter reverses its children there, so a
            plain flex-col is what puts it back in reading order. */}
        <DialogFooter className="flex-col items-stretch gap-3 border-t border-[hsl(var(--border))] sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 text-xs text-[hsl(var(--muted-foreground))]">
                {rowError && rowsInPlay.length > 0 ? (
                    <span className="text-sm text-[hsl(var(--warning-fg))]">{rowError}</span>
                ) : (
                    changeSummary || (records.length > 0 ? "No changes yet" : "")
                )}
            </div>
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:shrink-0">
                <Button type="button" variant="outline" className="h-11 sm:h-10" onClick={onCancel} disabled={saving}>
                    Cancel
                </Button>
                <Button type="submit" className="h-11 sm:h-10" disabled={!canSave || saving} loading={saving}>
                    {!saving && <Save size={16} />}
                    {saveLabel}
                </Button>
            </div>
        </DialogFooter>
        </form>
    );
}
