"use client";

import React from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { NativeSelect } from "@/components/ui/native-select";
import { apiGet, apiPatch } from "@/lib/api-client";
import { toast } from "sonner";
import { BellRing, ChevronDown, ChevronUp, Minus, Plus, Receipt, Users } from "lucide-react";
import { cn } from "@/lib/utils";
import { NewFeatureBadge } from "@/components/sales-entry/sales-entry-badges";
import {
    SALES_VARIANCE_DEFAULT_THRESHOLD,
    SALES_VARIANCE_MAX_THRESHOLD,
    SALES_VARIANCE_MIN_THRESHOLD,
    SALES_VARIANCE_PRESETS,
    SALES_DEFAULT_CLERKS,
    SALES_MAX_CLERKS,
    SALES_MIN_CLERKS,
    SALES_REMINDER_DEFAULTS,
    SALES_REMINDER_LEAD_OPTIONS,
    describeLead,
    normaliseSalesReminderSettings,
    validateSalesThreshold,
    type SalesReminderSettings,
} from "@/lib/sales-entry";

/* ============================================
   SalesEntrySettingsCard — the Sales Entry settings

   1. The mismatch limit: how far the safe drop may be from cash sales before
      the owner is notified.
   2. The "Enter your sales" reminder: on/off, and how many minutes before the
      shift ends it is pushed to the person on the shift.
   Same collapsible shell as the other settings cards. A preset saves on tap;
   a typed amount saves on the button, so a half-typed "1" never goes live.
   ============================================ */

const QUERY_KEY = ["sales-entry-settings"];

interface SalesEntrySettings extends SalesReminderSettings {
    sales_variance_threshold: number;
    /** Clerk rows the staff form opens with (migration 057). */
    sales_entry_default_clerks: number;
}

export function SalesEntrySettingsCard() {
    const queryClient = useQueryClient();
    const [expanded, setExpanded] = React.useState(false);
    const [custom, setCustom] = React.useState("");

    const { data, isLoading } = useQuery({
        queryKey: QUERY_KEY,
        queryFn: () => apiGet<SalesEntrySettings>("/business/sales-entry-settings"),
    });
    const threshold = Number(data?.sales_variance_threshold ?? SALES_VARIANCE_DEFAULT_THRESHOLD);
    const reminder = data ? normaliseSalesReminderSettings(data) : SALES_REMINDER_DEFAULTS;
    const lead = reminder.sales_reminder_lead_minutes;
    const clerks = Number(data?.sales_entry_default_clerks ?? SALES_DEFAULT_CLERKS);
    const leadOptions = (SALES_REMINDER_LEAD_OPTIONS as readonly number[]).includes(lead)
        ? SALES_REMINDER_LEAD_OPTIONS
        : [...SALES_REMINDER_LEAD_OPTIONS, lead].sort((a, b) => a - b);

    React.useEffect(() => {
        if (data) setCustom(threshold.toFixed(2));
    }, [data, threshold]);

    const save = useMutation({
        mutationFn: (updates: Partial<SalesEntrySettings>) =>
            apiPatch<SalesEntrySettings>("/business/sales-entry-settings", updates),
        onSuccess: (saved) => {
            queryClient.setQueryData(QUERY_KEY, saved);
            // Open sales dialogs and summaries read the limit through the task query.
            queryClient.invalidateQueries({ queryKey: ["sales-task"] });
            toast.success("Sales Entry settings saved");
        },
        onError: (err: Error) => toast.error(err.message || "Failed to save Sales Entry settings"),
    });
    const mutation = {
        isPending: save.isPending,
        mutate: (value: number) => save.mutate({ sales_variance_threshold: value }),
    };

    const typed = validateSalesThreshold(custom);
    const typedChanged = "value" in typed && typed.value !== threshold;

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
                        <Receipt size={20} /> Sales Entry <NewFeatureBadge feature="sales_entry" />
                    </CardTitle>
                    <CardDescription>
                        {clerks} clerk{clerks === 1 ? "" : "s"} per entry. Mismatch alert at ${threshold.toFixed(2)}.{" "}
                        {reminder.sales_reminder_enabled
                            ? `Staff are reminded ${describeLead(lead)} before their shift ends.`
                            : "The before-clock-out reminder is off."}
                    </CardDescription>
                </div>
                <div className="text-[hsl(var(--muted-foreground))]">
                    {expanded ? <ChevronUp size={20} /> : <ChevronDown size={20} />}
                </div>
            </button>

            {expanded && (
                <CardContent className="p-6">
                    {isLoading ? (
                        <div className="h-24 w-full animate-pulse bg-[hsl(var(--muted))] rounded-lg" />
                    ) : (
                        <div className="space-y-4">
                            {/* How many clerk rows the staff form opens with */}
                            <div className="flex flex-col gap-3 border-b border-[hsl(var(--border))] pb-5 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
                                <div className="space-y-0.5">
                                    <Label id="sales_default_clerks_label" className="flex items-center gap-1.5 text-sm font-semibold">
                                        <Users size={15} className="text-[hsl(var(--muted-foreground))]" /> Clerks per sales entry
                                    </Label>
                                    <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                        How many clerk rows the staff form starts with — one per register. Staff can submit
                                        each clerk on its own until they clock out, and add more if needed. Default: {SALES_DEFAULT_CLERKS}.
                                    </p>
                                </div>
                                <div className="flex shrink-0 items-center gap-2" role="group" aria-labelledby="sales_default_clerks_label">
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="icon"
                                        aria-label="One fewer clerk"
                                        disabled={save.isPending || clerks <= SALES_MIN_CLERKS}
                                        onClick={() => save.mutate({ sales_entry_default_clerks: clerks - 1 })}
                                    >
                                        <Minus size={16} />
                                    </Button>
                                    <span className="w-10 text-center text-lg font-bold tabular-nums" aria-live="polite">{clerks}</span>
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="icon"
                                        aria-label="One more clerk"
                                        disabled={save.isPending || clerks >= SALES_MAX_CLERKS}
                                        onClick={() => save.mutate({ sales_entry_default_clerks: clerks + 1 })}
                                    >
                                        <Plus size={16} />
                                    </Button>
                                </div>
                            </div>

                            <div className="space-y-0.5">
                                <Label className="text-sm font-semibold">Mismatch limit</Label>
                                <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                    The safe drop should equal cash sales, so the drawer goes back to its float. When the
                                    difference is this amount or more — over or short — you get a notification and the entry
                                    is flagged. Applies to entries submitted from now on. Default: $2.00.
                                </p>
                            </div>

                            <div className="flex flex-wrap gap-2">
                                {SALES_VARIANCE_PRESETS.map((p) => (
                                    <button
                                        key={p}
                                        type="button"
                                        disabled={mutation.isPending}
                                        onClick={() => mutation.mutate(p)}
                                        className={cn(
                                            "rounded-lg border px-3 py-1.5 text-sm font-bold tabular-nums transition-colors",
                                            threshold === p
                                                ? "border-[hsl(var(--brand))] bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))]"
                                                : "border-[hsl(var(--border))] text-[hsl(var(--foreground))] hover:border-[hsl(var(--brand))]/40 hover:bg-[hsl(var(--muted))]/50"
                                        )}
                                    >
                                        ${p.toFixed(2)}
                                    </button>
                                ))}
                            </div>

                            <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                                <div className="w-full sm:w-44">
                                    <Label htmlFor="sales_variance_threshold" className="text-xs font-semibold">Or type an amount</Label>
                                    <div className="relative mt-1">
                                        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-[hsl(var(--muted-foreground))]">$</span>
                                        <Input
                                            id="sales_variance_threshold"
                                            inputMode="decimal"
                                            value={custom}
                                            onChange={(e) => setCustom(e.target.value)}
                                            onKeyDown={(e) => {
                                                if (e.key === "Enter" && "value" in typed && typedChanged) mutation.mutate(typed.value);
                                            }}
                                            className="pl-6 tabular-nums"
                                        />
                                    </div>
                                </div>
                                <Button
                                    type="button"
                                    disabled={!typedChanged || mutation.isPending}
                                    loading={mutation.isPending}
                                    onClick={() => "value" in typed && mutation.mutate(typed.value)}
                                >
                                    Save limit
                                </Button>
                            </div>
                            {"error" in typed && custom.trim() !== "" && (
                                <p className="text-xs font-medium text-rose-600">{typed.error}</p>
                            )}
                            <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                                Between ${SALES_VARIANCE_MIN_THRESHOLD.toFixed(2)} and ${SALES_VARIANCE_MAX_THRESHOLD.toFixed(2)}.
                            </p>

                            {/* The "Enter your sales" reminder */}
                            <div className="mt-2 space-y-4 border-t border-[hsl(var(--border))] pt-5">
                                <div className="flex items-center justify-between gap-6">
                                    <div className="space-y-0.5">
                                        <Label htmlFor="sales_reminder_enabled" className="flex items-center gap-1.5 text-sm font-semibold cursor-pointer">
                                            <BellRing size={15} className="text-[hsl(var(--muted-foreground))]" /> Remind staff to enter sales
                                        </Label>
                                        <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                            A push notification to the person on the shift if their sales are not submitted yet,
                                            so they enter them before trying to clock out.
                                        </p>
                                    </div>
                                    <Switch
                                        id="sales_reminder_enabled"
                                        checked={reminder.sales_reminder_enabled}
                                        onCheckedChange={(val) => save.mutate({ sales_reminder_enabled: val })}
                                        disabled={save.isPending}
                                    />
                                </div>
                                <div className={cn(
                                    "flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6",
                                    !reminder.sales_reminder_enabled && "opacity-50"
                                )}>
                                    <div className="space-y-0.5">
                                        <Label htmlFor="sales_reminder_lead_minutes" className="text-sm font-semibold">
                                            Send it
                                        </Label>
                                        <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                            How long before the shift ends. Default: 30 minutes.
                                        </p>
                                    </div>
                                    <div className="w-full sm:w-56 shrink-0">
                                        <NativeSelect
                                            id="sales_reminder_lead_minutes"
                                            value={lead}
                                            disabled={!reminder.sales_reminder_enabled || save.isPending}
                                            onChange={(e) => save.mutate({ sales_reminder_lead_minutes: Number(e.target.value) })}
                                        >
                                            {leadOptions.map((m) => (
                                                <option key={m} value={m}>{describeLead(m)} before shift ends</option>
                                            ))}
                                        </NativeSelect>
                                    </div>
                                </div>
                            </div>
                        </div>
                    )}
                </CardContent>
            )}
        </Card>
    );
}
