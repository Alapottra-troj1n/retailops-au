"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, Check, ImagePlus, Info, Loader2, Search, Send, Users, X } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { apiGet, apiPatch, apiPost, apiUpload } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogBody, DialogFooter } from "@/components/ui/dialog";
import { ConfirmationModal } from "@/components/ui/confirmation-modal";
import { PhotoViewer } from "@/components/ui/photo-viewer";
import { useBusinessTimezone } from "@/lib/timezone-context";
import { businessToday } from "@/lib/business-time";
import { getDateInTimezone, getTimeInTimezone } from "@/lib/timezone-utils";
import { KIND_META } from "@/components/messages/kind-meta";
import { ROLE_LABEL, type Announcement, type AnnouncementDetail, type AnnouncementPhoto, type AudienceOptions } from "@/components/messages/types";
import {
    MESSAGE_KINDS, TITLE_MAX, BODY_MAX, PHOTO_MAX, PHOTO_MAX_BYTES, PHOTO_TYPES, selectRecipients,
    type Audience, type AudienceRole, type MessageKind,
} from "@/lib/staff-messages-rules";

type AudienceMode = "all" | "roles" | "people";

/**
 * New announcement, or edit an existing one.
 *   editing a scheduled announcement: everything can change.
 *   editing a sent one: type, wording and photos (who received it is fixed).
 * Photos (066): each is uploaded as it is picked and sent as photo_paths.
 */
export function AnnouncementComposer({
    open, onClose, audience, editing,
}: {
    open: boolean;
    onClose: () => void;
    audience?: AudienceOptions;
    editing?: Announcement | null;
}) {
    const queryClient = useQueryClient();
    const { businessTimezone } = useBusinessTimezone();
    const sentEdit = editing?.status === "sent";

    const [kind, setKind] = useState<MessageKind>("reminder");
    const [title, setTitle] = useState("");
    const [body, setBody] = useState("");
    const [mode, setMode] = useState<AudienceMode>("all");
    const [roles, setRoles] = useState<AudienceRole[]>([]);
    const [customRoles, setCustomRoles] = useState<string[]>([]);
    const [people, setPeople] = useState<string[]>([]);
    const [search, setSearch] = useState("");
    const [requiresAck, setRequiresAck] = useState(false);
    const [scheduled, setScheduled] = useState(false);
    const [date, setDate] = useState("");
    const [time, setTime] = useState("09:00");
    // Photos on it. `photosTouched` says the list was changed here: only then is
    // it sent on an edit, so photos not loaded yet are never wiped by a save.
    const [photos, setPhotos] = useState<AnnouncementPhoto[]>([]);
    const [photosTouched, setPhotosTouched] = useState(false);
    /** The photo open full size, and the one waiting for its remove to be confirmed. */
    const [viewAt, setViewAt] = useState<number | null>(null);
    const [photoToRemove, setPhotoToRemove] = useState<{ path: string; index: number } | null>(null);
    const [uploading, setUploading] = useState(0);
    const fileInput = useRef<HTMLInputElement>(null);

    // Editing: the announcement's current photos come with its details.
    const { data: editingDetail } = useQuery<AnnouncementDetail>({
        queryKey: ["staff-message-detail", editing?.message_id],
        queryFn: () => apiGet<AnnouncementDetail>(`/messages/${editing!.message_id}`),
        enabled: open && !!editing,
    });
    useEffect(() => {
        if (open && editing && editingDetail && !photosTouched) setPhotos(editingDetail.photos ?? []);
    }, [open, editing, editingDetail, photosTouched]);

    // Fill the form each time it opens: blank for a new one, the announcement's values when editing.
    useEffect(() => {
        if (!open) return;
        const e = editing;
        const a = e?.audience;
        setKind(e?.kind ?? "reminder");
        setTitle(e?.title ?? "");
        setBody(e?.body ?? "");
        setMode(a?.type ?? "all");
        setRoles(a?.type === "roles" ? a.roles : []);
        setCustomRoles(a?.type === "roles" ? a.custom_role_ids : []);
        setPeople(a?.type === "people" ? a.employee_ids : []);
        setSearch("");
        setRequiresAck(e?.requires_ack ?? false);
        setScheduled(e?.status === "scheduled");
        setDate(e?.send_at ? getDateInTimezone(e.send_at, businessTimezone) : "");
        setTime(e?.send_at ? getTimeInTimezone(e.send_at, businessTimezone) : "09:00");
        setPhotos([]);
        setPhotosTouched(false);
        setUploading(0);
    }, [open, editing, businessTimezone]);

    const addPhotos = async (files: FileList | null) => {
        const list = Array.from(files ?? []);
        if (fileInput.current) fileInput.current.value = "";
        const room = PHOTO_MAX - photos.length - uploading;
        if (list.length > room) toast.error(`Up to ${PHOTO_MAX} photos per announcement.`);
        for (const file of list.slice(0, Math.max(0, room))) {
            if (!(PHOTO_TYPES as readonly string[]).includes(file.type)) { toast.error(`${file.name}: photos must be JPEG, PNG or WebP.`); continue; }
            if (file.size > PHOTO_MAX_BYTES) { toast.error(`${file.name}: photos must be 10 MB or smaller.`); continue; }
            setUploading(n => n + 1);
            try {
                const form = new FormData();
                form.append("file", file);
                const added = await apiUpload<AnnouncementPhoto>("/messages/photos", form);
                setPhotos(prev => [...prev, added]);
                setPhotosTouched(true);
            } catch (err) {
                toast.error((err as Error)?.message || "The photo could not be uploaded. Try again.");
            } finally {
                setUploading(n => n - 1);
            }
        }
    };
    const removePhoto = (path: string) => {
        setPhotos(prev => prev.filter(p => p.path !== path));
        setPhotosTouched(true);
    };

    const chosenAudience: Audience =
        mode === "all" ? { type: "all" }
        : mode === "roles" ? { type: "roles", roles, custom_role_ids: customRoles }
        : { type: "people", employee_ids: people };

    // The same rule as the server, so the number on the button is the real one.
    const recipientCount = useMemo(() => {
        if (sentEdit) return editing?.recipient_count ?? 0;
        if (!audience) return 0;
        const candidates = audience.people.map(p => ({ employee_id: p.employee_id, user_id: p.employee_id, role: p.role, custom_role_ids: p.custom_role_ids }));
        return selectRecipients(candidates, chosenAudience, null).length;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [audience, mode, roles, customRoles, people, sentEdit, editing]);

    const save = useMutation({
        mutationFn: () => {
            // New: always the photos. Edit: only when changed here (see photosTouched).
            const photoField = !editing || photosTouched ? { photo_paths: photos.map(p => p.path) } : {};
            const full = { kind, title, body, audience: chosenAudience, requires_ack: requiresAck, schedule: scheduled ? { date, time } : null, ...photoField };
            if (!editing) return apiPost<Announcement>("/messages", full);
            return apiPatch<Announcement>(`/messages/${editing.message_id}`, sentEdit ? { kind, title, body, ...photoField } : full);
        },
        onSuccess: () => {
            toast.success(
                editing
                    ? sentEdit
                        ? editing.requires_ack ? "Updated — everyone will be asked to acknowledge again" : "Updated — recipients were told it changed"
                        : "Scheduled announcement updated"
                    : scheduled ? `Scheduled for ${date} at ${time}` : `Sent to ${recipientCount} ${recipientCount === 1 ? "person" : "people"}`
            );
            queryClient.invalidateQueries({ queryKey: ["staff-messages"] });
            if (editing) queryClient.invalidateQueries({ queryKey: ["staff-message-detail", editing.message_id] });
            onClose();
        },
        onError: (err: Error) => toast.error(err.message),
    });

    const filteredPeople = (audience?.people ?? []).filter(p =>
        !search.trim() || `${p.name} ${p.role_label}`.toLowerCase().includes(search.trim().toLowerCase()));
    const toggle = <T,>(list: T[], v: T, set: (l: T[]) => void) => set(list.includes(v) ? list.filter(x => x !== v) : [...list, v]);
    const unchanged = sentEdit && kind === editing?.kind && title.trim() === editing?.title && body.trim() === editing?.body && !photosTouched;

    const problem =
        !title.trim() ? "Add a title" :
        !body.trim() ? "Write the announcement" :
        uploading > 0 ? "Adding photos…" :
        unchanged ? "No changes yet" :
        !sentEdit && recipientCount === 0 ? (mode === "all" ? "Nobody can receive announcements yet" : mode === "roles" ? "Choose a role with people in it" : "Choose at least one person") :
        !sentEdit && scheduled && (!date || !time) ? "Pick when to send" : null;

    const actionLabel = editing ? "Save changes" : scheduled ? "Schedule" : `Send to ${recipientCount}`;
    const groupLabel = "text-[10px] font-black uppercase tracking-wider text-[hsl(var(--muted-foreground))]";

    return (
        <Dialog open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
            <DialogContent variant="sheet" className="sm:max-w-xl">
                <DialogHeader>
                    <DialogTitle>{editing ? "Edit announcement" : "New announcement"}</DialogTitle>
                    <DialogDescription>
                        {sentEdit ? `Already sent to ${editing?.recipient_count} ${editing?.recipient_count === 1 ? "person" : "people"}.` : "Staff get it in the app and as a push notification."}
                    </DialogDescription>
                </DialogHeader>

                <DialogBody className="space-y-6">
                    {sentEdit && (
                        <p className="flex gap-2.5 rounded-lg bg-[hsl(var(--info-light))] p-3 text-sm leading-relaxed text-[hsl(var(--info-fg))]">
                            <Info size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
                            <span>
                                Staff will see the changes marked <strong>Edited</strong> and get a short &ldquo;updated&rdquo; notification.
                                {editing?.requires_ack && " Everyone will need to acknowledge it again."}
                            </span>
                        </p>
                    )}

                    <fieldset>
                        <legend className={groupLabel}>Type</legend>
                        <div className="mt-2 grid grid-cols-3 gap-2" role="radiogroup" aria-label="Announcement type">
                            {MESSAGE_KINDS.map(k => {
                                const meta = KIND_META[k];
                                const Icon = meta.icon;
                                const active = kind === k;
                                return (
                                    <button
                                        key={k}
                                        type="button"
                                        role="radio"
                                        aria-checked={active}
                                        onClick={() => setKind(k)}
                                        className={cn(
                                            "flex min-h-16 flex-col items-center justify-center gap-1.5 rounded-lg border text-sm font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]",
                                            active ? meta.chip : "border-[hsl(var(--border))] text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--muted))]/60"
                                        )}
                                    >
                                        <Icon size={18} aria-hidden="true" />
                                        {meta.label}
                                    </button>
                                );
                            })}
                        </div>
                        <p className="mt-2 text-xs text-[hsl(var(--muted-foreground))]">{KIND_META[kind].hint}</p>
                    </fieldset>

                    <div className="space-y-4">
                        <div>
                            <Input label="Title" value={title} maxLength={TITLE_MAX} onChange={e => setTitle(e.target.value)} placeholder="Cool room door is being fixed on Thursday" />
                            <p className="mt-1 text-right text-xs tabular-nums text-[hsl(var(--muted-foreground))]">{title.length}/{TITLE_MAX}</p>
                        </div>
                        <div>
                            <label htmlFor="announcement-body" className="mb-1.5 block text-sm font-medium text-[hsl(var(--foreground))]">Details</label>
                            <textarea
                                id="announcement-body"
                                value={body}
                                maxLength={BODY_MAX}
                                onChange={e => setBody(e.target.value)}
                                rows={5}
                                placeholder="What do people need to know, or do?"
                                className="w-full resize-y rounded-lg border border-[hsl(var(--input))] bg-[hsl(var(--card))] px-3 py-2 text-base leading-relaxed placeholder:text-[hsl(var(--muted-foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] md:text-sm"
                            />
                            <p className="mt-1 text-right text-xs tabular-nums text-[hsl(var(--muted-foreground))]">{body.length}/{BODY_MAX}</p>
                        </div>

                        {/* Photos (066): shown under the details when staff open it. */}
                        <div>
                            <div className="mb-1.5 flex items-baseline justify-between">
                                <span className="text-sm font-medium text-[hsl(var(--foreground))]">Photos <span className="font-normal text-[hsl(var(--muted-foreground))]">(optional)</span></span>
                                <span className="text-xs tabular-nums text-[hsl(var(--muted-foreground))]">{photos.length + uploading}/{PHOTO_MAX}</span>
                            </div>
                            <ul className="grid grid-cols-4 gap-2">
                                {photos.map((p, i) => (
                                    <li key={p.path} className="relative aspect-square overflow-hidden rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--muted))]">
                                        {p.url && (
                                            <button type="button" onClick={() => setViewAt(i)} aria-label={`View photo ${i + 1}`} className="block h-full w-full cursor-zoom-in focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[hsl(var(--ring))]">
                                                {/* eslint-disable-next-line @next/next/no-img-element -- signed storage URL */}
                                                <img src={p.url} alt={`Photo ${i + 1}`} className="h-full w-full object-cover" />
                                            </button>
                                        )}
                                        <button
                                            type="button"
                                            onClick={() => setPhotoToRemove({ path: p.path, index: i + 1 })}
                                            aria-label={`Remove photo ${i + 1}`}
                                            className="absolute right-1 top-1 flex h-8 w-8 items-center justify-center rounded-full bg-black/60 text-white hover:bg-black/75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                                        >
                                            <X size={15} aria-hidden="true" />
                                        </button>
                                    </li>
                                ))}
                                {Array.from({ length: uploading }).map((_, i) => (
                                    <li key={`uploading-${i}`} className="flex aspect-square items-center justify-center rounded-lg border border-dashed border-[hsl(var(--border))] text-[hsl(var(--muted-foreground))]" aria-label="Adding photo">
                                        <Loader2 size={18} className="animate-spin" aria-hidden="true" />
                                    </li>
                                ))}
                                {photos.length + uploading < PHOTO_MAX && (
                                    <li>
                                        <button
                                            type="button"
                                            // Editing: wait for its photos, so adding one cannot drop the others.
                                            disabled={!!editing && !editingDetail && !photosTouched}
                                            onClick={() => fileInput.current?.click()}
                                            className="flex aspect-square w-full flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-[hsl(var(--input))] text-xs font-medium text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--muted))]/60 hover:text-[hsl(var(--foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] disabled:opacity-45"
                                        >
                                            <ImagePlus size={20} aria-hidden="true" />
                                            Add photo
                                        </button>
                                    </li>
                                )}
                            </ul>
                            <input
                                ref={fileInput}
                                type="file"
                                accept={PHOTO_TYPES.join(",")}
                                multiple
                                hidden
                                onChange={e => addPhotos(e.target.files)}
                            />
                        </div>
                    </div>

                    {!sentEdit && (
                        <fieldset>
                            <legend className={groupLabel}>Send to</legend>
                            <div className="mt-2 grid grid-cols-3 gap-1 rounded-lg bg-[hsl(var(--muted))] p-1 shadow-[inset_0_1px_2px_rgb(0_0_0/0.04)]" role="radiogroup" aria-label="Who receives this">
                                {([["all", "Everyone"], ["roles", "By role"], ["people", "People"]] as const).map(([k, label]) => (
                                    <button
                                        key={k}
                                        type="button"
                                        role="radio"
                                        aria-checked={mode === k}
                                        onClick={() => setMode(k)}
                                        className={cn("h-9 rounded-md text-sm font-medium transition-colors duration-150",
                                            mode === k ? "bg-[hsl(var(--card))] text-[hsl(var(--foreground))] shadow-sm" : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]")}
                                    >
                                        {label}
                                    </button>
                                ))}
                            </div>

                            {mode === "roles" && (
                                <div className="mt-3 flex flex-wrap gap-2">
                                    {(audience?.roles ?? []).map(r => (
                                        <ChoiceChip key={r.role} active={roles.includes(r.role)} onClick={() => toggle(roles, r.role, setRoles)} label={ROLE_LABEL[r.role]} count={r.count} />
                                    ))}
                                    {(audience?.custom_roles ?? []).map(r => (
                                        <ChoiceChip key={r.role_id} active={customRoles.includes(r.role_id)} onClick={() => toggle(customRoles, r.role_id, setCustomRoles)} label={r.name} count={r.count} />
                                    ))}
                                </div>
                            )}

                            {mode === "people" && (
                                <div className="mt-3 overflow-hidden rounded-lg border border-[hsl(var(--border))]">
                                    <div className="relative border-b border-[hsl(var(--border))]">
                                        <Search size={15} aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-[hsl(var(--muted-foreground))]" />
                                        <input
                                            value={search}
                                            onChange={e => setSearch(e.target.value)}
                                            placeholder="Search by name or role"
                                            aria-label="Search people"
                                            className="h-11 w-full bg-transparent pl-9 pr-3 text-base placeholder:text-[hsl(var(--muted-foreground))] focus-visible:outline-none md:text-sm"
                                        />
                                    </div>
                                    <ul className="max-h-60 overflow-y-auto overscroll-contain">
                                        {filteredPeople.length === 0 && <li className="px-3 py-5 text-center text-sm text-[hsl(var(--muted-foreground))]">Nobody matches &ldquo;{search}&rdquo;.</li>}
                                        {filteredPeople.map(p => {
                                            const checked = people.includes(p.employee_id);
                                            return (
                                                <li key={p.employee_id} className="border-b border-[hsl(var(--border))]/60 last:border-0">
                                                    <label className={cn("flex min-h-12 cursor-pointer items-center gap-3 px-3 transition-colors", checked ? "bg-[hsl(var(--brand))]/5" : "hover:bg-[hsl(var(--muted))]/50")}>
                                                        <input type="checkbox" checked={checked} onChange={() => toggle(people, p.employee_id, setPeople)} className="h-4 w-4 accent-[hsl(var(--brand))]" />
                                                        <span className="min-w-0 flex-1">
                                                            <span className="block truncate text-sm font-medium text-[hsl(var(--foreground))]">{p.name}</span>
                                                            <span className="block truncate text-xs text-[hsl(var(--muted-foreground))]">{p.role_label}</span>
                                                        </span>
                                                    </label>
                                                </li>
                                            );
                                        })}
                                    </ul>
                                </div>
                            )}

                            <p className="mt-3 flex items-center gap-1.5 text-sm text-[hsl(var(--muted-foreground))]" aria-live="polite">
                                <Users size={15} aria-hidden="true" />
                                Reaches <strong className="font-semibold tabular-nums text-[hsl(var(--foreground))]">{recipientCount}</strong> {recipientCount === 1 ? "person" : "people"}
                            </p>
                        </fieldset>
                    )}

                    {!sentEdit && (
                        <div className="divide-y divide-[hsl(var(--border))] rounded-lg border border-[hsl(var(--border))]">
                            <label className="flex cursor-pointer items-center justify-between gap-4 p-3.5">
                                <span>
                                    <span className="block text-sm font-medium text-[hsl(var(--foreground))]">Ask people to acknowledge</span>
                                    <span className="mt-0.5 block text-xs text-[hsl(var(--muted-foreground))]">They tap &ldquo;I understand&rdquo;, and you see who has.</span>
                                </span>
                                <Switch checked={requiresAck} onCheckedChange={setRequiresAck} aria-label="Ask people to acknowledge" />
                            </label>
                            <div className="p-3.5">
                                <label className="flex cursor-pointer items-center justify-between gap-4">
                                    <span>
                                        <span className="block text-sm font-medium text-[hsl(var(--foreground))]">Send later</span>
                                        <span className="mt-0.5 block text-xs text-[hsl(var(--muted-foreground))]">Goes out automatically at the time you pick (business time).</span>
                                    </span>
                                    <Switch
                                        checked={scheduled}
                                        onCheckedChange={(v) => { setScheduled(v); if (v && !date) setDate(businessToday(businessTimezone)); }}
                                        aria-label="Send later"
                                        disabled={editing?.status === "scheduled"}
                                    />
                                </label>
                                {scheduled && (
                                    <div className="mt-3 grid grid-cols-2 gap-2">
                                        <Input label="Date" type="date" value={date} min={businessToday(businessTimezone)} onChange={e => setDate(e.target.value)} />
                                        <Input label="Time" type="time" value={time} step={300} onChange={e => setTime(e.target.value)} />
                                    </div>
                                )}
                            </div>
                        </div>
                    )}
                </DialogBody>

                <DialogFooter>
                    <Button variant="outline" className="h-11 w-full sm:h-10 sm:w-auto" onClick={onClose}>Cancel</Button>
                    <Button className="h-11 w-full sm:h-10 sm:w-auto" disabled={!!problem} loading={save.isPending} onClick={() => save.mutate()}>
                        {!editing && (scheduled ? <CalendarClock size={16} aria-hidden="true" /> : <Send size={16} aria-hidden="true" />)}
                        {problem ?? actionLabel}
                    </Button>
                </DialogFooter>
            </DialogContent>

            <PhotoViewer
                photos={photos.flatMap((p, i) => (p.url ? [{ src: p.url, label: `Photo ${i + 1}` }] : []))}
                openAt={viewAt !== null && photos[viewAt]?.url ? photos.slice(0, viewAt).filter((p) => p.url).length : null}
                onClose={() => setViewAt(null)}
                title="Announcement photo"
            />
            <ConfirmationModal
                isOpen={photoToRemove !== null}
                onClose={() => setPhotoToRemove(null)}
                onConfirm={() => {
                    if (photoToRemove) removePhoto(photoToRemove.path);
                    setPhotoToRemove(null);
                }}
                variant="danger"
                title={`Remove photo ${photoToRemove?.index ?? ""}?`}
                description={editing ? "It comes off this announcement when you save." : "It will not be sent with this announcement."}
                confirmLabel="Remove photo"
            />
        </Dialog>
    );
}

function ChoiceChip({ active, onClick, label, count }: { active: boolean; onClick: () => void; label: string; count: number }) {
    return (
        <button
            type="button"
            aria-pressed={active}
            onClick={onClick}
            disabled={count === 0 && !active}
            className={cn(
                "inline-flex min-h-10 items-center gap-2 rounded-full border px-3.5 text-sm font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] disabled:opacity-45",
                active ? "border-[hsl(var(--brand))] bg-[hsl(var(--brand))]/10 text-[hsl(var(--brand))]" : "border-[hsl(var(--border))] text-[hsl(var(--foreground))] hover:bg-[hsl(var(--muted))]/60"
            )}
        >
            {active && <Check size={14} aria-hidden="true" />}
            {label}
            <span className={cn("tabular-nums text-xs", active ? "text-[hsl(var(--brand))]/80" : "text-[hsl(var(--muted-foreground))]")}>{count}</span>
        </button>
    );
}
