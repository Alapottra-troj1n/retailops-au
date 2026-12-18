"use client";

import React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Camera, Check, Loader2, PenLine, Plus, Sparkles, X } from "lucide-react";

import {
    Dialog, DialogContent, DialogBody, DialogHeader, DialogTitle, DialogDescription,
    DialogFooter, Button, Input, Label, NativeSelect, sheetHeaderClass,
} from "@/components/ui";
import { SignaturePad, SignaturePadHandle } from "@/components/ui/signature-pad";
import { ConfirmationModal } from "@/components/ui/confirmation-modal";
import { PhotoViewer } from "@/components/ui/photo-viewer";
import { RequiredMark } from "@/components/ui/required-mark";
import { TimeSearchPicker } from "@/components/ui/time-field";
import { apiGet, apiPost, apiUpload } from "@/lib/api-client";
import { downscale } from "@/components/sales/docket-upload";
import type { ExtractedVisitor } from "@/lib/visitor-extract";
import { cn } from "@/lib/utils";
import { useIsMobile } from "@/hooks/use-mobile";
import { useBusinessTimezone } from "@/lib/timezone-context";
import { createBusinessTimestamp, getDateTimeForInput, getTimeInTimezone } from "@/lib/timezone-utils";
import { validateVisitorInput, VISITOR_TYPES, VISITOR_TYPE_LABELS, MAX_LENGTHS, MAX_VISITOR_ATTACHMENTS } from "@/lib/visitor-utils";
import { VisitorType } from "@/types/database";

interface RecordVisitorDialogProps {
    open: boolean;
    onClose: () => void;
    recordedByName?: string;
}

/** A photo attached in the form: kept on the device until Save, then uploaded once. */
interface AttachedPhoto {
    id: string;
    file: File;
    preview: string;
    /** Set once uploaded, so recording the next visitor from the same photos reuses it. */
    path: string | null;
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

    // ── Photos (migration 068) ──
    // Kept on the phone until Save, then uploaded once; the same photos go on
    // every visitor recorded from them (a visitor-book page with several people).
    const [photos, setPhotos] = React.useState<AttachedPhoto[]>([]);
    /** The photo open full size, and the one waiting for its remove to be confirmed. */
    const [viewAt, setViewAt] = React.useState<number | null>(null);
    const [photoToRemove, setPhotoToRemove] = React.useState<{ id: string; index: number } | null>(null);
    const [preparing, setPreparing] = React.useState(false);
    const [reading, setReading] = React.useState(false);
    const [readNote, setReadNote] = React.useState<{ tone: "ok" | "warn"; text: string } | null>(null);
    /** Visitors the AI found on the photos; more than one = a visitor-book page. */
    const [found, setFound] = React.useState<ExtractedVisitor[]>([]);
    const [chosen, setChosen] = React.useState<number | null>(null);
    const [savedFound, setSavedFound] = React.useState<Set<number>>(() => new Set());
    const fileRef = React.useRef<HTMLInputElement>(null);

    const { data: readerInfo } = useQuery({
        queryKey: ["visitor-extract-configured"],
        queryFn: () => apiGet<{ configured: boolean }>("/visitor-logs/extract"),
        enabled: open,
        staleTime: 10 * 60 * 1000,
    });
    const canRead = !!readerInfo?.configured;

    const resetVisitorFields = React.useCallback(() => {
        setForm(emptyForm);
        setHasSignature(false);
        padRef.current?.clear();
        setArrival(getDateTimeForInput(new Date().toISOString(), businessTimezone));
    }, [businessTimezone]);

    // Default the arrival to now IN THE BUSINESS TIMEZONE, not the browser's.
    React.useEffect(() => {
        if (!open) return;
        resetVisitorFields();
        setPhotos([]);
        setReadNote(null);
        setFound([]);
        setChosen(null);
        setSavedFound(new Set());
    }, [open, resetVisitorFields]);

    // Free the previews' memory when they leave the form.
    const photosRef = React.useRef(photos);
    photosRef.current = photos;
    React.useEffect(() => () => photosRef.current.forEach(p => URL.revokeObjectURL(p.preview)), []);

    const set = (key: keyof typeof emptyForm, value: string) =>
        setForm(prev => ({ ...prev, [key]: value }));

    /** Fill the form from one visitor the AI found. Only what it read; the rest stays. */
    const fillFrom = React.useCallback((v: ExtractedVisitor) => {
        setForm(prev => ({
            ...prev,
            visitor_name: v.visitor_name ?? prev.visitor_name,
            visitor_company: v.visitor_company ?? prev.visitor_company,
            visitor_phone: v.visitor_phone ?? prev.visitor_phone,
            visitor_type: v.visitor_type ?? prev.visitor_type,
            visit_purpose: v.visit_purpose ?? prev.visit_purpose,
            notes: v.notes ?? prev.notes,
        }));
        if (v.arrived_time) setArrival(a => ({ ...a, time: v.arrived_time! }));
    }, []);

    const readPhotos = async (list: AttachedPhoto[]) => {
        if (!canRead || list.length === 0) return;
        setReading(true);
        setReadNote(null);
        try {
            const fd = new FormData();
            list.forEach(p => fd.append("files", p.file));
            const result = await apiUpload<{ status: string; visitors: ExtractedVisitor[]; warnings: string[] }>(
                "/visitor-logs/extract", fd
            );
            const visitors = result.visitors ?? [];
            setFound(visitors);
            setSavedFound(new Set());
            if (visitors.length > 0) {
                setChosen(0);
                fillFrom(visitors[0]);
                setReadNote({
                    tone: result.warnings?.length ? "warn" : "ok",
                    text: result.warnings?.[0]
                        ?? (visitors.length > 1
                            ? `Found ${visitors.length} visitors. The first is filled in: check it, save, then pick the next.`
                            : "Filled in from the photo. Check the details before saving."),
                });
            } else {
                setChosen(null);
                setReadNote({ tone: "warn", text: result.warnings?.[0] ?? "No visitor details were found. Fill in the form by hand." });
            }
        } catch (err: unknown) {
            setReadNote({ tone: "warn", text: (err instanceof Error && err.message) || "The photos could not be read. Fill in the form by hand." });
        } finally {
            setReading(false);
        }
    };

    const addPhotos = async (files: FileList | null) => {
        if (!files || files.length === 0) return;
        const room = MAX_VISITOR_ATTACHMENTS - photos.length;
        const picked = Array.from(files).slice(0, room);
        if (files.length > room) toast.warning(`Up to ${MAX_VISITOR_ATTACHMENTS} photos per visitor.`);
        setPreparing(true);
        try {
            const added: AttachedPhoto[] = [];
            for (const f of picked) {
                const blob = await downscale(f);
                const file = new File([blob], "visitor-photo.jpg", { type: "image/jpeg" });
                added.push({ id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, file, preview: URL.createObjectURL(blob), path: null });
            }
            const next = [...photos, ...added];
            setPhotos(next);
            // Read straight away, like the sales receipt: every photo together,
            // so a card and a docket of one visit combine into one visitor.
            void readPhotos(next);
        } catch (err: unknown) {
            toast.error((err instanceof Error && err.message) || "That photo could not be added.");
        } finally {
            setPreparing(false);
            if (fileRef.current) fileRef.current.value = "";
        }
    };

    const removePhoto = (id: string) => {
        setPhotos(prev => {
            const gone = prev.find(p => p.id === id);
            if (gone) URL.revokeObjectURL(gone.preview);
            return prev.filter(p => p.id !== id);
        });
    };

    const pickFound = (i: number) => {
        setChosen(i);
        // A fresh form for the next person: their own name, phone, signature.
        resetVisitorFields();
        fillFrom(found[i]);
    };

    const saveMutation = useMutation({
        mutationFn: async () => {
            const arrived_at = arrival.date && arrival.time
                ? createBusinessTimestamp(arrival.date, arrival.time, businessTimezone)
                : new Date().toISOString();

            let signature: { url: string; path: string } | null = null;

            // Photos: uploaded once, then reused for every visitor recorded from them.
            const uploaded: AttachedPhoto[] = [];
            for (const p of photos) {
                if (p.path) { uploaded.push(p); continue; }
                const fd = new FormData();
                fd.append("file", p.file);
                const { path } = await apiUpload<{ path: string }>("/upload/visitor-attachment", fd);
                uploaded.push({ ...p, path });
            }
            if (uploaded.length > 0) setPhotos(uploaded);
            const attachment_paths = uploaded.map(p => p.path!).filter(Boolean);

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
                ...(attachment_paths.length > 0 ? { attachment_paths } : {}),
            };

            // Same validator the API uses, so the wording cannot drift.
            const clientError = validateVisitorInput(payload);
            if (clientError) throw new Error(clientError);

            return apiPost("/visitor-logs", payload);
        },
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["visitor-logs"] });
            // A visitor-book page: stay open for the next person on it.
            const done = new Set(savedFound);
            if (chosen !== null) done.add(chosen);
            const nextIndex = found.findIndex((_, i) => !done.has(i));
            if (found.length > 1 && nextIndex !== -1) {
                setSavedFound(done);
                const left = found.length - done.size;
                toast.success(`${form.visitor_name || "Visitor"} recorded. ${left} more from the photo.`);
                pickFound(nextIndex);
                return;
            }
            toast.success("Visitor recorded");
            onClose();
        },
        onError: (err: any) => toast.error(err?.message || "Could not record the visitor"),
    });

    const busy = saveMutation.isPending || preparing;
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
                    {/* ── Photos: attach, and (when a reader is set up) fill the form from them ── */}
                    <div className="space-y-2 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--muted))]/30 p-3">
                        <div className="flex items-start gap-2">
                            <Camera size={16} className="mt-0.5 shrink-0 text-[hsl(var(--brand))]" aria-hidden="true" />
                            <div className="min-w-0">
                                <p className="text-sm font-semibold text-[hsl(var(--foreground))]">Attach photos <span className="font-normal text-[hsl(var(--muted-foreground))]">(optional)</span></p>
                                <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                    Delivery docket, invoice, business card, work order, ID card or a visitor book page.
                                    {canRead ? " The details fill in for you." : ""} Kept for 30 days.
                                </p>
                            </div>
                        </div>

                        <div className="flex flex-wrap gap-2">
                            {photos.map((p, i) => (
                                <div key={p.id} className="relative h-24 w-[4.5rem] overflow-hidden rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--muted))]">
                                    <button type="button" onClick={() => setViewAt(i)} aria-label={`View attached photo ${i + 1}`} className="block h-full w-full cursor-zoom-in focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[hsl(var(--ring))]">
                                        {/* eslint-disable-next-line @next/next/no-img-element */}
                                        <img src={p.preview} alt={`Attached photo ${i + 1}`} className={cn("h-full w-full object-cover", reading && "opacity-60")} />
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setPhotoToRemove({ id: p.id, index: i + 1 })}
                                        disabled={busy || reading}
                                        aria-label={`Remove photo ${i + 1}`}
                                        className="absolute right-0 top-0 flex h-9 w-9 items-start justify-end p-1 disabled:opacity-40"
                                    >
                                        <span className="flex h-6 w-6 items-center justify-center rounded-full bg-black/60 text-white hover:bg-rose-600">
                                            <X size={14} aria-hidden="true" />
                                        </span>
                                    </button>
                                </div>
                            ))}
                            {photos.length < MAX_VISITOR_ATTACHMENTS && (
                                <button
                                    type="button"
                                    onClick={() => fileRef.current?.click()}
                                    disabled={busy || reading}
                                    className="flex h-24 w-[4.5rem] flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-[hsl(var(--brand))]/60 text-[hsl(var(--brand))] transition-colors hover:bg-[hsl(var(--brand-light))] disabled:opacity-50"
                                    aria-label="Add a photo"
                                >
                                    {preparing ? <Loader2 size={18} className="animate-spin" aria-hidden="true" /> : <Plus size={18} aria-hidden="true" />}
                                    <span className="text-[11px] font-medium">Add photo</span>
                                </button>
                            )}
                            <input
                                ref={fileRef}
                                type="file"
                                accept="image/*"
                                multiple
                                className="hidden"
                                onChange={(e) => void addPhotos(e.target.files)}
                            />
                        </div>

                        <div role="status" aria-live="polite">
                            {reading && (
                                <p className="flex items-center gap-1.5 text-xs font-medium text-[hsl(var(--brand))]">
                                    <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                                    Reading {photos.length === 1 ? "the photo" : `${photos.length} photos`}…
                                </p>
                            )}
                            {!reading && readNote && (
                                <p className={cn(
                                    "flex items-start gap-1.5 text-xs font-medium",
                                    readNote.tone === "ok" ? "text-[hsl(var(--success-fg))]" : "text-[hsl(var(--warning-fg))]"
                                )}>
                                    <Sparkles size={13} className="mt-px shrink-0" aria-hidden="true" />
                                    <span>{readNote.text}</span>
                                </p>
                            )}
                            {!reading && !readNote && photos.length > 0 && canRead && (
                                <button
                                    type="button"
                                    onClick={() => void readPhotos(photos)}
                                    className="text-xs font-semibold text-[hsl(var(--brand))] hover:underline"
                                >
                                    Read the photos again
                                </button>
                            )}
                        </div>

                        {/* A visitor-book page: every person found, one tap fills the form. */}
                        {found.length > 1 && (
                            <div className="space-y-1.5">
                                <p className="text-xs font-medium text-[hsl(var(--muted-foreground))]">
                                    Visitors on the photo ({savedFound.size} of {found.length} recorded):
                                </p>
                                <div className="flex flex-wrap gap-1.5">
                                    {found.map((v, i) => {
                                        const saved = savedFound.has(i);
                                        return (
                                            <button
                                                key={i}
                                                type="button"
                                                disabled={saved || busy}
                                                onClick={() => pickFound(i)}
                                                className={cn(
                                                    "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
                                                    saved
                                                        ? "border-[hsl(var(--success))]/30 bg-[hsl(var(--success-light))] text-[hsl(var(--success-fg))]"
                                                        : chosen === i
                                                            ? "border-[hsl(var(--brand))] bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))]"
                                                            : "border-[hsl(var(--border))] bg-[hsl(var(--card))] hover:border-[hsl(var(--brand))]/50"
                                                )}
                                            >
                                                {saved && <Check size={12} aria-hidden="true" />}
                                                {v.visitor_name || v.visitor_company || `Visitor ${i + 1}`}
                                                {v.arrived_time ? ` · ${v.arrived_time}` : ""}
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>
                        )}
                    </div>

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

            <PhotoViewer
                photos={photos.map((p, i) => ({ src: p.preview, label: `Attached photo ${i + 1}` }))}
                openAt={viewAt}
                onClose={() => setViewAt(null)}
                title="Attached photo"
            />
            <ConfirmationModal
                isOpen={photoToRemove !== null}
                onClose={() => setPhotoToRemove(null)}
                onConfirm={() => {
                    if (photoToRemove) removePhoto(photoToRemove.id);
                    setPhotoToRemove(null);
                }}
                variant="danger"
                title={`Remove photo ${photoToRemove?.index ?? ""}?`}
                description="It will not be saved with this visitor. Details already filled in from it stay as they are."
                confirmLabel="Remove photo"
            />
        </Dialog>
    );
}
