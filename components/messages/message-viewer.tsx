"use client";

import { useEffect, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2 } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { apiGet, apiPatch } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogBody } from "@/components/ui/dialog";
import { KIND_META } from "@/components/messages/kind-meta";
import { AnnouncementPhotos } from "@/components/messages/announcement-photos";
import { formatWhen, type AnnouncementPhoto } from "@/components/messages/types";
import { useBusinessTimezone } from "@/lib/timezone-context";
import type { MessageKind } from "@/lib/staff-messages-rules";

interface ViewedMessage {
    message_id: string;
    kind: MessageKind;
    title: string;
    body: string;
    requires_ack: boolean;
    sent_at: string | null;
    created_at: string;
    edited_at?: string | null;
    photos?: AnnouncementPhoto[];
    receipt: { read_at: string | null; acknowledged_at: string | null } | null;
}


/**
 * A staff message as the person it was sent to sees it. Opening it marks it
 * read; if the sender asked for acknowledgement, "I understand" records it.
 * A bottom sheet on the phone, a centred dialog on larger screens.
 */
export function MessageViewer({ messageId, onClose }: { messageId: string | null; onClose: () => void }) {
    const queryClient = useQueryClient();
    const { businessTimezone } = useBusinessTimezone();
    const when = (iso: string | null | undefined) => formatWhen(iso, businessTimezone);
    const markedRead = useRef<string | null>(null);

    const { data: message, isLoading, error } = useQuery<ViewedMessage>({
        queryKey: ["staff-message", messageId],
        queryFn: () => apiGet<ViewedMessage>(`/messages/${messageId}`),
        enabled: !!messageId,
    });

    const receipt = useMutation({
        mutationFn: (action: "read" | "acknowledge") =>
            apiPatch<{ read_at: string | null; acknowledged_at: string | null }>(`/messages/${messageId}/receipt`, { action }),
        onSuccess: (res, action) => {
            queryClient.setQueryData<ViewedMessage>(["staff-message", messageId], old => (old ? { ...old, receipt: res } : old));
            if (action === "acknowledge") toast.success("Thanks — acknowledged");
        },
        onError: (err: Error, action) => { if (action === "acknowledge") toast.error(err.message); },
    });

    // Opening the message is reading it (once per open).
    useEffect(() => {
        if (message && !message.receipt?.read_at && markedRead.current !== message.message_id) {
            markedRead.current = message.message_id;
            receipt.mutate("read");
        }
        // Once per announcement opened; the mutation object is stable enough for this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [message?.message_id]);

    const meta = message ? KIND_META[message.kind] : null;
    const Icon = meta?.icon;
    const acknowledged = !!message?.receipt?.acknowledged_at;

    return (
        <Dialog open={!!messageId} onOpenChange={(open) => { if (!open) onClose(); }}>
            <DialogContent variant="sheet" className="sm:max-w-lg">
                {isLoading || !message || !meta || !Icon ? (
                    <>
                        <DialogHeader>
                            <DialogTitle>{error ? "Announcement unavailable" : "Loading announcement…"}</DialogTitle>
                            {error && <DialogDescription>{(error as Error).message}</DialogDescription>}
                        </DialogHeader>
                        <DialogBody><div className="h-16" /></DialogBody>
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
                                        <span className={cn("inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-semibold", meta.chip)}>
                                            {meta.label}
                                        </span>
                                        {message.edited_at && (
                                            <span className="rounded-full bg-[hsl(var(--muted))] px-2 py-0.5 text-xs font-medium text-[hsl(var(--muted-foreground))]">
                                                Edited {when(message.edited_at)}
                                            </span>
                                        )}
                                    </div>
                                    <DialogTitle className="mt-1.5 leading-snug">{message.title}</DialogTitle>
                                    <DialogDescription className="mt-1 text-xs">{when(message.sent_at ?? message.created_at)}</DialogDescription>
                                </div>
                            </div>
                        </DialogHeader>
                        <DialogBody style={{ paddingBottom: "calc(24px + env(safe-area-inset-bottom))" }}>
                            <p className="whitespace-pre-line text-sm leading-relaxed text-[hsl(var(--foreground))]">{message.body}</p>
                            <AnnouncementPhotos photos={message.photos} className="mt-4" />

                            {message.requires_ack && (
                                <div className="mt-5">
                                    {acknowledged ? (
                                        <p className="flex items-center gap-2 rounded-lg bg-[hsl(var(--success-light))] px-3 py-2.5 text-sm font-medium text-[hsl(var(--success-fg))]">
                                            <CheckCircle2 size={16} aria-hidden="true" />
                                            You acknowledged this {when(message.receipt?.acknowledged_at ?? null)}
                                        </p>
                                    ) : (
                                        <>
                                            <p className="mb-2 text-xs text-[hsl(var(--muted-foreground))]">
                                                Please confirm you have read and understood this.
                                            </p>
                                            <Button
                                                className="h-11 w-full"
                                                loading={receipt.isPending && receipt.variables === "acknowledge"}
                                                onClick={() => receipt.mutate("acknowledge")}
                                            >
                                                <CheckCircle2 size={16} aria-hidden="true" />
                                                I understand
                                            </Button>
                                        </>
                                    )}
                                </div>
                            )}
                        </DialogBody>
                    </>
                )}
            </DialogContent>
        </Dialog>
    );
}
