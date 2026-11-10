"use client";

import React from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardTitle, CardDescription } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { apiGet, apiPatch } from "@/lib/api-client";
import { toast } from "sonner";
import { MessageCircle, ChevronDown, ChevronUp, ShieldCheck } from "lucide-react";
import { cn } from "@/lib/utils";
import { ACCESS_LEVEL_LABELS, type AccessLevel } from "@/lib/permissions/modules";
import {
    ASSISTANT_MODULES,
    WHATSAPP_SETTINGS_DEFAULTS,
    levelAllows,
    normaliseWhatsAppSettings,
    type AssistantModuleKey,
    type WhatsAppSettings,
} from "@/lib/whatsapp/access";
import { AccessSegmented } from "@/components/settings/role-permission-matrix";
import {
    WhatsAppConnectPanel,
    WHATSAPP_LINK_QUERY_KEY,
    WHATSAPP_SETTINGS_ANCHOR,
} from "@/components/settings/whatsapp-connect-card";

/* ============================================
   WhatsAppAssistantSettingsCard — the one home for the owner's WhatsApp bot

   Owners only (2026-11-10). Three parts, in the order an owner sets it up:
     1. the on/off switch;
     2. their number (connect / disconnect inline — WhatsAppConnectPanel);
     3. what it can do: per module, the SAME four-level scale and control as
        Custom Roles (AccessSegmented), capped at what each module supports
        on WhatsApp. Each row says, in words, what its current level allows.

   Collapsed, the header still answers "is it on, is my number connected,
   can it change anything" so the owner rarely has to open it.
   Opens itself when reached via /owner/settings#whatsapp-assistant (the
   Profile row links there).
   ============================================ */

const QUERY_KEY = ["whatsapp-settings"];

type Status = WhatsAppSettings & {
    configured: boolean;
    migrated: boolean;
    modules_migrated: boolean;
    linked_count: number;
};

type SettingsPatch = {
    whatsapp_assistant_enabled?: boolean;
    whatsapp_modules?: Partial<Record<AssistantModuleKey, AccessLevel>>;
};

const UNAVAILABLE_HINT = "Not available on WhatsApp";

/** What the selected level lets the assistant do, in one sentence. */
function levelSentence(mod: (typeof ASSISTANT_MODULES)[number], level: AccessLevel): string {
    if (level === "none") return `Won't look at or change anything in ${mod.label}.`;
    const levels = mod.levels as Partial<Record<AccessLevel, string>>;
    // Full access lists the step it adds on top of Add & edit.
    if (level === "write" && levels.edit && levels.write) return `${levels.edit} ${levels.write}`;
    return levels[level] ?? "";
}

function summaryFor(data: Status | undefined, enabled: boolean): string {
    if (!data) return "Ask about your venue and act on approvals from WhatsApp.";
    if (!enabled) return "Off.";
    const number = data.linked_count ? "your number is connected" : "connect your number to start";
    const changers = ASSISTANT_MODULES.filter((m) => levelAllows(data.whatsapp_modules[m.key], "write")).length;
    const changes = changers === 0 ? "look-up only" : `can make changes in ${changers} ${changers === 1 ? "area" : "areas"}`;
    return `On · ${number} · ${changes}`;
}

export function WhatsAppAssistantSettingsCard() {
    const queryClient = useQueryClient();
    const [expanded, setExpanded] = React.useState(false);

    // Arriving from Profile's "Manage in Settings" opens the card. Read in an
    // effect, never during render (hydration).
    React.useEffect(() => {
        if (window.location.hash === `#${WHATSAPP_SETTINGS_ANCHOR}`) setExpanded(true);
    }, []);

    const { data, isLoading } = useQuery({
        queryKey: QUERY_KEY,
        queryFn: () => apiGet<Status>("/business/whatsapp-settings"),
    });
    const settings = data ? normaliseWhatsAppSettings(data) : WHATSAPP_SETTINGS_DEFAULTS;
    const enabled = settings.whatsapp_assistant_enabled;

    const mutation = useMutation({
        mutationFn: (updates: SettingsPatch) => apiPatch<Status>("/business/whatsapp-settings", updates),
        onSuccess: (saved) => {
            queryClient.setQueryData(QUERY_KEY, saved);
            toast.success("WhatsApp assistant updated");
        },
        onError: (err: Error) => toast.error(err.message || "Couldn't save. Try again."),
    });

    const refreshSummary = React.useCallback(() => {
        queryClient.invalidateQueries({ queryKey: QUERY_KEY });
        queryClient.invalidateQueries({ queryKey: WHATSAPP_LINK_QUERY_KEY });
    }, [queryClient]);

    const modulesLocked = !enabled || !data?.modules_migrated || mutation.isPending;

    return (
        <Card id={WHATSAPP_SETTINGS_ANCHOR} className="scroll-mt-24 animate-in fade-in duration-200">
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
                        <MessageCircle size={20} aria-hidden="true" /> WhatsApp Assistant
                    </CardTitle>
                    <CardDescription>{summaryFor(data, enabled)}</CardDescription>
                </div>
                <div className="shrink-0 text-[hsl(var(--muted-foreground))]">
                    {expanded ? <ChevronUp size={20} /> : <ChevronDown size={20} />}
                </div>
            </button>

            {expanded && (
                <CardContent className="p-0">
                    {isLoading ? (
                        <div className="space-y-3 p-6">
                            <div className="h-12 w-full animate-pulse rounded-lg bg-[hsl(var(--muted))]" />
                            <div className="h-24 w-full animate-pulse rounded-lg bg-[hsl(var(--muted))]" />
                        </div>
                    ) : (
                        <div className="divide-y divide-[hsl(var(--border))]">
                            {data && !data.migrated && (
                                <p className="px-6 py-4 text-sm text-[hsl(var(--warning-fg))]">
                                    Needs a database update (migration 053) before it can be turned on.
                                </p>
                            )}

                            {/* 1. On / off */}
                            <div className="flex items-center justify-between gap-6 p-6">
                                <div className="space-y-0.5">
                                    <Label htmlFor="whatsapp_assistant_enabled" className="text-sm font-semibold cursor-pointer">
                                        WhatsApp assistant
                                    </Label>
                                    <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                        Message it about your venue, and let it act for you where you allow it. Only you, the owner, can use it.
                                    </p>
                                </div>
                                <Switch
                                    id="whatsapp_assistant_enabled"
                                    checked={enabled}
                                    onCheckedChange={(val) => mutation.mutate({ whatsapp_assistant_enabled: val })}
                                    disabled={mutation.isPending || (data && !data.migrated)}
                                />
                            </div>

                            {/* 2. Your number */}
                            <section aria-labelledby="wa-number-heading" className="space-y-3 p-6">
                                <h3 id="wa-number-heading" className="text-sm font-semibold">Your number</h3>
                                <WhatsAppConnectPanel enabled={enabled} onChange={refreshSummary} />
                            </section>

                            {/* 3. What it can do */}
                            <section aria-labelledby="wa-access-heading" className={cn("p-6", !enabled && "opacity-60")}>
                                <h3 id="wa-access-heading" className="text-sm font-semibold">What it can do</h3>
                                <p className="mt-0.5 text-xs text-[hsl(var(--muted-foreground))]">
                                    Same levels as Custom Roles. Before any change, the assistant tells you exactly what it will do and waits for you to reply YES.
                                </p>

                                {data && data.migrated && !data.modules_migrated && (
                                    <p className="mt-3 text-sm text-[hsl(var(--warning-fg))]">
                                        Needs a database update (migration 060) before access can be changed. Until then it can only look things up.
                                    </p>
                                )}

                                <ul className="mt-4 divide-y divide-[hsl(var(--border))] rounded-lg border border-[hsl(var(--border))]">
                                    {ASSISTANT_MODULES.map((m) => {
                                        const level = settings.whatsapp_modules[m.key];
                                        return (
                                            <li
                                                key={m.key}
                                                className="flex flex-col gap-2.5 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-6"
                                            >
                                                <div className="min-w-0">
                                                    <p id={`wa-module-${m.key}`} className="text-sm font-medium">{m.label}</p>
                                                    <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                                        {levelSentence(m, level)}
                                                        {m.ceiling !== "write" && (
                                                            <span className="text-[hsl(var(--muted-foreground))]">
                                                                {" "}Up to {ACCESS_LEVEL_LABELS[m.ceiling]} on WhatsApp.
                                                            </span>
                                                        )}
                                                    </p>
                                                </div>
                                                <AccessSegmented
                                                    value={level}
                                                    label={`${m.label} access on WhatsApp`}
                                                    maxLevel={m.ceiling}
                                                    unavailableHint={UNAVAILABLE_HINT}
                                                    disabled={modulesLocked}
                                                    onChange={(next) => {
                                                        if (next !== level) mutation.mutate({ whatsapp_modules: { [m.key]: next } });
                                                    }}
                                                />
                                            </li>
                                        );
                                    })}
                                </ul>

                                <p className="mt-4 flex items-start gap-2 text-xs text-[hsl(var(--muted-foreground))]">
                                    <ShieldCheck size={14} className="mt-px shrink-0" aria-hidden="true" />
                                    Payroll, pay rates, bank details and settings are never available on WhatsApp. Every change follows the same rules as the app and is recorded in the audit log.
                                </p>
                            </section>
                        </div>
                    )}
                </CardContent>
            )}
        </Card>
    );
}
