"use client";

import React from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { apiGet, apiPatch } from "@/lib/api-client";
import { toast } from "sonner";
import { Users } from "lucide-react";

export function ManagerAttendanceSetting() {
    const queryClient = useQueryClient();

    const { data: settings, isLoading } = useQuery({
        queryKey: ["business-settings"],
        queryFn: async () => {
            const res: any = await apiGet("/business/settings");
            return res.data || res || {};
        },
    });

    const mutation = useMutation({
        mutationFn: (notify_managers_attendance: boolean) =>
            apiPatch("/business/settings", { notify_managers_attendance }),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["business-settings"] });
            toast.success("Settings updated successfully");
        },
        onError: (err: any) => {
            toast.error(err.message || "Failed to update setting");
        },
    });

    const isEnabled = settings?.notify_managers_attendance ?? false;

    const handleToggle = () => {
        mutation.mutate(!isEnabled);
    };

    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2">
                    <Users size={20} /> Manager Notifications
                </CardTitle>
                <CardDescription>
                    Control whether managers and supervisors receive notifications when employees clock in or out.
                </CardDescription>
            </CardHeader>
            <CardContent>
                {isLoading ? (
                    <div className="h-12 w-full animate-pulse bg-[hsl(var(--muted))] rounded-lg" />
                ) : (
                    <div className="flex items-center justify-between py-2">
                        <div className="space-y-0.5">
                            <Label htmlFor="manager-attendance-toggle" className="text-sm font-semibold cursor-pointer">
                                Notify Managers on Attendance
                            </Label>
                            <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                If enabled, managers will get alerts for employee clock-ins and clock-outs.
                            </p>
                        </div>
                        <Switch
                            id="manager-attendance-toggle"
                            checked={isEnabled}
                            onCheckedChange={handleToggle}
                            disabled={mutation.isPending}
                        />
                    </div>
                )}
            </CardContent>
        </Card>
    );
}
