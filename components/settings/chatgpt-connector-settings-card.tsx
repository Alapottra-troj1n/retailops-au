"use client";

import React from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardTitle, CardDescription } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { apiDelete, apiGet, apiPatch } from "@/lib/api-client";
import { toast } from "sonner";
import { useConfirm } from "@/components/ui/use-confirm";
import { Bot, ChevronDown, ChevronUp, Copy, ShieldCheck, Unplug } from "lucide-react";
import { cn } from "@/lib/utils";
import { whenLabel } from "@/lib/relative-when";
import type { AccessLevel } from "@/lib/permissions/modules";
import {
    ASSISTANT_MODULES,
    WHATSAPP_SETTINGS_DEFAULTS,
    levelAllows,
    normaliseWhatsAppSettings,
    type AssistantModuleKey,
    type WhatsAppSettings,
} from "@/lib/whatsapp/access";
import { AccessSegmented } from "@/components/settings/role-permission-matrix";

/* ============================================
   ChatGPTConnectorSettingsCard — the owner's ChatGPT connection (migration 063)

   Owners only. Three parts:
     1. the on/off switch (off stops every ChatGPT call at once);
     2. how to connect (the MCP URL to paste into ChatGPT) and the ChatGPT
        accounts connected now, each with Disconnect;
     3. what it can see: the AI ACCESS LEVELS SHARED WITH THE WHATSAPP
        ASSISTANT (Business.whatsapp_modules). Changing one here changes both.
        Changes (Phase 2, migration 064) are prepared first and only made
        after the owner confirms them in ChatGPT.
   ============================================ */

/** What the selected level lets ChatGPT do, in one sentence. */
function levelSentence(mod: (typeof ASSISTANT_MODULES)[number], level: AccessLevel): string {
    if (level === "none") return "ChatGPT won't look at or change anything here.";
    const levels = mod.levels as Partial<Record<AccessLevel, string>>;
    if (level === "write" && levels.edit && levels.write) return `${levels.edit} ${levels.write}`;
    return levels[level] ?? levels.read ?? "";
}

export const CHATGPT_SETTINGS_ANCHOR = "chatgpt-connector";
const QUERY_KEY = ["chatgpt-settings"];
const MODULES_QUERY_KEY = ["whatsapp-settings"];

type Status = {
    chatgpt_enabled: boolean;
    migrated: boolean;
    mcp_url: string;
    connections: Array<{ connection_id: string; client_name: string; created_at: string; last_used_at: string | null }>;
};
type ModulesStatus = WhatsAppSettings & { modules_migrated: boolean };

function summaryFor(data: Status | undefined, modules: WhatsAppSettings["whatsapp_modules"] | null): string {
    if (!data) return "Ask ChatGPT about your venue.";
    if (!data.migrated) return "Needs a database update.";
    if (!data.chatgpt_enabled) return "Off.";
    const n = data.connections.length;
    const connected = n === 0 ? "not connected yet" : n === 1 ? "1 ChatGPT account connected" : `${n} ChatGPT accounts connected`;
    if (!modules) return `On · ${connected}`;
    const changers = ASSISTANT_MODULES.filter((m) => levelAllows(modules[m.key], "write")).length;
    return `On · ${connected} · ${changers === 0 ? "look-up only" : `can make changes in ${changers} ${changers === 1 ? "area" : "areas"}`}`;
}

export function ChatGPTConnectorSettingsCard() {
    const queryClient = useQueryClient();
    const [expanded, setExpanded] = React.useState(false);
    const [confirm, confirmDialog] = useConfirm();

    React.useEffect(() => {
        if (window.location.hash === `#${CHATGPT_SETTINGS_ANCHOR}`) setExpanded(true);
    }, []);

    const { data, isLoading } = useQuery({
        queryKey: QUERY_KEY,
        queryFn: () => apiGet<Status>("/business/chatgpt-settings"),
    });
    const { data: modulesData } = useQuery({
        queryKey: MODULES_QUERY_KEY,
        queryFn: () => apiGet<ModulesStatus>("/business/whatsapp-settings"),
    });
    const modules = (modulesData ? normaliseWhatsAppSettings(modulesData) : WHATSAPP_SETTINGS_DEFAULTS).whatsapp_modules;
    const enabled = data?.chatgpt_enabled ?? false;

    const toggle = useMutation({
        mutationFn: (val: boolean) => apiPatch<Status>("/business/chatgpt-settings", { chatgpt_enabled: val }),
        onSuccess: (saved) => {
            queryClient.setQueryData(QUERY_KEY, saved);
            toast.success(saved.chatgpt_enabled ? "ChatGPT access turned on" : "ChatGPT access turned off");
        },
        onError: (err: Error) => toast.error(err.message || "Couldn't save. Try again."),
    });

    const disconnect = useMutation({
        mutationFn: (id: string) => apiDelete<Status>(`/business/chatgpt-settings?connection_id=${encodeURIComponent(id)}`),
        onSuccess: (saved) => {
            queryClient.setQueryData(QUERY_KEY, saved);
            toast.success("ChatGPT disconnected");
        },
        onError: (err: Error) => toast.error(err.message || "Couldn't disconnect. Try again."),
    });

    const levels = useMutation({
        mutationFn: (patch: Partial<Record<AssistantModuleKey, AccessLevel>>) =>
            apiPatch<ModulesStatus>("/business/whatsapp-settings", { whatsapp_modules: patch }),
        onSuccess: (saved) => {
            queryClient.setQueryData(MODULES_QUERY_KEY, saved);
            toast.success("AI access updated");
        },
        onError: (err: Error) => toast.error(err.message || "Couldn't save. Try again."),
    });

    const copyUrl = async () => {
        if (!data?.mcp_url) return;
        try {
            await navigator.clipboard.writeText(data.mcp_url);
            toast.success("Link copied");
        } catch {
            toast.error("Couldn't copy. Select the link and copy it.");
        }
    };

    return (
        <Card id={CHATGPT_SETTINGS_ANCHOR} className="scroll-mt-24 animate-in fade-in duration-200">
            <button
                type="button"
                onClick={() => setExpanded(!expanded)}
                aria-expanded={expanded}
                className={cn(
                    "w-full p-6 flex items-center justify-between gap-4 hover:bg-[hsl(var(--muted))]/10 transition-colors text-left",
                    expanded ? "rounded-t-xl border-b border-[hsl(var(--border))]" : "rounded-xl"
                )}
            >
                <div className="min-w-0 space-y-1">
                    <CardTitle className="flex items-center gap-2 text-base font-bold">
                        <Bot size={20} aria-hidden="true" /> ChatGPT
                    </CardTitle>
                    <CardDescription>{summaryFor(data, modulesData ? modules : null)}</CardDescription>
                </div>
                <div className="shrink-0 text-[hsl(var(--muted-foreground))]">
                    {expanded ? <ChevronUp size={20} /> : <ChevronDown size={20} />}
                </div>
            </button>

            {expanded && (
                <CardContent className="p-0">
                    {isLoading || !data ? (
                        <div className="space-y-3 p-6">
                            <div className="h-12 w-full animate-pulse rounded-lg bg-[hsl(var(--muted))]" />
                            <div className="h-24 w-full animate-pulse rounded-lg bg-[hsl(var(--muted))]" />
                        </div>
                    ) : (
                        <div className="divide-y divide-[hsl(var(--border))]">
                            {!data.migrated && (
                                <p className="px-6 py-4 text-sm text-[hsl(var(--warning-fg))]">
                                    Needs a database update (migration 063) before it can be turned on.
                                </p>
                            )}

                            {/* 1. On / off */}
                            <div className="flex items-center justify-between gap-6 p-6">
                                <div className="space-y-0.5">
                                    <Label htmlFor="chatgpt_enabled" className="text-sm font-semibold cursor-pointer">
                                        ChatGPT access
                                    </Label>
                                    <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                        Ask ChatGPT about rosters, attendance, leave and more, using your own ChatGPT account. Only you, the owner, can connect it.
                                    </p>
                                </div>
                                <Switch
                                    id="chatgpt_enabled"
                                    checked={enabled}
                                    onCheckedChange={(val) => toggle.mutate(val)}
                                    disabled={toggle.isPending || !data.migrated}
                                />
                            </div>

                            {/* 2. Connect */}
                            <section aria-labelledby="chatgpt-connect-heading" className={cn("space-y-3 p-6", !enabled && "opacity-60")}>
                                <h3 id="chatgpt-connect-heading" className="text-sm font-semibold">Connect ChatGPT</h3>
                                <ol className="list-decimal space-y-1 pl-5 text-xs text-[hsl(var(--muted-foreground))]">
                                    <li>In ChatGPT, open Settings → Apps &amp; Connectors and turn on Developer mode (under Advanced).</li>
                                    <li>Choose Create, name it &ldquo;RetailOps AU&rdquo;, paste the link below, and pick OAuth.</li>
                                    <li>Sign in here when asked and press Allow.</li>
                                </ol>
                                <div className="flex items-center gap-2">
                                    <code className="min-w-0 flex-1 truncate rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--muted))]/40 px-3 py-2 text-xs">
                                        {data.mcp_url}
                                    </code>
                                    <Button type="button" variant="outline" size="sm" onClick={copyUrl} aria-label="Copy connector link">
                                        <Copy size={14} aria-hidden="true" /> Copy
                                    </Button>
                                </div>

                                {data.connections.length > 0 && (
                                    <ul className="mt-2 divide-y divide-[hsl(var(--border))] rounded-lg border border-[hsl(var(--border))]">
                                        {data.connections.map((c) => (
                                            <li key={c.connection_id} className="flex items-center justify-between gap-4 px-4 py-3">
                                                <div className="min-w-0">
                                                    <p className="truncate text-sm font-medium">{c.client_name}</p>
                                                    <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                                        Connected {whenLabel(c.created_at)}
                                                        {c.last_used_at ? ` · last used ${whenLabel(c.last_used_at)}` : " · not used yet"}
                                                    </p>
                                                </div>
                                                <Button
                                                    type="button"
                                                    variant="outline"
                                                    size="sm"
                                                    disabled={disconnect.isPending}
                                                    onClick={async () => {
                                                        if (!(await confirm({
                                                            title: `Disconnect ${c.client_name}?`,
                                                            description: "Its access to your business is revoked straight away. To use it again you'll need to reconnect it in ChatGPT.",
                                                            confirmLabel: "Disconnect ChatGPT",
                                                            variant: "danger",
                                                        }))) return;
                                                        disconnect.mutate(c.connection_id);
                                                    }}
                                                >
                                                    <Unplug size={14} aria-hidden="true" /> Disconnect
                                                </Button>
                                            </li>
                                        ))}
                                    </ul>
                                )}
                            </section>

                            {/* 3. What it can see — shared with WhatsApp */}
                            <section aria-labelledby="chatgpt-access-heading" className={cn("p-6", !enabled && "opacity-60")}>
                                <h3 id="chatgpt-access-heading" className="text-sm font-semibold">What it can do</h3>
                                <p className="mt-0.5 text-xs text-[hsl(var(--muted-foreground))]">
                                    The same AI access levels as your WhatsApp assistant: change one here and it changes for both. Before any change, ChatGPT shows you exactly what it will do and waits for you to confirm. A new level applies to ChatGPT straight away, with no need to reconnect. If ChatGPT still says it can only view, ask it to check its access levels.
                                </p>
                                <ul className="mt-4 divide-y divide-[hsl(var(--border))] rounded-lg border border-[hsl(var(--border))]">
                                    {ASSISTANT_MODULES.map((m) => {
                                        const level = modules[m.key];
                                        return (
                                            <li
                                                key={m.key}
                                                className="flex flex-col gap-2.5 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-6"
                                            >
                                                <div className="min-w-0">
                                                    <p className="text-sm font-medium">{m.label}</p>
                                                    <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                                        {levelSentence(m, level)}
                                                    </p>
                                                </div>
                                                <AccessSegmented
                                                    value={level}
                                                    label={`${m.label} access for AI assistants`}
                                                    maxLevel={m.ceiling}
                                                    unavailableHint="Not available to AI assistants"
                                                    disabled={levels.isPending || !modulesData?.modules_migrated}
                                                    onChange={(next) => {
                                                        if (next !== level) levels.mutate({ [m.key]: next });
                                                    }}
                                                />
                                            </li>
                                        );
                                    })}
                                </ul>
                                <p className="mt-4 flex items-start gap-2 text-xs text-[hsl(var(--muted-foreground))]">
                                    <ShieldCheck size={14} className="mt-px shrink-0" aria-hidden="true" />
                                    Payroll, pay rates, tax file numbers, bank details and settings are never available to ChatGPT. Every change follows the same rules as the app and is recorded in the audit log.
                                </p>
                            </section>
                        </div>
                    )}
                </CardContent>
            )}
            {confirmDialog}
        </Card>
    );
}
