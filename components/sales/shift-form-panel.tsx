"use client";

import React from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { apiPost, apiPut } from "@/lib/api-client";
import { readFigures } from "@/lib/sales-engine";
import {
    ShiftReviewForm,
    emptyShiftValues,
    type ShiftFormValues,
    type FieldConfidence,
} from "./shift-review-form";
import { DocketUpload, type DocketDraft } from "./docket-upload";

/**
 * The shift form, for creating or correcting one shift.
 *
 * Both cases use one component because they are the same record and the same
 * validation — a separate edit form is how the two quietly diverge until
 * correcting a shift accepts something creating one would reject.
 *
 * Lives in a dialog rather than its own page: recording a shift is a small,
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

    const [values, setValues] = React.useState<ShiftFormValues>(() =>
        shift ? valuesFromShift(shift) : emptyShiftValues(),
    );
    const [date, setDate] = React.useState(shift?.trading_date ?? tradingDate);
    const [operatorLabel, setOperatorLabel] = React.useState(shift?.operator_label ?? "");
    const [notes, setNotes] = React.useState(shift?.notes ?? "");

    const [confidence, setConfidence] = React.useState<FieldConfidence | undefined>();
    const [docket, setDocket] = React.useState<DocketDraft | undefined>();

    const setValue = React.useCallback((name: string, value: string) => {
        setValues((prev) => ({ ...prev, [name]: value }));
    }, []);

    const invalidate = () => {
        queryClient.invalidateQueries({ queryKey: ["sales-summary"] });
        queryClient.invalidateQueries({ queryKey: ["sales-shifts"] });
        queryClient.invalidateQueries({ queryKey: ["sales"] });
    };

    /**
     * Pre-fills the form from an extracted docket.
     *
     * An unreadable image still attaches its photo and leaves the form blank —
     * the owner keys the shift in with the docket on screen beside them, which
     * is strictly better than no upload at all.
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

        if (draft.fields.trading_date?.value) setDate(String(draft.fields.trading_date.value));
        if (draft.fields.operator_label?.value) setOperatorLabel(String(draft.fields.operator_label.value));

        toast.success(
            draft.status === "needs_review"
                ? "Docket read — some figures need checking"
                : "Docket read — check the figures before saving",
        );
    };

    const save = useMutation({
        mutationFn: (payload: Record<string, unknown>) =>
            editing
                ? apiPut(`/sales/shifts/${shift!.shift_sale_id}`, payload)
                : apiPost("/sales/shifts", payload),
        onSuccess: () => {
            toast.success(editing ? "Shift updated" : "Shift recorded");
            invalidate();
            onSaved();
        },
        onError: (err: Error) =>
            toast.error(err.message || (editing ? "Could not update the shift" : "Could not record the shift")),
    });

    // A shift needs a clerk and at least one tender. Everything else is optional
    // — including the register and shift number, which the spreadsheet has never
    // had and which a summary entry legitimately leaves blank.
    const canSave =
        operatorLabel.trim() !== "" &&
        (values.cash_sales !== "" || values.eftpos_sales !== "");

    const handleSave = () => {
        // `readFigures` is the same function the route uses, so the client and
        // the server agree on which blank fields mean zero (cash, card, float —
        // NOT NULL columns) and which mean "not captured" (gross, nett, drawer,
        // GST — nullable). Deriving that here by hand would eventually send a
        // null at a NOT NULL column, and only on the edit path.
        //
        // Every field is sent explicitly, including nulls: on edit, omitting a
        // cleared field would silently keep its old value.
        const figures = readFigures(values) as unknown as Record<string, unknown>;

        save.mutate({
            trading_date: date,
            operator_label: operatorLabel.trim(),
            notes: notes.trim() || null,
            ...(editing
                ? {}
                : {
                    // Provenance is set at creation and never rewritten by an edit.
                    source: docket ? "image" : "manual",
                    register_number: docket?.fields?.register_number?.value ?? null,
                    shift_number: docket?.fields?.shift_number?.value ?? null,
                    shift_identifier: docket?.fields?.shift_identifier?.value ?? null,
                    receipt_number: docket?.fields?.receipt_number?.value ?? null,
                    image_bucket: docket?.image_bucket ?? null,
                    image_path: docket?.image_path ?? null,
                    extraction_payload: docket ? docket.fields : null,
                    extraction_confidence: docket ? confidence ?? null : null,
                }),
            ...figures,
        });
    };

    return (
        <div className="space-y-6">
            <ShiftReviewForm
                values={values}
                onChange={setValue}
                confidence={confidence}
                disabled={save.isPending}
                header={
                    <>
                        {DOCKET_PHOTO_ENABLED && !editing && (
                            <Card>
                                <CardHeader>
                                    <CardTitle className="text-base">Start from a photo</CardTitle>
                                    <p className="text-sm text-muted-foreground">
                                        Photograph the docket and the figures below fill in for you.
                                        Nothing is saved until you have checked them.
                                    </p>
                                </CardHeader>
                                <CardContent className="space-y-3">
                                    <DocketUpload onExtracted={applyDraft} disabled={save.isPending} />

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

                        <Card>
                            <CardHeader>
                                <CardTitle className="text-base">Shift</CardTitle>
                            </CardHeader>
                            <CardContent className="space-y-4">
                                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                                    <div>
                                        <Label htmlFor="trading_date">Date</Label>
                                        <Input
                                            id="trading_date"
                                            type="date"
                                            className="mt-1.5"
                                            value={date}
                                            onChange={(e) => setDate(e.target.value)}
                                            disabled={save.isPending}
                                        />
                                    </div>
                                    <div>
                                        <Label htmlFor="operator_label">Clerk</Label>
                                        <Input
                                            id="operator_label"
                                            className="mt-1.5"
                                            placeholder="Clerk 2"
                                            value={operatorLabel}
                                            onChange={(e) => setOperatorLabel(e.target.value)}
                                            disabled={save.isPending}
                                        />
                                        <p className="mt-1 text-xs text-muted-foreground">
                                            This becomes the clerk column in the sales view. For a
                                            shared drawer type it as one clerk — &ldquo;Clerk 1 and
                                            2&rdquo; then gets its own column.
                                        </p>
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
                                        disabled={save.isPending}
                                    />
                                </div>
                            </CardContent>
                        </Card>
                    </>
                }
            />

            <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={onCancel} disabled={save.isPending}>
                    Cancel
                </Button>
                <Button onClick={handleSave} disabled={!canSave || save.isPending}>
                    <Save size={16} />
                    {save.isPending ? "Saving…" : editing ? "Save changes" : "Save shift"}
                </Button>
            </div>
        </div>
    );
}
