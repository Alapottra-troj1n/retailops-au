"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BellRing, CalendarX, CheckCircle2, Eye, Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { apiDelete, apiGet, apiPost } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogBody, DialogFooter } from "@/components/ui/dialog";
import { useConfirm } from "@/components/ui/use-confirm";
import { KIND_META } from "@/components/messages/kind-meta";
import { AnnouncementPhotos } from "@/components/messages/announcement-photos";
import { formatWhen, type Announcement, type AnnouncementDetail } from "@/components/messages/types";
import { remindWaitMinutes } from "@/lib/staff-messages-rules";
import { useBusinessTimezone } from "@/lib/timezone-context";

type Filter = "all" | "pending";

/** One announcement: its wording, who has read / acknowledged it, and what can be done with it. */
export function AnnouncementDetailSheet({
    messageId, audienceText, onClose, onEdit, onDelete,
}: {
    messageId: string | null;
    audienceText: (a: Pick<Announcement, "audience">) => string;
    onClose: () => void;
    onEdit: (a: Announcement) => void;
    onDelete: (a: Pick<Announcement, "message_id" | "title">) => void;
}) {
    const queryClient = useQueryClient();
    const { businessTimezone: tz } = useBusinessTimezone();
    const [filter, setFilter] = useState<Filter>("all");
    const [confirm, confirmDialog] = useConfirm();

    const { data: a, isLoading } = useQuery<AnnouncementDetail>({
        queryKey: ["staff-message-detail", messageId],
        queryFn: () => apiGet<AnnouncementDetail>(`/messages/${messageId}`),
        enabled: !!messageId,
        refetchInterval: 20_000,
    });

    const refresh = () => {
        queryClient.invalidateQueries({ queryKey: ["staff-messages"] });
        queryClient.invalidateQueries({ queryKey: ["staff-message-detail", messageId] });
    };

    const remind = useMutation({
        mutationFn: () => apiPost<{ reminded: number }>(`/messages/${messageId}/remind`),
        onSuccess: (res) => { toast.success(res.reminded > 0 ? `Reminder sent to ${res.reminded} ${res.reminded === 1 ? "person" : "people"}` : "Everyone is already done"); refresh(); },
        onError: (err: Error) => toast.error(err.message),
    });
    const cancel = useMutation({
        mutationFn: () => apiDelete(`/messages/${messageId}?action=cancel`),
        onSuccess: () => { toast.success("It won't be sent"); refresh(); },
        onError: (err: Error) => toast.error(err.message),
    });

    const meta = a ? KIND_META[a.kind] : null;
    const Icon = meta?.icon;
    const total = a?.recipients.length ?? 0;
    const read = a?.recipients.filter(r => r.read_at).length ?? 0;
    const acked = a?.recipients.filter(r => r.acknowledged_at).length ?? 0;
    const pending = a ? a.recipients.filter(r => (a.requires_ack ? !r.acknowledged_at : !r.read_at)) : [];
    const shown = filter === "pending" ? pending : (a?.recipients ?? []);
    const wait = a ? remindWaitMinutes(a.last_reminded_at) : 0;

    const whenLine = !a ? "" :
        a.status === "scheduled" ? `Goes out ${formatWhen(a.send_at, tz)}` :
        a.status === "sent" ? `Sent ${formatWhen(a.sent_at, tz)}` :
        a.status === "cancelled" ? "Cancelled — not sent" :
        a.status === "failed" ? "Couldn't be sent" : "Sending…";

    return (
        <Dialog open={!!messageId} onOpenChange={(v) => { if (!v) { setFilter("all"); onClose(); } }}>
            <DialogContent variant="sheet" className="sm:max-w-xl">
                {isLoading || !a || !meta || !Icon ? (
                    <>
                        <DialogHeader><DialogTitle>Loading announcement…</DialogTitle></DialogHeader>
                        <DialogBody><div className="h-40 animate-pulse rounded-lg bg-[hsl(var(--muted))]" /></DialogBody>
                    </>
                ) : (
                    <>
                        <DialogHeader>
                            <div className="flex items-start gap-3">
                                <span className={cn("flex h-10 w-10 shrink-0 items-center justify-center rounded-full", meta.iconWrap)}>
                                    <Icon size={18} aria-hidden="true" />
                                </span>
                                <div className="min-w-0">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                        <span className={cn("inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-semibold", meta.chip)}>{meta.label}</span>
                                        {a.edited_at && <span className="rounded-full bg-[hsl(var(--muted))] px-2 py-0.5 text-xs font-medium text-[hsl(var(--muted-foreground))]">Edited</span>}
                                    </div>
                                    <DialogTitle className="mt-1.5 leading-snug">{a.title}</DialogTitle>
                                    <DialogDescription className="mt-1 text-xs">{audienceText(a)} · {whenLine}</DialogDescription>
                                </div>
                            </div>
                        </DialogHeader>

                        <DialogBody className="space-y-5">
                            <p className="whitespace-pre-line text-sm leading-relaxed text-[hsl(var(--foreground))]">{a.body}</p>
                            <AnnouncementPhotos photos={a.photos} />

                            {a.status === "sent" && total > 0 && (
                                <section aria-label="Who has seen it" className="space-y-3">
                                    <dl className="grid grid-cols-2 gap-2">
                                        <Figure label="Read" value={read} total={total} />
                                        {a.requires_ack
                                            ? <Figure label="Acknowledged" value={acked} total={total} />
                                            : <Figure label="Not read yet" value={total - read} total={total} muted />}
                                    </dl>

                                    <div className="grid grid-cols-2 gap-1 rounded-lg bg-[hsl(var(--muted))] p-1" role="tablist" aria-label="Filter people">
                                        {([["all", `Everyone (${total})`], ["pending", `${a.requires_ack ? "Not acknowledged" : "Not read"} (${pending.length})`]] as const).map(([k, label]) => (
                                            <button key={k} role="tab" aria-selected={filter === k} onClick={() => setFilter(k)}
                                                className={cn("min-h-9 rounded-md px-2 text-sm font-medium transition-colors duration-150",
                                                    filter === k ? "bg-[hsl(var(--card))] text-[hsl(var(--foreground))] shadow-sm" : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]")}>
                                                {label}
                                            </button>
                                        ))}
                                    </div>

                                    <ul className="divide-y divide-[hsl(var(--border))] rounded-lg border border-[hsl(var(--border))]">
                                        {shown.length === 0 && (
                                            <li className="flex items-center justify-center gap-2 px-3 py-5 text-sm text-[hsl(var(--success-fg))]">
                                                <CheckCircle2 size={16} aria-hidden="true" /> Everyone has {a.requires_ack ? "acknowledged" : "read"} it.
                                            </li>
                                        )}
                                        {shown.map((r, i) => (
                                            <li key={r.employee_id ?? i} className="flex min-h-14 items-center gap-3 px-3 py-2">
                                                <span className="min-w-0 flex-1">
                                                    <span className="block truncate text-sm font-medium text-[hsl(var(--foreground))]">{r.name}</span>
                                                    {r.role_title && <span className="block truncate text-xs text-[hsl(var(--muted-foreground))]">{r.role_title}</span>}
                                                </span>
                                                <PersonState requiresAck={a.requires_ack} readAt={r.read_at} ackAt={r.acknowledged_at} />
                                            </li>
                                        ))}
                                    </ul>
                                    {a.last_reminded_at && <p className="text-xs text-[hsl(var(--muted-foreground))]">Last reminder {formatWhen(a.last_reminded_at, tz)}</p>}
                                </section>
                            )}

                            {a.status === "sent" && total === 0 && (
                                <p className="rounded-lg bg-[hsl(var(--warning-light))] p-3 text-sm text-[hsl(var(--warning-fg))]">
                                    Nobody matched who you chose, so nobody received it.
                                </p>
                            )}
                        </DialogBody>

                        <DialogFooter className="sm:justify-between">
                            <Button variant="ghost" className="h-11 w-full text-[hsl(var(--danger-fg))] hover:bg-[hsl(var(--danger-light))] sm:h-10 sm:w-auto" onClick={() => onDelete(a)}>
                                <Trash2 size={16} aria-hidden="true" /> Delete
                            </Button>
                            <div className="flex flex-col-reverse gap-2.5 sm:flex-row sm:gap-2">
                                {a.status === "scheduled" && (
                                    <Button variant="outline" className="h-11 sm:h-10" loading={cancel.isPending} onClick={async () => {
                                        if (!(await confirm({
                                            title: `Don't send "${a.title}"?`,
                                            description: "It won't go out and stays in your list as Not sent. You can't schedule it again.",
                                            confirmLabel: "Don't send it",
                                            variant: "warning",
                                        }))) return;
                                        cancel.mutate();
                                    }}>
                                        <CalendarX size={16} aria-hidden="true" /> Don&apos;t send
                                    </Button>
                                )}
                                {(a.status === "scheduled" || a.status === "sent") && (
                                    <Button variant="outline" className="h-11 sm:h-10" onClick={() => onEdit(toAnnouncement(a, read, acked))}>
                                        <Pencil size={16} aria-hidden="true" /> Edit
                                    </Button>
                                )}
                                {a.status === "sent" && pending.length > 0 && (
                                    <Button className="h-11 sm:h-10" disabled={wait > 0} loading={remind.isPending} onClick={() => remind.mutate()}>
                                        <BellRing size={16} aria-hidden="true" />
                                        {wait > 0 ? `Remind again in ${wait} min` : `Remind ${pending.length} ${pending.length === 1 ? "person" : "people"}`}
                                    </Button>
                                )}
                            </div>
                        </DialogFooter>
                    </>
                )}
                {confirmDialog}
            </DialogContent>
        </Dialog>
    );
}

function Figure({ label, value, total, muted }: { label: string; value: number; total: number; muted?: boolean }) {
    return (
        <div className="rounded-lg border border-[hsl(var(--border))] px-3 py-2.5">
            <dt className="text-xs text-[hsl(var(--muted-foreground))]">{label}</dt>
            <dd className={cn("mt-0.5 text-xl font-bold tabular-nums tracking-tight", muted ? "text-[hsl(var(--muted-foreground))]" : "text-[hsl(var(--foreground))]")}>
                {value}<span className="text-sm font-medium text-[hsl(var(--muted-foreground))]"> of {total}</span>
            </dd>
        </div>
    );
}

function PersonState({ requiresAck, readAt, ackAt }: { requiresAck: boolean; readAt: string | null; ackAt: string | null }) {
    if (requiresAck && ackAt) return <span className="flex shrink-0 items-center gap-1 text-xs font-medium text-[hsl(var(--success-fg))]"><CheckCircle2 size={14} aria-hidden="true" /> Acknowledged</span>;
    if (readAt) {
        return (
            <span className="flex shrink-0 flex-col items-end text-xs">
                <span className="flex items-center gap-1 font-medium text-[hsl(var(--foreground))]"><Eye size={14} aria-hidden="true" /> Read</span>
                {requiresAck && <span className="text-[hsl(var(--warning-fg))]">Not acknowledged</span>}
            </span>
        );
    }
    return <span className="shrink-0 rounded-full bg-[hsl(var(--muted))] px-2 py-0.5 text-xs font-medium text-[hsl(var(--muted-foreground))]">Not read</span>;
}

function toAnnouncement(a: AnnouncementDetail, read: number, acked: number): Announcement {
    const rest: Omit<AnnouncementDetail, "recipients"> & { recipients?: unknown } = { ...a };
    delete rest.recipients;
    return { ...rest, read_count: read, acknowledged_count: acked, sender_name: null };
}
