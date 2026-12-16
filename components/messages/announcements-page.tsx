"use client";

import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BellRing, CalendarClock, CalendarX, CheckSquare, MoreHorizontal, Pencil, Plus, Search, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { apiDelete, apiGet, apiPost } from "@/lib/api-client";
import { DashboardLayout } from "@/components/layout/dashboard-layout";
import { Button } from "@/components/ui/button";
import { ConfirmationModal } from "@/components/ui/confirmation-modal";
import { useConfirm } from "@/components/ui/use-confirm";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { KIND_META } from "@/components/messages/kind-meta";
import { AnnouncementComposer } from "@/components/messages/announcement-composer";
import { AnnouncementDetailSheet } from "@/components/messages/announcement-detail";
import { formatWhen, pendingCount, type Announcement, type AudienceOptions } from "@/components/messages/types";
import { describeAudience, remindWaitMinutes } from "@/lib/staff-messages-rules";
import { useBusinessTimezone } from "@/lib/timezone-context";

type Tab = "all" | "scheduled" | "sent";

/**
 * Announcements — reminders, instructions and warnings an owner or manager
 * sends to staff. One list, filtered by status; each row opens the details
 * sheet, and its ⋯ menu edits, reminds, stops or deletes it. "Select" turns on
 * bulk delete.
 */
export function AnnouncementsPage({ role }: { role: "owner" | "manager" }) {
    const queryClient = useQueryClient();
    const [tab, setTab] = useState<Tab>("all");
    const [search, setSearch] = useState("");
    const [composer, setComposer] = useState<{ open: boolean; editing: Announcement | null }>({ open: false, editing: null });
    const [detailId, setDetailId] = useState<string | null>(null);
    const [selecting, setSelecting] = useState(false);
    const [selected, setSelected] = useState<string[]>([]);
    const [confirmDelete, setConfirmDelete] = useState<{ ids: string[]; label: string } | null>(null);
    const [confirm, confirmDialog] = useConfirm();

    const { data: announcements = [], isLoading } = useQuery<Announcement[]>({
        queryKey: ["staff-messages"],
        queryFn: () => apiGet<Announcement[]>("/messages"),
        refetchInterval: 30_000,
    });
    const { data: audience } = useQuery<AudienceOptions>({
        queryKey: ["staff-message-audience"],
        queryFn: () => apiGet<AudienceOptions>("/messages/audience"),
    });

    const names = useMemo(() => ({
        customRoles: Object.fromEntries((audience?.custom_roles ?? []).map(r => [r.role_id, r.name])),
        people: Object.fromEntries((audience?.people ?? []).map(p => [p.employee_id, p.name])),
    }), [audience]);
    const audienceText = (a: Pick<Announcement, "audience">) => describeAudience(a.audience, names);

    const counts = {
        all: announcements.length,
        scheduled: announcements.filter(a => a.status === "scheduled").length,
        sent: announcements.filter(a => a.status === "sent").length,
    };
    const q = search.trim().toLowerCase();
    const visible = announcements.filter(a =>
        (tab === "all" || a.status === tab) &&
        (!q || `${a.title} ${a.body} ${audienceText(a)}`.toLowerCase().includes(q)));

    const refresh = () => queryClient.invalidateQueries({ queryKey: ["staff-messages"] });

    const remind = useMutation({
        mutationFn: (id: string) => apiPost<{ reminded: number }>(`/messages/${id}/remind`),
        onSuccess: (res) => { toast.success(res.reminded > 0 ? `Reminder sent to ${res.reminded} ${res.reminded === 1 ? "person" : "people"}` : "Everyone is already done"); refresh(); },
        onError: (err: Error) => toast.error(err.message),
    });
    const cancel = useMutation({
        mutationFn: (id: string) => apiDelete(`/messages/${id}?action=cancel`),
        onSuccess: () => { toast.success("It won't be sent"); refresh(); },
        onError: (err: Error) => toast.error(err.message),
    });
    const remove = useMutation({
        mutationFn: (ids: string[]) => ids.length === 1 ? apiDelete(`/messages/${ids[0]}`) : apiPost("/messages/bulk-delete", { ids }),
        // Take the rows away at once; put them back if the server refuses.
        onMutate: async (ids) => {
            await queryClient.cancelQueries({ queryKey: ["staff-messages"] });
            const previous = queryClient.getQueryData<Announcement[]>(["staff-messages"]);
            queryClient.setQueryData<Announcement[]>(["staff-messages"], old => (old ?? []).filter(a => !ids.includes(a.message_id)));
            return { previous };
        },
        onSuccess: (_res, ids) => {
            toast.success(ids.length === 1 ? "Removed from your list" : `Removed ${ids.length} announcements from your list`);
            setConfirmDelete(null);
            setSelected([]);
            setSelecting(false);
            if (detailId && ids.includes(detailId)) setDetailId(null);
            refresh();
        },
        onError: (err: Error, _ids, context) => {
            if (context?.previous) queryClient.setQueryData(["staff-messages"], context.previous);
            toast.error(err.message);
        },
    });

    const openNew = () => setComposer({ open: true, editing: null });
    const openEdit = (a: Announcement) => { setDetailId(null); setComposer({ open: true, editing: a }); };
    const askDelete = (a: Pick<Announcement, "message_id" | "title">) => setConfirmDelete({ ids: [a.message_id], label: `"${a.title}"` });
    const toggleSelected = (id: string) => setSelected(s => s.includes(id) ? s.filter(x => x !== id) : [...s, id]);
    const allVisibleSelected = visible.length > 0 && visible.every(a => selected.includes(a.message_id));
    const exitSelect = () => { setSelecting(false); setSelected([]); };

    return (
        <DashboardLayout
            role={role}
            pageTitle="Announcements"
            pageDescription="Reminders, instructions and warnings for your team — and who has read them"
            actions={
                <Button onClick={openNew}>
                    <Plus size={16} aria-hidden="true" /> New announcement
                </Button>
            }
        >
            <div className="space-y-4">
                {announcements.length > 0 && (
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                        <div className="grid grid-cols-3 gap-1 rounded-lg bg-[hsl(var(--muted))] p-1 sm:inline-grid sm:w-auto" role="tablist" aria-label="Filter announcements">
                            {([["all", "All"], ["scheduled", "Scheduled"], ["sent", "Sent"]] as const).map(([k, label]) => (
                                <button
                                    key={k}
                                    role="tab"
                                    aria-selected={tab === k}
                                    onClick={() => setTab(k)}
                                    className={cn(
                                        "flex h-9 items-center justify-center gap-1.5 rounded-md px-3 text-sm font-medium transition-colors duration-150",
                                        tab === k ? "bg-[hsl(var(--card))] text-[hsl(var(--foreground))] shadow-sm" : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                                    )}
                                >
                                    {label}
                                    <span className="tabular-nums text-xs text-[hsl(var(--muted-foreground))]">{counts[k]}</span>
                                </button>
                            ))}
                        </div>
                        <div className="relative flex-1 sm:max-w-xs">
                            <Search size={15} aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-[hsl(var(--muted-foreground))]" />
                            <input
                                value={search}
                                onChange={e => setSearch(e.target.value)}
                                placeholder="Search announcements"
                                aria-label="Search announcements"
                                className="h-10 w-full rounded-lg border border-[hsl(var(--input))] bg-[hsl(var(--card))] pl-9 pr-3 text-base placeholder:text-[hsl(var(--muted-foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] md:text-sm"
                            />
                        </div>
                        <Button variant={selecting ? "secondary" : "outline"} className="sm:ml-auto" onClick={() => (selecting ? exitSelect() : setSelecting(true))}>
                            {selecting ? <><X size={16} aria-hidden="true" /> Done</> : <><CheckSquare size={16} aria-hidden="true" /> Select</>}
                        </Button>
                    </div>
                )}

                {isLoading ? (
                    <div className="overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]">
                        {[0, 1, 2, 3].map(i => (
                            <div key={i} className="flex gap-3 border-b border-[hsl(var(--border))] p-4 last:border-0">
                                <div className="h-10 w-10 shrink-0 animate-pulse rounded-full bg-[hsl(var(--muted))]" />
                                <div className="flex-1 space-y-2">
                                    <div className="h-4 w-1/3 animate-pulse rounded bg-[hsl(var(--muted))]" />
                                    <div className="h-3 w-2/3 animate-pulse rounded bg-[hsl(var(--muted))]" />
                                </div>
                            </div>
                        ))}
                    </div>
                ) : announcements.length === 0 ? (
                    <EmptyState onNew={openNew} />
                ) : visible.length === 0 ? (
                    <p className="rounded-xl border border-dashed border-[hsl(var(--border))] px-6 py-10 text-center text-sm text-[hsl(var(--muted-foreground))]">
                        {q ? <>Nothing matches &ldquo;{search}&rdquo;.</> : tab === "scheduled" ? "Nothing is scheduled." : "Nothing sent yet."}
                    </p>
                ) : (
                    <div className="overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]">
                        {selecting && (
                            // Sticks to the top of the scrolling content area, so the bulk action is
                            // always reachable and never sits under a toast or the bottom bar.
                            <div className="sticky top-0 z-10 flex min-h-14 items-center gap-3 border-b border-[hsl(var(--border))] bg-[hsl(var(--card))]/95 px-4 backdrop-blur" role="region" aria-label="Selected announcements">
                            <label className="flex flex-1 cursor-pointer items-center gap-3 text-sm font-medium text-[hsl(var(--foreground))]">
                                <input
                                    type="checkbox"
                                    className="h-4 w-4 accent-[hsl(var(--brand))]"
                                    checked={allVisibleSelected}
                                    onChange={() => setSelected(allVisibleSelected ? selected.filter(id => !visible.some(a => a.message_id === id)) : Array.from(new Set([...selected, ...visible.map(a => a.message_id)])))}
                                />
                                {selected.length > 0 ? <span><span className="tabular-nums">{selected.length}</span> selected</span> : <span>Select all {visible.length}</span>}
                            </label>
                            {selected.length > 0 && (
                                <Button variant="danger" size="sm" className="h-9" onClick={() => setConfirmDelete({ ids: selected, label: `${selected.length} announcement${selected.length === 1 ? "" : "s"}` })}>
                                    <Trash2 size={15} aria-hidden="true" /> Delete
                                </Button>
                            )}
                            </div>
                        )}
                        <ul>
                            {visible.map(a => (
                                <AnnouncementRow
                                    key={a.message_id}
                                    a={a}
                                    audienceText={audienceText(a)}
                                    selecting={selecting}
                                    selected={selected.includes(a.message_id)}
                                    onToggle={() => toggleSelected(a.message_id)}
                                    onOpen={() => setDetailId(a.message_id)}
                                    onEdit={() => openEdit(a)}
                                    onRemind={() => remind.mutate(a.message_id)}
                                    onCancel={async () => {
                                        if (!(await confirm({
                                            title: `Don't send "${a.title}"?`,
                                            description: "It won't go out and stays in your list as Not sent. You can't schedule it again.",
                                            confirmLabel: "Don't send it",
                                            variant: "warning",
                                        }))) return;
                                        cancel.mutate(a.message_id);
                                    }}
                                    onDelete={() => askDelete(a)}
                                />
                            ))}
                        </ul>
                    </div>
                )}
            </div>

            <AnnouncementComposer
                open={composer.open}
                editing={composer.editing}
                audience={audience}
                onClose={() => setComposer({ open: false, editing: null })}
            />
            <AnnouncementDetailSheet
                messageId={detailId}
                audienceText={audienceText}
                onClose={() => setDetailId(null)}
                onEdit={openEdit}
                onDelete={askDelete}
            />
            <ConfirmationModal
                isOpen={!!confirmDelete}
                onClose={() => setConfirmDelete(null)}
                onConfirm={() => confirmDelete && remove.mutate(confirmDelete.ids)}
                title={confirmDelete && confirmDelete.ids.length > 1 ? `Delete ${confirmDelete.ids.length} announcements?` : "Delete this announcement?"}
                description={
                    <>
                        {confirmDelete?.label} will be removed from your list. Staff keep anything they already received.
                        {" "}Anything still scheduled will not be sent.
                    </>
                }
                confirmLabel="Delete"
                variant="danger"
                isLoading={remove.isPending}
            />
            {confirmDialog}
        </DashboardLayout>
    );
}

// ── Row ──────────────────────────────────────────────────────────────────────

function AnnouncementRow({
    a, audienceText, selecting, selected, onToggle, onOpen, onEdit, onRemind, onCancel, onDelete,
}: {
    a: Announcement; audienceText: string; selecting: boolean; selected: boolean;
    onToggle: () => void; onOpen: () => void; onEdit: () => void; onRemind: () => void; onCancel: () => void; onDelete: () => void;
}) {
    const meta = KIND_META[a.kind];
    const Icon = meta.icon;
    const sent = a.status === "sent";
    const pending = sent ? pendingCount(a) : 0;
    const wait = remindWaitMinutes(a.last_reminded_at);
    const done = a.requires_ack ? a.acknowledged_count : a.read_count;
    const pct = a.recipient_count > 0 ? Math.round((done / a.recipient_count) * 100) : 0;

    return (
        <li className={cn("group relative flex scroll-mt-16 items-start gap-3 border-b border-[hsl(var(--border))] px-4 py-3.5 transition-colors duration-150 last:border-0", selected ? "bg-[hsl(var(--brand))]/5" : "hover:bg-[hsl(var(--muted))]/40")}>
            {selecting && (
                <input
                    type="checkbox"
                    checked={selected}
                    onChange={onToggle}
                    aria-label={`Select ${a.title}`}
                    className="mt-3 h-4 w-4 shrink-0 accent-[hsl(var(--brand))]"
                />
            )}

            <button
                onClick={selecting ? onToggle : onOpen}
                className="flex min-w-0 flex-1 items-start gap-3 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] focus-visible:ring-offset-2"
            >
                <span className={cn("mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full", meta.iconWrap)} aria-hidden="true">
                    <Icon size={18} />
                </span>

                <span className="min-w-0 flex-1">
                    <span className="flex items-start gap-2">
                        <span className="sr-only">{meta.label}:</span>
                        <span className="line-clamp-2 text-base font-semibold leading-snug text-[hsl(var(--foreground))]">{a.title}</span>
                        {a.edited_at && <span className="shrink-0 rounded-full bg-[hsl(var(--muted))] px-1.5 py-px text-xs font-medium text-[hsl(var(--muted-foreground))]">Edited</span>}
                    </span>
                    <span className="mt-0.5 line-clamp-1 text-sm text-[hsl(var(--muted-foreground))]">{a.body}</span>

                    <span className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[hsl(var(--muted-foreground))]">
                        <StatusChip a={a} />
                        <span aria-hidden="true">·</span>
                        <span>{audienceText}</span>
                        {a.sender_name && <><span aria-hidden="true">·</span><span>{a.sender_name}</span></>}
                    </span>

                    {sent && a.recipient_count > 0 && (
                        <span className="mt-2.5 flex items-center gap-3">
                            <span className="h-1.5 min-w-16 max-w-48 flex-1 overflow-hidden rounded-full bg-[hsl(var(--muted))]" aria-hidden="true">
                                <span className={cn("block h-full rounded-full transition-[width] duration-300", pct === 100 ? "bg-[hsl(var(--success))]" : "bg-[hsl(var(--brand))]")} style={{ width: `${pct}%` }} />
                            </span>
                            <span className="text-xs font-medium tabular-nums text-[hsl(var(--foreground))]">
                                {done}/{a.recipient_count} {a.requires_ack ? "acknowledged" : "read"}
                            </span>
                        </span>
                    )}
                </span>
            </button>

            {!selecting && (
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <button
                            aria-label={`Actions for ${a.title}`}
                            className="-mr-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--muted))] hover:text-[hsl(var(--foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] data-[state=open]:bg-[hsl(var(--muted))]"
                        >
                            <MoreHorizontal size={18} aria-hidden="true" />
                        </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="min-w-52">
                        {(a.status === "scheduled" || sent) && (
                            <DropdownMenuItem onSelect={onEdit} className="min-h-10">
                                <Pencil size={15} aria-hidden="true" /> Edit
                            </DropdownMenuItem>
                        )}
                        {sent && (
                            <DropdownMenuItem onSelect={onRemind} disabled={pending === 0 || wait > 0} className="min-h-10">
                                <BellRing size={15} aria-hidden="true" />
                                {pending === 0 ? "Everyone is done" : wait > 0 ? `Remind again in ${wait} min` : `Remind ${pending} ${pending === 1 ? "person" : "people"}`}
                            </DropdownMenuItem>
                        )}
                        {a.status === "scheduled" && (
                            <DropdownMenuItem onSelect={onCancel} className="min-h-10">
                                <CalendarX size={15} aria-hidden="true" /> Don&apos;t send
                            </DropdownMenuItem>
                        )}
                        <DropdownMenuSeparator />
                        <DropdownMenuItem onSelect={onDelete} className="min-h-10 text-[hsl(var(--danger-fg))] focus:bg-[hsl(var(--danger-light))] focus:text-[hsl(var(--danger-fg))]">
                            <Trash2 size={15} aria-hidden="true" /> Delete
                        </DropdownMenuItem>
                    </DropdownMenuContent>
                </DropdownMenu>
            )}
        </li>
    );
}

function StatusChip({ a }: { a: Announcement }) {
    const { businessTimezone: tz } = useBusinessTimezone();
    const base = "inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium";
    if (a.status === "scheduled") return <span className={cn(base, "bg-[hsl(var(--warning-light))] text-[hsl(var(--warning-fg))]")}><CalendarClock size={12} aria-hidden="true" />Goes out {formatWhen(a.send_at, tz)}</span>;
    if (a.status === "cancelled") return <span className={cn(base, "bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))]")}>Not sent</span>;
    if (a.status === "failed") return <span className={cn(base, "bg-[hsl(var(--danger-light))] text-[hsl(var(--danger-fg))]")}>Failed to send</span>;
    if (a.status === "sending") return <span className={cn(base, "bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))]")}>Sending…</span>;
    return <span>{formatWhen(a.sent_at, tz)}</span>;
}

function EmptyState({ onNew }: { onNew: () => void }) {
    const examples = [
        { kind: "reminder" as const, text: "Stocktake starts 7am tomorrow — please arrive 10 minutes early." },
        { kind: "instruction" as const, text: "New closing checklist: wipe the coffee machine before cashing up." },
        { kind: "warning" as const, text: "Cool room door seal is broken. Keep it shut and tell a manager." },
    ];
    return (
        <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-6 sm:p-8">
            <h2 className="text-lg font-semibold tracking-tight text-[hsl(var(--foreground))]">Tell the whole team at once</h2>
            <p className="mt-1.5 max-w-prose text-sm leading-relaxed text-[hsl(var(--muted-foreground))]">
                Send an announcement to everyone, to certain roles, or to a few people. It arrives on their phone, and you can see who has read it — or ask them to confirm with &ldquo;I understand&rdquo;.
            </p>
            <ul className="mt-5 space-y-2">
                {examples.map(e => {
                    const meta = KIND_META[e.kind];
                    const Icon = meta.icon;
                    return (
                        <li key={e.kind} className="flex items-start gap-3 rounded-lg bg-[hsl(var(--muted))]/60 px-3 py-2.5">
                            <span className={cn("mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full", meta.iconWrap)} aria-hidden="true"><Icon size={14} /></span>
                            <span className="text-sm text-[hsl(var(--foreground))]"><strong className="font-semibold">{meta.label}.</strong> {e.text}</span>
                        </li>
                    );
                })}
            </ul>
            <Button className="mt-6 h-11 w-full sm:h-10 sm:w-auto" onClick={onNew}>
                <Plus size={16} aria-hidden="true" /> Write an announcement
            </Button>
        </div>
    );
}
