"use client";

import React from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { PenLine } from "lucide-react";

import {
    Dialog, DialogContent, DialogBody, DialogHeader, DialogTitle, DialogDescription,
    DialogFooter, Button, Input, Label, NativeSelect, sheetHeaderClass,
} from "@/components/ui";
import { SignaturePad, SignaturePadHandle } from "@/components/ui/signature-pad";
import { RequiredMark } from "@/components/ui/required-mark";
import { TimeSearchPicker } from "@/components/ui/time-field";
import { apiPost, apiUpload } from "@/lib/api-client";
import { useIsMobile } from "@/hooks/use-mobile";
import { useBusinessTimezone } from "@/lib/timezone-context";
import { createBusinessTimestamp, getDateTimeForInput, getTimeInTimezone } from "@/lib/timezone-utils";
import { validateVisitorInput, VISITOR_TYPES, VISITOR_TYPE_LABELS, MAX_LENGTHS } from "@/lib/visitor-utils";
import { VisitorType } from "@/types/database";

interface RecordVisitorDialogProps {
    open: boolean;
    onClose: () => void;
    recordedByName?: string;
}

const emptyForm = {
    visitor_name: "",
    visitor_company: "",
    visitor_phone: "",
    visitor_type: "contractor" as VisitorType,
    visit_purpose: "",
    notes: "",
};

export function RecordVisitorDialog({ open, onClose, recordedByName }: RecordVisitorDialogProps) {
    const queryClient = useQueryClient();
    const { businessTimezone } = useBusinessTimezone();
    const isMobile = useIsMobile();
    const padRef = React.useRef<SignaturePadHandle>(null);

    const [form, setForm] = React.useState(emptyForm);
    const [arrival, setArrival] = React.useState({ date: "", time: "" });
    const [hasSignature, setHasSignature] = React.useState(false);

    // Default the arrival to now IN THE BUSINESS TIMEZONE, not the browser's.
    React.useEffect(() => {
        if (!open) return;
        setForm(emptyForm);
        setHasSignature(false);
        padRef.current?.clear();
        setArrival(getDateTimeForInput(new Date().toISOString(), businessTimezone));
    }, [open, businessTimezone]);

    const set = (key: keyof typeof emptyForm, value: string) =>
        setForm(prev => ({ ...prev, [key]: value }));

    const saveMutation = useMutation({
        mutationFn: async () => {
            const arrived_at = arrival.date && arrival.time
                ? createBusinessTimestamp(arrival.date, arrival.time, businessTimezone)
                : new Date().toISOString();

            let signature: { url: string; path: string } | null = null;

            if (hasSignature) {
                const blob = await padRef.current?.toBlob();
                if (!blob) throw new Error("The signature could not be read. Please sign again.");

                const fd = new FormData();
                fd.append("file", new File([blob], "visitor-signature.png", { type: "image/png" }));

                // Deliberately NOT best-effort. The compliance form warns and
                // continues on an upload failure; here that would save a record
                // claiming a signature it does not have. Abort instead.
                signature = await apiUpload<{ url: string; path: string }>(
                    "/upload/visitor-signature", fd
                );
            }

            const payload = {
                ...form,
                arrived_at,
                visitor_signature_url: signature?.url ?? null,
                visitor_signature_path: signature?.path ?? null,
            };

            // Same validator the API uses, so the wording cannot drift.
            const clientError = validateVisitorInput(payload);
            if (clientError) throw new Error(clientError);

            return apiPost("/visitor-logs", payload);
        },
        onSuccess: () => {
            toast.success("Visitor recorded");
            queryClient.invalidateQueries({ queryKey: ["visitor-logs"] });
            onClose();
        },
        onError: (err: any) => toast.error(err?.message || "Could not record the visitor"),
    });

    const busy = saveMutation.isPending;
    const nameFilled = form.visitor_name.trim() !== "";

    return (
        <Dialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
            <DialogContent variant="sheet" className="sm:max-w-155 sm:max-h-[92vh]">
                <DialogHeader className={sheetHeaderClass}>
                    <DialogTitle>Record a visitor</DialogTitle>
                    <DialogDescription>
                        Sign a non-employee into the venue.
                    </DialogDescription>
                </DialogHeader>

                {/*
                  The body scrolls, not the panel, so Save stays pinned above the
                  keyboard on a phone rather than sitting below a long form.
                */}
                <DialogBody className="space-y-4 py-3">
                    <div className="grid gap-4 sm:grid-cols-2">
                        <div className="space-y-1.5 sm:col-span-2">
                            <Label>Visitor name <RequiredMark filled={nameFilled} /></Label>
                            {/*
                              No autoFocus on a phone: it opens the keyboard over
                              the sheet before the form has been seen, and the
                              signature pad further down is what most people
                              reach for first when a visitor is standing there.
                            */}
                            <Input
                                autoFocus={!isMobile}
                                maxLength={MAX_LENGTHS.visitor_name}
                                value={form.visitor_name}
                                onChange={(e) => set("visitor_name", e.target.value)}
                                placeholder="Jordan Blake"
                            />
                        </div>

                        <div className="space-y-1.5">
                            <Label>Company</Label>
                            <Input
                                maxLength={MAX_LENGTHS.visitor_company}
                                value={form.visitor_company}
                                onChange={(e) => set("visitor_company", e.target.value)}
                                placeholder="Acme Refrigeration"
                            />
                        </div>

                        <div className="space-y-1.5">
                            <Label>Phone</Label>
                            {/*
                              Digits only, and deliberately NOT type="number".
                              A number input renders the spinner stepper, accepts
                              "e"/"+"/"-", and — fatally for AU numbers — drops
                              the leading zero, turning 0412 345 678 into
                              412345678. type="tel" + inputMode="numeric" gives
                              the numeric keypad on mobile with no stepper, and
                              the handler strips anything that is not a digit.
                            */}
                            <Input
                                type="tel"
                                inputMode="numeric"
                                autoComplete="tel"
                                maxLength={MAX_LENGTHS.visitor_phone}
                                value={form.visitor_phone}
                                onChange={(e) => set("visitor_phone", e.target.value.replace(/\D/g, ""))}
                                placeholder="0412345678"
                            />
                        </div>

                        <div className="space-y-1.5">
                            {/* Always filled — it ships with a default — so the
                                marker is never red, which is the honest signal. */}
                            <Label>Visitor type <RequiredMark filled={!!form.visitor_type} /></Label>
                            <NativeSelect
                                value={form.visitor_type}
                                onChange={(e) => set("visitor_type", e.target.value)}
                                className="sm:h-10"
                            >
                                {VISITOR_TYPES.map(t => (
                                    <option key={t} value={t}>{VISITOR_TYPE_LABELS[t]}</option>
                                ))}
                            </NativeSelect>
                        </div>

                        <div className="space-y-1.5">
                            <Label>Purpose of visit</Label>
                            <Input
                                maxLength={MAX_LENGTHS.visit_purpose}
                                value={form.visit_purpose}
                                onChange={(e) => set("visit_purpose", e.target.value)}
                                placeholder="Quarterly fridge service"
                            />
                        </div>

                        {/*
                          Two inputs rather than datetime-local: that control is
                          browser-local, so a mis-set device clock or a traveller
                          would silently file the visit against the wrong instant.
                        */}
                        <div className="space-y-1.5">
                            <Label>Arrival date <RequiredMark filled={!!arrival.date} /></Label>
                            <Input
                                type="date"
                                value={arrival.date}
                                onChange={(e) => setArrival(a => ({ ...a, date: e.target.value }))}
                            />
                        </div>
                        <div className="space-y-1.5">
                            <Label>Arrival time (24h) <RequiredMark filled={!!arrival.time} /></Label>
                            {/*
                              A searchable picker, not type="time": that control
                              renders in the BROWSER's locale, so an en-US machine
                              shows an AM/PM picker and no HTML/CSS/lang setting
                              can force 24-hour. Same control as the roster's
                              shift start/end fields. See components/ui/time-field.tsx.

                              "Now" resolves against the BUSINESS timezone, not the
                              device clock — a tablet set to the wrong zone would
                              otherwise file the visit at the wrong local time.
                            */}
                            <TimeSearchPicker
                                value={arrival.time}
                                disabled={busy}
                                onChange={(time) => setArrival(a => ({ ...a, time }))}
                                onSelectNow={() => setArrival(a => ({
                                    ...a,
                                    time: getTimeInTimezone(new Date().toISOString(), businessTimezone),
                                }))}
                            />
                        </div>
                    </div>

                    {/* ── Visitor signature ── */}
                    <div className="space-y-1.5">
                        <Label className="flex items-center gap-1.5">
                            <PenLine size={14} className="text-[hsl(var(--brand))]" />
                            Visitor signature
                        </Label>
                        <SignaturePad
                            ref={padRef}
                            onChange={setHasSignature}
                            disabled={busy}
                            label="Ask the visitor to sign inside the box"
                        />
                        <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                            Optional — a visitor who cannot sign is still recorded, without one.
                            {recordedByName && ` Recorded by ${recordedByName}.`}
                        </p>
                    </div>

                    <div className="space-y-1.5">
                        <Label>Notes</Label>
                        <textarea
                            rows={2}
                            maxLength={MAX_LENGTHS.notes}
                            value={form.notes}
                            onChange={(e) => set("notes", e.target.value)}
                            className="w-full rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-3 text-base sm:text-sm"
                            placeholder="Anything worth remembering about this visit"
                        />
                    </div>
                </DialogBody>

                <DialogFooter className="gap-2 border-t border-[hsl(var(--border))] pt-3 sm:border-0 sm:pt-0">
                    <Button
                        type="button"
                        variant="outline"
                        disabled={busy}
                        onClick={onClose}
                        className="h-11 sm:h-10"
                    >
                        Cancel
                    </Button>
                    <Button
                        type="button"
                        onClick={() => saveMutation.mutate()}
                        disabled={busy || !nameFilled}
                        className="h-11 sm:h-10"
                    >
                        {busy ? "Saving…" : "Save visitor"}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
