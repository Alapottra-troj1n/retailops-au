"use client";

import React from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { apiGet, apiPatch } from "@/lib/api-client";
import { toast } from "sonner";
import { Bell, Clock, ArrowLeftRight, FileText, UserPlus, Calendar, ChevronDown, ChevronUp, ClipboardCheck, CalendarOff, Receipt, GraduationCap } from "lucide-react";
import { cn } from "@/lib/utils";

const NOTIFICATION_CONFIG = [
    {
        type: "ATTENDANCE_CLOCK_EVENT",
        label: "Attendance Events",
        description: "Notify when employees clock in or out, or start or end a break.",
        icon: Clock,
    },
    {
        type: "SHIFT_SWAP_REQUESTED",
        label: "Shift Requests",
        description: "Notify when a shift swap or transfer is requested.",
        icon: ArrowLeftRight,
    },
    {
        type: "TIMESHEET_SUBMITTED",
        label: "Timesheet Submissions",
        description: "Notify when an employee submits a timesheet for approval.",
        icon: FileText,
    },
    {
        type: "LEAVE_REQUESTED",
        label: "Leave Requests",
        description: "Notify when an employee requests leave.",
        icon: Calendar,
    },
    {
        type: "EMPLOYEE_JOINED",
        label: "New Team Members",
        description: "Notify when a new employee joins the business.",
        icon: UserPlus,
    },
    {
        type: "COMPLIANCE_SUBMITTED",
        label: "Compliance Logs",
        description: "Notify owners when a compliance log is submitted, and flag out-of-range readings.",
        icon: ClipboardCheck,
    },
    {
        type: "SALES_SUBMITTED",
        label: "Sales Submitted",
        description: "Notify owners each time a Sales Entry is submitted or edited.",
        icon: Receipt,
    },
    {
        type: "SALES_VARIANCE",
        label: "Sales Mismatch",
        description: "Notify owners when a Sales Entry's safe drop is off cash sales by the mismatch limit or more (set under Sales Entry).",
        icon: Receipt,
    },
    {
        type: "FORGOT_CLOCK_OUT",
        label: "Forgot to Clock Out",
        description: "Notify owners when someone did not clock out of a shift, and say if its sales were not submitted.",
        icon: Receipt,
    },
    {
        type: "SALES_REJECTED",
        label: "Sales Rejected",
        description: "Notify staff when the owner rejects their Sales Entry, with the reason, so they can fix it.",
        icon: Receipt,
    },
    {
        type: "SALES_APPROVED",
        label: "Sales Approved",
        description: "Notify staff when the owner approves their Sales Entry.",
        icon: Receipt,
    },
    {
        type: "TRAINING_ASSIGNED",
        label: "New Training",
        description: "Notify staff when training is assigned to them.",
        icon: GraduationCap,
    },
    {
        type: "TRAINING_DUE",
        label: "Training Due",
        description: "Remind staff when their training is overdue or a refresher is due.",
        icon: GraduationCap,
    },
    {
        type: "TRAINING_OVERDUE_SUMMARY",
        label: "Overdue Training (team)",
        description: "Tell owners and managers when staff training becomes overdue.",
        icon: GraduationCap,
    },
    {
        type: "AVAILABILITY_UNAVAILABLE",
        label: "Unavailability",
        description: "Notify when a team member marks a day as unavailable.",
        icon: CalendarOff,
    },
];

export function NotificationSettings() {
    const queryClient = useQueryClient();
    const [expanded, setExpanded] = React.useState(false);

    const { data: preferences = [], isLoading } = useQuery({
        queryKey: ["notification-preferences"],
        queryFn: async () => {
            const res: any = await apiGet("/notifications/preferences");
            return res.data || res || [];
        },
    });

    const mutation = useMutation({
        mutationFn: ({ type, is_enabled }: { type: string; is_enabled: boolean }) =>
            apiPatch("/notifications/preferences", { type, is_enabled }),
        onSuccess: (data, variables) => {
            toast.success("Notification preferences updated");
            
            // Synchronously update React Query cache to keep UI switches in sync instantly
            queryClient.setQueryData(["notification-preferences"], (old: any = []) => {
                const index = old.findIndex((p: any) => p.type === variables.type);
                if (index > -1) {
                    const updated = [...old];
                    updated[index] = { ...updated[index], is_enabled: variables.is_enabled };
                    return updated;
                } else {
                    return [...old, { type: variables.type, is_enabled: variables.is_enabled }];
                }
            });
            
            queryClient.invalidateQueries({ queryKey: ["notification-preferences"] });
        },
        onError: (err: any) => {
            toast.error(err.message || "Failed to update preference");
        },
    });

    const isEnabled = (type: string) => {
        const pref = preferences.find((p: any) => p.type === type);
        return pref ? pref.is_enabled : true; // Default to true
    };

    const handleToggle = (type: string, currentStatus: boolean) => {
        mutation.mutate({ type, is_enabled: !currentStatus });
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
                        <Bell size={20} /> Notification Preferences
                    </CardTitle>
                    <CardDescription>
                        Control which actions trigger notifications for your account.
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
                            {NOTIFICATION_CONFIG.map((config, idx) => {
                                const Icon = config.icon;
                                const active = isEnabled(config.type);
                                return (
                                    <div key={config.type} className={cn("flex items-center justify-between py-4", idx === 0 && "pt-0", idx === NOTIFICATION_CONFIG.length - 1 && "pb-0")}>
                                        <div className="flex items-start gap-3">
                                            <div className={`mt-1 p-2 rounded-lg ${active ? 'bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))]' : 'bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))]'}`}>
                                                <Icon size={18} />
                                            </div>
                                            <div className="space-y-0.5">
                                                <Label htmlFor={config.type} className="text-sm font-semibold cursor-pointer">
                                                    {config.label}
                                                </Label>
                                                <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                                    {config.description}
                                                </p>
                                            </div>
                                        </div>
                                        <Switch
                                            id={config.type}
                                            checked={active}
                                            onCheckedChange={() => handleToggle(config.type, active)}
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
