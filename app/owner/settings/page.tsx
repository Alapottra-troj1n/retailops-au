"use client";

import React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { DashboardLayout } from "@/components/layout";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { apiGet, apiPost } from "@/lib/api-client";
import { toast } from "sonner";
import { Link2, CheckCircle, XCircle, MonitorSmartphone, Calendar, Bell, CreditCard, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useConfirm } from "@/components/ui/use-confirm";
import { NotificationSettings } from "@/components/settings/notification-settings";
import { PushPermissionCard } from "@/components/settings/push-permission-card";
import { ManagerAttendanceSetting } from "@/components/settings/manager-attendance-setting";
import { TimesheetSettingsCard } from "@/components/settings/timesheet-settings-card";
import { TaskReminderSettingsCard } from "@/components/settings/task-reminder-settings-card";
import { SalesEntrySettingsCard } from "@/components/settings/sales-entry-settings-card";
import { WhatsAppAssistantSettingsCard } from "@/components/settings/whatsapp-assistant-settings-card";
import { ChatGPTConnectorSettingsCard } from "@/components/settings/chatgpt-connector-settings-card";

export default function OwnerSettingsPage() {
    const queryClient = useQueryClient();
    const [confirm, confirmDialog] = useConfirm();

    const { data: xeroStatus, isLoading: xeroLoading } = useQuery({
        queryKey: ["xero-status"],
        queryFn: () => apiGet<any>("/xero/status"),
    });

    // Listen for messages from the Xero popup
    React.useEffect(() => {
        const handleMessage = (event: MessageEvent) => {
            if (event.origin !== window.location.origin) return;

            if (event.data?.type === 'xero-connected') {
                toast.success("Xero connected successfully!");
                queryClient.invalidateQueries({ queryKey: ["xero-status"] });
            } else if (event.data?.type === 'xero-error') {
                toast.error(event.data.msg || "Xero connection failed");
            }
        };

        window.addEventListener('message', handleMessage);
        return () => window.removeEventListener('message', handleMessage);
    }, [queryClient]);

    const handleXeroConnect = () => {
        const width = 600;
        const height = 700;
        const left = window.screenX + (window.outerWidth - width) / 2;
        const top = window.screenY + (window.outerHeight - height) / 2;

        window.open(
            "/api/xero/auth",
            "XeroConnect",
            `width=${width},height=${height},left=${left},top=${top},status=no,menubar=no,toolbar=no`
        );
    };




    const handleXeroDisconnect = async () => {
        if (!(await confirm({
            title: "Disconnect Xero?",
            description: "Pay runs can no longer be synced to Xero until you connect it again.",
            confirmLabel: "Disconnect Xero",
            variant: "danger",
        }))) return;
        try {
            // ✅ Fix Bug 1 — correct endpoint is /xero/disconnect
            await apiPost("/xero/disconnect");
            toast.success("Xero disconnected");
            queryClient.invalidateQueries({ queryKey: ["xero-status"] });
        } catch (err: any) {
            toast.error(err.message);
        }
    };

    // ✅ Fix Bug 3 — safely unwrap in case apiGet wraps in { data: ... }
    const xeroConnected = xeroStatus?.data?.connected ?? xeroStatus?.connected ?? false;

    return (
        <DashboardLayout
            role="owner"
            pageTitle="Settings"
            pageDescription="Business settings and integrations"
        >
            {/* Xero Integration */}
            <Card className="mb-6">
                <CardHeader>
                    <CardTitle className="flex items-center gap-2">
                        <Link2 size={20} /> Xero Integration
                    </CardTitle>
                </CardHeader>
                <CardContent>
                    <div className="flex items-center justify-between">
                        <div className="flex items-center gap-3">
                            {xeroLoading ? (
                                <p className="text-sm text-[hsl(var(--muted-foreground))]">Checking status...</p>
                            ) : xeroConnected ? (
                                <>
                                    <CheckCircle size={20} className="text-[hsl(var(--success))]" />
                                    <div>
                                        <p className="font-medium text-[hsl(var(--success))]">Connected</p>
                                    </div>
                                </>
                            ) : (
                                <>
                                    <XCircle size={20} className="text-[hsl(var(--muted-foreground))]" />
                                    <p className="text-[hsl(var(--muted-foreground))]">Not connected</p>
                                </>
                            )}
                        </div>
                        {xeroConnected ? (
                            <Button variant="danger" size="sm" onClick={handleXeroDisconnect}>
                                Disconnect
                            </Button>
                        ) : (
                            // ✅ Fix Bug 2 — plain button with onClick, not <Link>
                            <Button onClick={handleXeroConnect} disabled={xeroLoading}>
                                <Link2 size={16} /> Connect Xero
                            </Button>
                        )}
                    </div>

                    {/* Only reachable once connected: the page reads the earnings
                        rates out of the Xero tenant. */}
                    {xeroConnected && (
                        <div className="mt-4 pt-4 border-t border-[hsl(var(--border))] flex items-center justify-between gap-4">
                            <div>
                                <p className="font-medium text-sm">Payroll earnings rates</p>
                                <p className="text-sm text-[hsl(var(--muted-foreground))]">
                                    Map weekday, weekend, public holiday and overtime hours to your
                                    Xero pay items. Required before a payroll can be sent.
                                </p>
                            </div>
                            <Button variant="outline" size="sm" asChild>
                                <Link href="/owner/settings/xero-payroll">Configure</Link>
                            </Button>
                        </div>
                    )}
                </CardContent>
            </Card>

            {/* Roles & Permissions */}
            <Card className="mb-6">
                <CardHeader>
                    <CardTitle className="flex items-center gap-2">
                        <ShieldCheck size={20} /> Roles & Permissions
                    </CardTitle>
                </CardHeader>
                <CardContent>
                    <div className="flex items-center justify-between">
                        <div className="flex items-center gap-3">
                            <div className="text-[hsl(var(--muted-foreground))]">
                                <p className="font-medium text-[hsl(var(--foreground))]">Custom Roles</p>
                                <p className="text-sm">
                                    Create your own roles — &quot;Head Chef&quot;, &quot;Shift Lead&quot; — and
                                    choose which modules each one can read or change.
                                </p>
                            </div>
                        </div>
                        <Link href="/owner/settings/roles">
                            <Button variant="outline">
                                <ShieldCheck size={16} /> Manage Roles
                            </Button>
                        </Link>
                    </div>
                </CardContent>
            </Card>

            {/* Billing & Subscription */}
            <Card className="mb-6">
                <CardHeader>
                    <CardTitle className="flex items-center gap-2">
                        <CreditCard size={20} className="text-indigo-600" /> Billing & Subscription
                    </CardTitle>
                </CardHeader>
                <CardContent>
                    <div className="flex items-center justify-between">
                        <div className="flex items-center gap-3">
                            <div className="text-[hsl(var(--muted-foreground))]">
                                <p className="font-medium text-[hsl(var(--foreground))]">Plan & Payments</p>
                                <p className="text-sm">Manage your subscription plan, view invoices, and update payment methods.</p>
                            </div>
                        </div>
                        <Link href="/owner/settings/billing">
                            <Button variant="outline">
                                <CreditCard size={16} /> Manage Billing
                            </Button>
                        </Link>
                    </div>
                </CardContent>
            </Card>

            {/* Device Push Notifications */}
            <div className="mb-6">
                <PushPermissionCard />
            </div>

            {/* Notification Preferences */}
            <div className="mb-6 space-y-6">
                <NotificationSettings />
                <ManagerAttendanceSetting />
            </div>

            {/* Repeat reminders for unfinished shift tasks (migration 049) and the
                Sales Entry mismatch limit (migration 051) */}
            <div className="mb-6 space-y-6">
                <TaskReminderSettingsCard />
                <SalesEntrySettingsCard />
            </div>

            {/* WhatsApp assistant: who may use it (migration 053) */}
            <div className="mb-6">
                <WhatsAppAssistantSettingsCard />
            </div>

            {/* ChatGPT connector: MCP + OAuth, shares the AI access levels (migration 063) */}
            <div className="mb-6">
                <ChatGPTConnectorSettingsCard />
            </div>

            {/* Timesheet rules: grace, rounding, auto-approve, pay week, super */}
            <div className="mb-6">
                <TimesheetSettingsCard />
            </div>

            {/* Public Holidays */}
            <Card className="mt-6">
                <CardHeader>
                    <CardTitle className="flex items-center gap-2">
                        <Calendar size={20} /> Public Holidays
                    </CardTitle>
                </CardHeader>
                <CardContent>
                    <div className="flex items-center justify-between">
                        <div className="flex items-center gap-3">
                            <div className="text-[hsl(var(--muted-foreground))]">
                                <p className="font-medium text-[hsl(var(--foreground))]">Holiday Calendar</p>
                                <p className="text-sm">Manage National, State, and local regional public holidays.</p>
                            </div>
                        </div>
                        <Link href="/owner/settings/holidays">
                            <Button variant="outline">
                                <Calendar size={16} /> Manage Holidays
                            </Button>
                        </Link>
                    </div>
                </CardContent>
            </Card>

            {/* Kiosk Mode Setup */}
            <Card className="mt-6">
                <CardHeader>
                    <CardTitle className="flex items-center gap-2">
                        <MonitorSmartphone size={20} /> Kiosk Mode
                    </CardTitle>
                </CardHeader>
                <CardContent>
                    <div className="flex items-center justify-between">
                        <div className="flex items-center gap-3">
                            <div className="text-[hsl(var(--muted-foreground))]">
                                <p className="font-medium text-[hsl(var(--foreground))]">Setup Kiosk Device</p>
                                <p className="text-sm">Authorize an iPad or Tablet to securely run Kiosk Mode.</p>
                            </div>
                        </div>
                        <Button onClick={() => window.open("/kiosk/setup", "_blank")}>
                            <MonitorSmartphone size={16} /> Launch Kiosk
                        </Button>
                    </div>
                </CardContent>
            </Card>
            {confirmDialog}
        </DashboardLayout>
    );
}