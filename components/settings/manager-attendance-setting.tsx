"use client";

import React from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { apiGet, apiPatch } from "@/lib/api-client";
import { toast } from "sonner";
import { Users, ChevronDown, ChevronUp } from "lucide-react";
import { cn } from "@/lib/utils";

export function ManagerAttendanceSetting() {
    const queryClient = useQueryClient();
    const [expanded, setExpanded] = React.useState(false);

    const { data: settings, isLoading } = useQuery({
        queryKey: ["business-settings"],
        queryFn: async () => {
            const res: any = await apiGet("/business/settings");
            return res.data || res || {};
        },
    });

    const mutation = useMutation({
        mutationFn: (updates: Record<string, boolean>) =>
            apiPatch("/business/settings", updates),
        onSuccess: (_data, variables) => {
            // Synchronously update the cache so switches reflect the new value
            // immediately, without waiting for the invalidateQueries refetch.
            queryClient.setQueryData(["business-settings"], (old: any = {}) => ({
                ...old,
                ...variables,
            }));
            queryClient.invalidateQueries({ queryKey: ["business-settings"] });
            toast.success("Settings updated successfully");
        },
        onError: (err: any) => {
            toast.error(err.message || "Failed to update settings");
        },
    });

    const configs = [
        {
            key: "notify_managers_attendance",
            label: "Notify Managers on Attendance",
            description: "Allow managers to receive alerts for employee clock-ins and clock-outs."
        },
        {
            key: "notify_managers_shifts",
            label: "Notify Managers on Shift Requests",
            description: "Allow managers to receive alerts for shift swaps and transfer requests."
        },
        {
            key: "notify_managers_timesheets",
            label: "Notify Managers on Timesheets",
            description: "Allow managers to receive alerts for employee timesheet submissions."
        },
        {
            key: "notify_managers_leave",
            label: "Notify Managers on Leave Requests",
            description: "Allow managers to receive alerts for employee leave requests."
        },
        {
            key: "notify_managers_new_members",
            label: "Notify Managers on New Team Members",
            description: "Allow managers to receive alerts when new team members join."
        }
    ];

    const handleToggle = (key: string, currentValue: boolean) => {
        mutation.mutate({ [key]: !currentValue });
    };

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
                        <Users size={20} /> Manager Notification Settings
                    </CardTitle>
                    <CardDescription>
                        Configure global notification preferences for all managers. If disabled here, managers will not receive notifications for that event type regardless of individual settings.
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
                            {[1, 2, 3].map((i) => (
                                <div key={i} className="h-12 w-full animate-pulse bg-[hsl(var(--muted))] rounded-lg" />
                            ))}
                        </div>
                    ) : (
                        <div className="divide-y divide-[hsl(var(--border))]">
                            {configs.map((config, idx) => {
                                const isEnabled = settings?.[config.key] ?? (config.key === 'notify_managers_attendance' ? false : true);
                                return (
                                    <div key={config.key} className={`flex items-center justify-between py-4 ${idx === 0 ? 'pt-0' : ''} ${idx === configs.length - 1 ? 'pb-0' : ''}`}>
                                        <div className="space-y-0.5">
                                            <Label htmlFor={config.key} className="text-sm font-semibold cursor-pointer">
                                                {config.label}
                                            </Label>
                                            <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                                {config.description}
                                            </p>
                                        </div>
                                        <Switch
                                            id={config.key}
                                            checked={isEnabled}
                                            onCheckedChange={() => handleToggle(config.key, isEnabled)}
                                            disabled={mutation.isPending}
                                        />
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </CardContent>
            )}
        </Card>
    );
}
