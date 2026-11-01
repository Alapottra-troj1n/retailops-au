"use client";

import React from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardTitle, CardDescription } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { apiGet, apiPatch } from "@/lib/api-client";
import { toast } from "sonner";
import { MessageCircle, ChevronDown, ChevronUp } from "lucide-react";
import { cn } from "@/lib/utils";
import {
    WHATSAPP_SETTINGS_DEFAULTS,
    normaliseWhatsAppSettings,
    type WhatsAppSettings,
} from "@/lib/whatsapp/access";

/* ============================================
   WhatsAppAssistantSettingsCard — the owner's switches for the WhatsApp bot

   Same collapsible shell as the other settings cards; every switch saves on
   change. The assistant answers as each person, inside their own role, so
   these switches only decide WHO may use it, never what it may show.
   ============================================ */

const QUERY_KEY = ["whatsapp-settings"];

type Status = WhatsAppSettings & { configured: boolean; migrated: boolean; linked_count: number };

const ROWS: { key: keyof WhatsAppSettings; label: string; hint: string; dependent?: boolean }[] = [
    {
        key: "whatsapp_assistant_enabled",
        label: "Turn on the WhatsApp assistant",
        hint: "People connect their own number in Profile, then ask about their shifts, leave and tasks on WhatsApp. It can only look things up; changes still happen in the app.",
    },
    {
        key: "whatsapp_allow_managers",
        label: "Managers and custom roles",
        hint: "They see what their role sees in the app: the roster, attendance, approvals, tasks and orders. Never payroll, pay rates or settings.",
        dependent: true,
    },
    {
        key: "whatsapp_allow_staff",
        label: "Staff and supervisors",
        hint: "Staff see their own shifts, who they work with, their leave and their tasks. Nothing about anyone else's hours or pay.",
        dependent: true,
    },
];

export function WhatsAppAssistantSettingsCard() {
    const queryClient = useQueryClient();
    const [expanded, setExpanded] = React.useState(false);

    const { data, isLoading } = useQuery({
        queryKey: QUERY_KEY,
        queryFn: () => apiGet<Status>("/business/whatsapp-settings"),
    });
    const settings = data ? normaliseWhatsAppSettings(data) : WHATSAPP_SETTINGS_DEFAULTS;

    const mutation = useMutation({
        mutationFn: (updates: Partial<WhatsAppSettings>) =>
            apiPatch<Status>("/business/whatsapp-settings", updates),
        onSuccess: (saved) => {
            queryClient.setQueryData(QUERY_KEY, saved);
            toast.success("WhatsApp assistant settings saved");
        },
        onError: (err: Error) => toast.error(err.message || "Failed to save WhatsApp assistant settings"),
    });

    const enabled = settings.whatsapp_assistant_enabled;
    const summary = !enabled
        ? "Off. Staff can't use the assistant on WhatsApp."
        : `On. ${data?.linked_count ?? 0} ${data?.linked_count === 1 ? "person has" : "people have"} connected a number.`;

    return (
        <Card className="animate-in fade-in duration-200">
            <button
                type="button"
                onClick={() => setExpanded(!expanded)}
                className={cn(
                    "w-full p-6 flex items-center justify-between hover:bg-[hsl(var(--muted))]/10 transition-colors text-left",
                    expanded ? "rounded-t-xl border-b border-[hsl(var(--border))]" : "rounded-xl"
                )}
            >
                <div className="space-y-1">
                    <CardTitle className="flex items-center gap-2 text-base font-bold">
                        <MessageCircle size={20} /> WhatsApp Assistant
                    </CardTitle>
                    <CardDescription>{summary}</CardDescription>
                </div>
                <div className="text-[hsl(var(--muted-foreground))]">
                    {expanded ? <ChevronUp size={20} /> : <ChevronDown size={20} />}
                </div>
            </button>

            {expanded && (
                <CardContent className="p-6">
                    {isLoading ? (
                        <div className="space-y-4">
                            {[1, 2, 3].map((i) => (
                                <div key={i} className="h-12 w-full animate-pulse bg-[hsl(var(--muted))] rounded-lg" />
                            ))}
                        </div>
                    ) : (
                        <>
                            {data && !data.migrated && (
                                <p className="mb-4 text-sm text-[hsl(var(--warning-fg))]">
                                    Needs a database update (migration 053) before it can be turned on.
                                </p>
                            )}
                            {data && data.migrated && !data.configured && (
                                <p className="mb-4 text-sm text-[hsl(var(--muted-foreground))]">
                                    The app&apos;s WhatsApp number isn&apos;t configured yet, so nobody can connect until it is.
                                </p>
                            )}
                            <div className="divide-y divide-[hsl(var(--border))]">
                                {ROWS.map((row, i) => (
                                    <div
                                        key={row.key}
                                        className={cn(
                                            "flex items-center justify-between gap-6",
                                            i === 0 ? "pb-4" : "py-4 last:pb-0",
                                            row.dependent && !enabled && "opacity-50"
                                        )}
                                    >
                                        <div className="space-y-0.5">
                                            <Label htmlFor={row.key} className="text-sm font-semibold cursor-pointer">
                                                {row.label}
                                            </Label>
                                            <p className="text-xs text-[hsl(var(--muted-foreground))]">{row.hint}</p>
                                        </div>
                                        <Switch
                                            id={row.key}
                                            checked={settings[row.key]}
                                            onCheckedChange={(val) => mutation.mutate({ [row.key]: val })}
                                            disabled={mutation.isPending || (row.dependent && !enabled) || (data && !data.migrated)}
                                        />
                                    </div>
                                ))}
                            </div>
                        </>
                    )}
                </CardContent>
            )}
        </Card>
    );
}
