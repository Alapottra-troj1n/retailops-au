"use client";

import React from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { apiGet, apiPost, apiDelete } from "@/lib/api-client";
import { toast } from "sonner";
import { MessageCircle, CheckCircle, Copy } from "lucide-react";

/* ============================================
   WhatsAppConnectCard — link your own WhatsApp number to the assistant

   The person gets a one-time code here and SENDS it to the bot from the
   WhatsApp number they want linked (see lib/whatsapp/linking.ts for why it
   goes that way round). The card polls while a code is showing, so it flips
   to "Connected" by itself once the bot has the message.
   ============================================ */

const QUERY_KEY = ["whatsapp-link"];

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

export function WhatsAppConnectCard() {
    const queryClient = useQueryClient();
    const [pending, setPending] = React.useState<LinkCode | null>(null);

    const { data: status, isLoading } = useQuery({
        queryKey: QUERY_KEY,
        queryFn: () => apiGet<LinkStatus>("/whatsapp/link"),
        // While a code is out, watch for the bot to receive it.
        refetchInterval: pending ? 4000 : false,
    });

    React.useEffect(() => {
        if (pending && status?.linked) {
            setPending(null);
            toast.success("WhatsApp connected");
        }
    }, [pending, status?.linked]);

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
            queryClient.invalidateQueries({ queryKey: QUERY_KEY });
            toast.success("WhatsApp disconnected");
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

    let body: React.ReactNode;
    if (isLoading) {
        body = <div className="h-12 w-full animate-pulse bg-[hsl(var(--muted))] rounded-lg" />;
    } else if (!status?.migrated || !status?.configured) {
        body = (
            <p className="text-sm text-[hsl(var(--muted-foreground))]">
                The WhatsApp assistant isn&apos;t available yet.
            </p>
        );
    } else if (status.linked) {
        body = (
            <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                    <CheckCircle size={20} className="text-[hsl(var(--success))] shrink-0" />
                    <div>
                        <p className="font-medium text-sm">Connected {status.phone}</p>
                        <p className="text-xs text-[hsl(var(--muted-foreground))]">
                            Message {formatBotNumber(status.bot_number) ?? "the assistant"} on WhatsApp to ask about your shifts, leave and tasks.
                        </p>
                    </div>
                </div>
                <Button variant="outline" size="sm" onClick={() => disconnect.mutate()} loading={disconnect.isPending}>
                    Disconnect
                </Button>
            </div>
        );
    } else if (!status.allowed) {
        body = <p className="text-sm text-[hsl(var(--muted-foreground))]">{status.reason}</p>;
    } else if (pending) {
        body = (
            <div className="space-y-4">
                <p className="text-sm">
                    From the WhatsApp number you want to connect, send this message to{" "}
                    <span className="font-semibold">{formatBotNumber(pending.bot_number) ?? "the assistant"}</span>:
                </p>
                <div className="flex items-center justify-between gap-3 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--muted))]/40 px-4 py-3">
                    <span className="font-mono text-lg font-semibold tracking-widest">{pending.message}</span>
                    <Button variant="ghost" size="icon" aria-label="Copy message" onClick={() => copy(pending.message)}>
                        <Copy size={16} />
                    </Button>
                </div>
                <div className="flex flex-col gap-2 sm:flex-row">
                    {pending.wa_link && (
                        <Button asChild className="flex-1">
                            <a href={pending.wa_link} target="_blank" rel="noopener noreferrer">
                                <MessageCircle size={16} /> Open WhatsApp
                            </a>
                        </Button>
                    )}
                    <Button variant="outline" className="flex-1" onClick={() => setPending(null)}>
                        Cancel
                    </Button>
                </div>
                <p className="text-xs text-[hsl(var(--muted-foreground))]">
                    The code works once and expires in 10 minutes. This page updates when it&apos;s connected.
                </p>
            </div>
        );
    } else {
        body = (
            <div className="flex items-center justify-between gap-4">
                <p className="text-sm text-[hsl(var(--muted-foreground))]">
                    Ask about your shifts, who you&apos;re working with, your leave and your tasks from WhatsApp.
                </p>
                <Button size="sm" onClick={() => createCode.mutate()} loading={createCode.isPending}>
                    Connect
                </Button>
            </div>
        );
    }

    return (
        <Card>
            <CardHeader>
                <CardTitle className="text-base flex items-center gap-2">
                    <MessageCircle size={18} /> WhatsApp assistant
                </CardTitle>
            </CardHeader>
            <CardContent>{body}</CardContent>
        </Card>
    );
}
