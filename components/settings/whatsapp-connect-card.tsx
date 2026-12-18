"use client";

import React from "react";
import Link from "next/link";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { apiGet, apiPost, apiDelete } from "@/lib/api-client";
import { toast } from "sonner";
import { useConfirm } from "@/components/ui/use-confirm";
import { MessageCircle, CheckCircle, Copy, ChevronRight, Loader2 } from "lucide-react";

/* ============================================
   WhatsApp connection — the owner links their own number to the assistant

   WhatsAppConnectPanel lives INSIDE Settings → WhatsApp Assistant (one home
   for turning it on, connecting, and choosing what it can do). Profile keeps
   only WhatsAppProfileLink, a row that points there.

   The owner gets a one-time code and SENDS it to the bot from the WhatsApp
   number they want linked (see lib/whatsapp/linking.ts for why it goes that
   way round). The panel polls while a code is showing, so it flips to
   "Connected" by itself once the bot has the message.
   ============================================ */

export const WHATSAPP_LINK_QUERY_KEY = ["whatsapp-link"];
export const WHATSAPP_SETTINGS_ANCHOR = "whatsapp-assistant";

interface LinkStatus {
    configured: boolean;
    migrated: boolean;
    allowed?: boolean;
    reason?: string | null;
    bot_number?: string | null;
    linked?: boolean;
    phone?: string | null;
    linked_at?: string | null;
}

interface LinkCode {
    code: string;
    message: string;
    expires_at: string;
    bot_number: string | null;
    wa_link: string | null;
}

function formatBotNumber(digits: string | null | undefined): string | null {
    return digits ? `+${digits}` : null;
}

/** Shared by the panel and the Profile row, so both read one cache entry. */
function useLinkStatus(polling: boolean) {
    return useQuery({
        queryKey: WHATSAPP_LINK_QUERY_KEY,
        queryFn: () => apiGet<LinkStatus>("/whatsapp/link"),
        // While a code is out, watch for the bot to receive it.
        refetchInterval: polling ? 4000 : false,
    });
}

interface PanelProps {
    /** The owner's main switch. Connecting needs the assistant on. */
    enabled: boolean;
    /** Called after connect/disconnect so the parent card can refresh its summary. */
    onChange?: () => void;
}

export function WhatsAppConnectPanel({ enabled, onChange }: PanelProps) {
    const queryClient = useQueryClient();
    const [pending, setPending] = React.useState<LinkCode | null>(null);
    const { data: status, isLoading } = useLinkStatus(!!pending);
    const [confirm, confirmDialog] = useConfirm();

    React.useEffect(() => {
        if (pending && status?.linked) {
            setPending(null);
            toast.success("WhatsApp connected");
            onChange?.();
        }
    }, [pending, status?.linked, onChange]);

    React.useEffect(() => {
        if (!pending) return;
        const ms = new Date(pending.expires_at).getTime() - Date.now();
        const t = window.setTimeout(() => setPending(null), Math.max(0, ms));
        return () => window.clearTimeout(t);
    }, [pending]);

    const createCode = useMutation({
        mutationFn: () => apiPost<LinkCode>("/whatsapp/link"),
        onSuccess: (code) => setPending(code),
        onError: (err: Error) => toast.error(err.message || "Could not create a code"),
    });

    const disconnect = useMutation({
        mutationFn: () => apiDelete("/whatsapp/link"),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: WHATSAPP_LINK_QUERY_KEY });
            toast.success("WhatsApp disconnected");
            onChange?.();
        },
        onError: (err: Error) => toast.error(err.message || "Could not disconnect"),
    });

    const copy = async (text: string) => {
        try {
            await navigator.clipboard.writeText(text);
            toast.success("Copied");
        } catch {
            toast.error("Couldn't copy. Type it instead.");
        }
    };

    if (isLoading) {
        return <div className="h-12 w-full animate-pulse rounded-lg bg-[hsl(var(--muted))]" />;
    }

    if (!status?.migrated || !status?.configured) {
        return (
            <p className="text-sm text-[hsl(var(--muted-foreground))]">
                The app&apos;s WhatsApp number isn&apos;t set up yet, so there&apos;s nothing to connect to.
            </p>
        );
    }

    if (status.linked) {
        return (
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-start gap-3">
                    <CheckCircle size={20} className="mt-0.5 shrink-0 text-[hsl(var(--success))]" aria-hidden="true" />
                    <div className="min-w-0">
                        <p className="text-sm font-semibold">
                            Connected <span className="tabular-nums">{status.phone}</span>
                        </p>
                        <p className="text-xs text-[hsl(var(--muted-foreground))]">
                            {enabled
                                ? <>Message {formatBotNumber(status.bot_number) ?? "the assistant"} on WhatsApp. Send HELP to see what it can do.</>
                                : <>The assistant is off, so it won&apos;t answer until you turn it back on.</>}
                        </p>
                    </div>
                </div>
                <Button
                    variant="outline"
                    size="sm"
                    className="h-11 sm:h-8"
                    onClick={async () => {
                        if (!(await confirm({
                            title: "Disconnect WhatsApp?",
                            description: `The assistant stops answering messages from ${status.phone ?? "this number"}. You can connect it again later.`,
                            confirmLabel: "Disconnect WhatsApp",
                            variant: "danger",
                        }))) return;
                        disconnect.mutate();
                    }}
                    loading={disconnect.isPending}
                >
                    Disconnect
                </Button>
                {confirmDialog}
            </div>
        );
    }

    if (!enabled) {
        return (
            <p className="text-sm text-[hsl(var(--muted-foreground))]">
                Turn the assistant on to connect your WhatsApp number.
            </p>
        );
    }

    if (pending) {
        return (
            <div className="space-y-4">
                <p className="text-sm">
                    From your phone, send this message to{" "}
                    <span className="font-semibold tabular-nums">{formatBotNumber(pending.bot_number) ?? "the assistant"}</span> on WhatsApp:
                </p>
                <div className="flex items-center justify-between gap-3 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--muted))]/40 px-4 py-3">
                    <span className="font-mono text-lg font-semibold tracking-widest tabular-nums">{pending.message}</span>
                    <Button variant="ghost" size="icon" aria-label="Copy message" onClick={() => copy(pending.message)}>
                        <Copy size={16} />
                    </Button>
                </div>
                <div className="flex flex-col gap-2 sm:flex-row">
                    {pending.wa_link && (
                        <Button asChild className="h-11 flex-1 sm:h-10">
                            <a href={pending.wa_link} target="_blank" rel="noopener noreferrer">
                                <MessageCircle size={16} /> Open WhatsApp
                            </a>
                        </Button>
                    )}
                    <Button variant="outline" className="h-11 flex-1 sm:h-10" onClick={() => setPending(null)}>
                        Cancel
                    </Button>
                </div>
                <p className="flex items-center gap-2 text-xs text-[hsl(var(--muted-foreground))]" aria-live="polite">
                    <Loader2 size={12} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                    Waiting for your message. The code works once and expires in 10 minutes.
                </p>
            </div>
        );
    }

    return (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-[hsl(var(--muted-foreground))]">
                Link the WhatsApp number you&apos;ll message the assistant from. Only your number can use it.
            </p>
            <Button className="h-11 shrink-0 sm:h-10" onClick={() => createCode.mutate()} loading={createCode.isPending}>
                <MessageCircle size={16} /> Connect WhatsApp
            </Button>
        </div>
    );
}

/**
 * Profile → Security, owners only: one row pointing at the Settings card,
 * so the number is managed in a single place.
 */
export function WhatsAppProfileLink() {
    const { data: status } = useLinkStatus(false);
    const state = !status ? "" : status.linked ? `Connected ${status.phone}` : "Not connected";

    return (
        <Card>
            <CardContent className="p-0">
                <Link
                    href={`/owner/settings#${WHATSAPP_SETTINGS_ANCHOR}`}
                    className="flex min-h-14 items-center gap-3 rounded-xl px-6 py-4 transition-colors hover:bg-[hsl(var(--muted))]/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
                >
                    <MessageCircle size={18} className="shrink-0 text-[hsl(var(--muted-foreground))]" aria-hidden="true" />
                    <span className="min-w-0 flex-1">
                        <span className="block text-sm font-semibold">WhatsApp assistant</span>
                        <span className="block text-xs text-[hsl(var(--muted-foreground))]">
                            {state ? `${state} · ` : ""}Manage in Settings
                        </span>
                    </span>
                    <ChevronRight size={18} className="shrink-0 text-[hsl(var(--muted-foreground))]" aria-hidden="true" />
                </Link>
            </CardContent>
        </Card>
    );
}
