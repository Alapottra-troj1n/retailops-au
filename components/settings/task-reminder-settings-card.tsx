"use client";

import React from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardTitle, CardDescription } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { apiGet, apiPatch } from "@/lib/api-client";
import { toast } from "sonner";
import { BellRing, ChevronDown, ChevronUp } from "lucide-react";
import { cn } from "@/lib/utils";
import {
    TASK_REMINDER_DEFAULTS,
    TASK_REMINDER_INTERVAL_OPTIONS,
    describeInterval,
    normaliseTaskReminderSettings,
    type TaskReminderSettings,
} from "@/lib/task-reminders";

/* ============================================
   TaskReminderSettingsCard — how often staff are nudged about unfinished tasks

   Same collapsible shell as the other settings cards. Both controls save as
   soon as they change: a switch and a choice from a short list, with nothing
   half-typed to protect.
   ============================================ */

const QUERY_KEY = ["task-reminder-settings"];

export function TaskReminderSettingsCard() {
    const queryClient = useQueryClient();
    const [expanded, setExpanded] = React.useState(false);

    const { data, isLoading } = useQuery({
        queryKey: QUERY_KEY,
        queryFn: () => apiGet<TaskReminderSettings>("/business/task-reminder-settings"),
    });
    const settings = data ? normaliseTaskReminderSettings(data) : TASK_REMINDER_DEFAULTS;

    const mutation = useMutation({
        mutationFn: (updates: Partial<TaskReminderSettings>) =>
            apiPatch<TaskReminderSettings>("/business/task-reminder-settings", updates),
        onSuccess: (saved) => {
            queryClient.setQueryData(QUERY_KEY, saved);
            toast.success("Task reminder settings saved");
        },
        onError: (err: Error) => toast.error(err.message || "Failed to save task reminder settings"),
    });

    const interval = settings.task_reminder_interval_minutes;
    const options = (TASK_REMINDER_INTERVAL_OPTIONS as readonly number[]).includes(interval)
        ? TASK_REMINDER_INTERVAL_OPTIONS
        : [...TASK_REMINDER_INTERVAL_OPTIONS, interval].sort((a, b) => a - b);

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
                        <BellRing size={20} /> Task Reminders
                    </CardTitle>
                    <CardDescription>
                        {settings.task_reminders_enabled
                            ? `Staff with unfinished tasks are reminded every ${describeInterval(interval)} during their shift.`
                            : "Repeat reminders for unfinished tasks are off."}
                    </CardDescription>
                </div>
                <div className="text-[hsl(var(--muted-foreground))]">
                    {expanded ? <ChevronUp size={20} /> : <ChevronDown size={20} />}
                </div>
            </button>

            {expanded && (
                <CardContent className="p-6">
                    {isLoading ? (
                        <div className="space-y-4">
                            {[1, 2].map((i) => (
                                <div key={i} className="h-12 w-full animate-pulse bg-[hsl(var(--muted))] rounded-lg" />
                            ))}
                        </div>
                    ) : (
                        <div className="divide-y divide-[hsl(var(--border))]">
                            <div className="flex items-center justify-between gap-6 pb-4">
                                <div className="space-y-0.5">
                                    <Label htmlFor="task_reminders_enabled" className="text-sm font-semibold cursor-pointer">
                                        Remind staff about unfinished tasks
                                    </Label>
                                    <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                        While someone is clocked in and still has tasks left, they get a reminder until the tasks are done or the shift ends.
                                    </p>
                                </div>
                                <Switch
                                    id="task_reminders_enabled"
                                    checked={settings.task_reminders_enabled}
                                    onCheckedChange={(val) => mutation.mutate({ task_reminders_enabled: val })}
                                    disabled={mutation.isPending}
                                />
                            </div>
                            <div className={cn(
                                "flex flex-col gap-3 pt-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6",
                                !settings.task_reminders_enabled && "opacity-50"
                            )}>
                                <div className="space-y-0.5">
                                    <Label htmlFor="task_reminder_interval_minutes" className="text-sm font-semibold">
                                        Remind every
                                    </Label>
                                    <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                        The first reminder comes this long after the shift starts or after the clock-in notice, then repeats. Default: 1 hour.
                                    </p>
                                </div>
                                <div className="w-full sm:w-44 shrink-0">
                                    <NativeSelect
                                        id="task_reminder_interval_minutes"
                                        value={interval}
                                        disabled={!settings.task_reminders_enabled || mutation.isPending}
                                        onChange={(e) => mutation.mutate({ task_reminder_interval_minutes: Number(e.target.value) })}
                                    >
                                        {options.map((m) => (
                                            <option key={m} value={m}>{describeInterval(m)}</option>
                                        ))}
                                    </NativeSelect>
                                </div>
                            </div>
                        </div>
                    )}
                </CardContent>
            )}
        </Card>
    );
}
