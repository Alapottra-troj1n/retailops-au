"use client";

import React from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { DashboardLayout } from "@/components/layout";
import { MetricCard } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { apiGet, apiPut } from "@/lib/api-client";
import { useBusinessTimezone } from "@/lib/timezone-context";
import { useClientNow } from "@/hooks/use-client-now";
import { businessNow, hasShiftStarted } from "@/lib/business-time";
import { formatShiftDate, shiftClock } from "@/lib/shift-utils";
import { toast } from "sonner";
import Link from "next/link";
import { useAuth } from "@/hooks/use-auth";
import {
    CalendarDays, FileText, DollarSign, AlertTriangle,
    ArrowLeftRight, CheckCircle, XCircle, ShieldCheck, TrendingUp,
    Clock, ClipboardList, ArrowRight
} from "lucide-react";
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip } from 'recharts';

export default function OwnerDashboardPage() {
    const { user: authUser } = useAuth();
    const queryClient = useQueryClient();
    // Business clock, so "has this swap's shift started" is the business's answer.
    const { businessTimezone } = useBusinessTimezone();
    const clientNow = useClientNow(60_000);
    const nowLocal = clientNow ? businessNow(businessTimezone, clientNow) : "";
    const swapExpired = (swap: { Shift?: { start_time?: string | null } | null }) => !!swap?.Shift?.start_time && !!nowLocal && hasShiftStarted(swap.Shift, nowLocal);
    const [xeroStatusParam, setXeroStatusParam] = React.useState<string | null>(null);
    const [xeroErrorMsg, setXeroErrorMsg] = React.useState<string | null>(null);

    React.useEffect(() => {
        const searchParams = new URLSearchParams(window.location.search);
        setXeroStatusParam(searchParams.get('xero'));
        setXeroErrorMsg(searchParams.get('msg'));
    }, []);

    // Single aggregated request — replaces 4-5 separate API calls
    const { data: dashboard, isLoading } = useQuery({
        queryKey: ["owner-dashboard-summary"],
        queryFn: () => apiGet<any>("/dashboard/summary?role=owner"),
        staleTime: 2 * 60 * 1000,
    });

    const summary = dashboard?.summary;
    const labourData = dashboard?.labour_analytics;
    const compliance = dashboard?.compliance;
    const dailyOrders: any[] = dashboard?.daily_orders ?? [];
    const shiftSwaps: any[] = dashboard?.pending_swaps ?? [];

    const totalItems = dailyOrders.length;
    const completedItems = dailyOrders.filter(
        (t: any) => t.order_status !== "pending" && (t.order_status !== "issue" || t.comment_reason)
    ).length;
    const completionPercent = totalItems > 0 ? Math.round((completedItems / totalItems) * 100) : 0;

    // Owner sees only manager swap requests
    const pendingManagerSwaps = shiftSwaps.filter((swap: any) => {
        const reqRole = swap.Requester?.User?.[0]?.role || 'employee';
        return reqRole === 'manager';
    });

    const swapMutation = useMutation({
        mutationFn: ({ id, action }: { id: string; action: "approve" | "reject" }) =>
            apiPut(`/shifts/swaps/${id}`, { action }),
        onSuccess: () => {
            toast.success("Manager shift swap updated");
            queryClient.invalidateQueries({ queryKey: ["owner-dashboard-summary"] });
        },
        onError: (err: Error) => {
            // e.g. "the shift has started, the request has expired": show it and refresh the list.
            toast.error(err.message);
            queryClient.invalidateQueries({ queryKey: ["owner-dashboard-summary"] });
        },
    });

    const isComplianceLoading = isLoading;

    return (
        <DashboardLayout
            role="owner"
            pageTitle="Dashboard"
            pageDescription="Your business at a glance"
        >
            {/* Xero Connection Banner */}
            {xeroStatusParam === 'connected' && (
                <div className="mb-6 flex items-center gap-3 rounded-xl border border-[hsl(var(--success))]/20 bg-[hsl(var(--success-light))] p-4">
                    <CheckCircle size={20} className="text-[hsl(var(--success))] shrink-0" />
                    <div>
                        <p className="text-sm font-medium text-[hsl(var(--success))]">Xero Connected</p>
                        <p className="text-sm text-[hsl(var(--success))]/80">Your business accounts are successfully connected to Xero.</p>
                    </div>
                </div>
            )}

            {xeroStatusParam === 'error' && (
                <div className="mb-6 flex items-center gap-3 rounded-xl border border-[hsl(var(--danger))]/20 bg-[hsl(var(--danger-light))] p-4">
                    <AlertTriangle size={20} className="text-[hsl(var(--danger))] shrink-0" />
                    <div>
                        <p className="text-sm font-medium text-[hsl(var(--danger))]">Xero Connection Failed</p>
                        <p className="text-sm text-[hsl(var(--danger))]/80">{xeroErrorMsg || "Something went wrong. Please try again."}</p>
                    </div>
                </div>
            )}

            {/* Labour Alert Banner */}
            {labourData?.labour_percentage > labourData?.threshold_max && (
                <div className="mb-6 flex items-center gap-3 rounded-xl border border-[hsl(var(--danger))]/20 bg-[hsl(var(--danger-light))] p-4">
                    <AlertTriangle size={20} className="text-[hsl(var(--danger))] shrink-0" />
                    <div>
                        <p className="text-sm font-medium text-[hsl(var(--danger))]">Labour Cost Alert</p>
                        <p className="text-sm text-[hsl(var(--danger))]/80">
                            Labour is at <strong>{labourData?.labour_percentage?.toFixed(1)}%</strong> of revenue — above your {labourData?.threshold_max}% threshold.
                        </p>
                    </div>
                </div>
            )}

            {/* Metric Cards — Row 1: Core stats */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4 mb-3 sm:mb-4">
                <Link href="/owner/roster" className="block rounded-xl transition-shadow hover:shadow-md">
                    <MetricCard
                        compact
                        title="Roster"
                        value={isLoading ? "—" : summary?.shifts_today ?? 0}
                        description="Shifts today"
                        icon={<CalendarDays size={24} />}
                        className="h-full"
                    />
                </Link>
                <Link href="/owner/attendance" className="block rounded-xl transition-shadow hover:shadow-md">
                    <MetricCard
                        compact
                        title="Attendance"
                        value={isLoading ? "—" : summary?.clocked_in_today ?? 0}
                        description="Clocked in today"
                        icon={<Clock size={24} />}
                        className="h-full"
                    />
                </Link>
                <Link href="/owner/checklists" className="block rounded-xl transition-shadow hover:shadow-md">
                    <MetricCard
                        compact
                        title="Task Management"
                        value={isLoading ? "—" : `${summary?.tasks_done_today ?? 0}/${summary?.tasks_today ?? 0}`}
                        description="Tasks done today"
                        icon={<ClipboardList size={24} />}
                        className="h-full"
                    />
                </Link>
                <MetricCard
                    compact
                    title="Pending Timesheets"
                    value={isLoading ? "—" : summary?.pending_timesheets ?? 0}
                    icon={<FileText size={24} />}
                />
            </div>

            {/* Metric Cards — Row 2: Financial + Swaps */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 sm:gap-4 mb-6 sm:mb-8">
                <MetricCard
                    compact
                    title="Est. Labour Cost Today"
                    value={isLoading ? "—" : `$${(summary?.estimated_labour_cost_today ?? 0).toLocaleString()}`}
                    icon={<DollarSign size={24} />}
                />
                <MetricCard
                    compact
                    title="Labour %"
                    value={labourData ? `${labourData?.labour_percentage?.toFixed(1) ?? "—"}%` : (isLoading ? "—" : "N/A")}
                    description={labourData ? `Target: ${labourData?.threshold_min ?? 25}% – ${labourData?.threshold_max ?? 35}%` : undefined}
                    icon={<TrendingUp size={24} />}
                />
                <MetricCard
                    compact
                    title="Pending Swaps"
                    value={isLoading ? "—" : shiftSwaps.length ?? 0}
                    icon={<ArrowLeftRight size={24} />}
                />
            </div>

            {/* Analytics Section */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 mb-8">
                {/* Labour vs Revenue Chart */}
                <div className="lg:col-span-2 rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-6 shadow-sm">
                    <div className="flex items-center justify-between mb-6">
                        <div>
                            <h3 className="text-lg font-bold">Labour vs Revenue</h3>
                            <p className="text-sm text-[hsl(var(--muted-foreground))]">Weekly efficiency tracking</p>
                        </div>
                        <div className="flex items-center gap-2 text-[hsl(var(--success))] bg-[hsl(var(--success-light))] px-3 py-1 rounded-full text-xs font-bold">
                            <TrendingUp size={14} /> +12.5%
                        </div>
                    </div>

                    <div className="h-75 w-full">
                        <ResponsiveContainer width="100%" height="100%">
                            <BarChart
                                data={labourData?.chart_data?.length > 0 ? labourData.chart_data : [
                                    { date: 'Mon', revenue: 0, labour: 0 },
                                    { date: 'Tue', revenue: 0, labour: 0 },
                                    { date: 'Wed', revenue: 0, labour: 0 },
                                    { date: 'Thu', revenue: 0, labour: 0 },
                                    { date: 'Fri', revenue: 0, labour: 0 },
                                    { date: 'Sat', revenue: 0, labour: 0 },
                                    { date: 'Sun', revenue: 0, labour: 0 },
                                ]}
                                margin={{ top: 10, right: 10, left: -20, bottom: 0 }}
                            >
                                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                                <XAxis
                                    dataKey="date"
                                    axisLine={false}
                                    tickLine={false}
                                    tick={{ fill: 'hsl(var(--muted-foreground))', fontSize: 12 }}
                                />
                                <YAxis
                                    axisLine={false}
                                    tickLine={false}
                                    tick={{ fill: 'hsl(var(--muted-foreground))', fontSize: 12 }}
                                />
                                <Tooltip
                                    cursor={{ fill: 'hsl(var(--muted))', opacity: 0.4 }}
                                    contentStyle={{
                                        borderRadius: '12px',
                                        border: '1px solid hsl(var(--border))',
                                        boxShadow: '0 4px 12px rgba(0,0,0,0.05)'
                                    }}
                                />
                                <Bar dataKey="revenue" fill="hsl(var(--brand))" radius={[4, 4, 0, 0]} name="Revenue" />
                                <Bar dataKey="labour" fill="hsl(var(--danger))" opacity={0.6} radius={[4, 4, 0, 0]} name="Labour Cost" />
                            </BarChart>
                        </ResponsiveContainer>
                    </div>
                </div>

                <div className="flex flex-col gap-6 lg:col-span-1">
                    {/* Compliance Card */}
                    <div className={cn(
                        "rounded-2xl border p-6 flex flex-col transition-all duration-300 shadow-sm flex-1",
                        compliance?.score === 100
                            ? "border-[hsl(var(--success))]/20 bg-[hsl(var(--success-light))]/30 shadow-[0_0_20px_-12px_hsl(var(--success))]"
                            : "border-[hsl(var(--border))] bg-[hsl(var(--card))]"
                    )}>
                        {compliance?.score === 100 ? (
                            <div className="flex flex-col items-center text-center justify-center h-full space-y-4 py-4">
                                <div className="relative">
                                    <div className="h-16 w-16 rounded-full bg-[hsl(var(--success))] text-white flex items-center justify-center shadow-lg shadow-[hsl(var(--success))]/20 animate-in zoom-in-50 duration-500">
                                        <ShieldCheck size={32} />
                                    </div>
                                    <div className="absolute -right-1 -bottom-1 h-6 w-6 rounded-full bg-white border-2 border-[hsl(var(--success))] text-[hsl(var(--success))] flex items-center justify-center">
                                        <CheckCircle size={14} />
                                    </div>
                                </div>
                                <div>
                                    <h3 className="text-xl font-bold text-[hsl(var(--success))]">Fully Compliant</h3>
                                    <p className="text-sm text-[hsl(var(--success))]/70 font-medium max-w-50 mt-1 leading-relaxed">
                                        Your business is 100% ready for Australian payroll.
                                    </p>
                                </div>
                                <div className="w-full h-1.5 bg-[hsl(var(--success))]/10 rounded-full overflow-hidden mt-2">
                                    <div className="h-full bg-[hsl(var(--success))] w-full rounded-full" />
                                </div>
                            </div>
                        ) : (
                            <>
                                <div className="flex items-center gap-4 mb-4">
                                    <div className="flex h-12 w-12 items-center justify-center rounded-full shrink-0 bg-[hsl(var(--muted))]/20 text-[hsl(var(--muted-foreground))]">
                                        <ShieldCheck size={28} />
                                    </div>
                                    <div>
                                        <h3 className="text-lg font-bold">Setup Checklist</h3>
                                        <p className="text-sm font-medium text-[hsl(var(--muted-foreground))]">
                                            {isComplianceLoading ? "Checking status..." : `${compliance?.score ?? 0}% Complete`}
                                        </p>
                                    </div>
                                </div>

                                <div className="flex-1 max-h-30 overflow-y-auto pr-2 custom-scrollbar">
                                    {compliance?.alerts?.length > 0 ? (
                                        <ul className="space-y-3">
                                            {compliance.alerts.map((alert: string, idx: number) => (
                                                <li key={idx} className="flex items-start gap-3 p-2.5 rounded-lg bg-[hsl(var(--muted))]/10 border border-[hsl(var(--border))]/30">
                                                    <div className="h-1.5 w-1.5 rounded-full bg-[hsl(var(--muted-foreground))]/40 mt-1.5 shrink-0" />
                                                    <span className="text-xs text-[hsl(var(--muted-foreground))] font-medium leading-tight">{alert}</span>
                                                </li>
                                            ))}
                                        </ul>
                                    ) : (
                                        <p className="text-sm text-[hsl(var(--muted-foreground))]">Settings audit required.</p>
                                    )}
                                </div>
                            </>
                        )}
                    </div>

                    {/* Ordering Status Card */}
                    <div className="rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-6 flex flex-col justify-between shadow-sm flex-1">
                        <div>
                            <div className="flex items-center gap-4 mb-4">
                                <div className="flex h-12 w-12 items-center justify-center rounded-full shrink-0 bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))]">
                                    <Clock size={28} />
                                </div>
                                <div>
                                    <h3 className="text-lg font-bold">Ordering Status</h3>
                                    <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                        {isLoading ? "Loading tasks..." : `${completionPercent}% Complete`}
                                    </p>
                                </div>
                            </div>

                            {totalItems === 0 ? (
                                <div className="flex flex-col items-center justify-center py-6 text-center space-y-2">
                                    <ClipboardList className="h-8 w-8 text-muted-foreground animate-pulse" />
                                    <p className="text-xs text-muted-foreground font-semibold">No active ordering tasks for today</p>
                                </div>
                            ) : (
                                <div className="space-y-4">
                                    <div className="space-y-1.5">
                                        <div className="flex justify-between items-center text-xs font-semibold">
                                            <span className="text-muted-foreground">Checklist Progress</span>
                                            <span className="text-foreground">{completedItems} / {totalItems} items</span>
                                        </div>
                                        <div className="w-full h-2 bg-muted rounded-full overflow-hidden">
                                            <div
                                                className="h-full bg-brand rounded-full transition-all duration-300"
                                                style={{ width: `${completionPercent}%` }}
                                            />
                                        </div>
                                    </div>
                                </div>
                            )}
                        </div>

                        <Button asChild size="sm" variant="ghost" className="text-brand hover:text-brand-hover hover:bg-brand/5 text-xs font-bold w-full mt-4 justify-between border border-dashed border-brand/20 rounded-xl py-5">
                            <Link href={authUser?.role === "owner" ? "/owner/orders" : "/manager/orders"} className="flex items-center justify-between w-full">
                                <span>Open Checklist</span>
                                <ArrowRight size={16} />
                            </Link>
                        </Button>
                    </div>
                </div>
            </div>

            {/* Swap Approvals (owner sees manager swaps) */}
            {pendingManagerSwaps.length > 0 && (
                <div className="rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-6 shadow-sm mb-8">
                    <div className="flex items-center gap-3 mb-4">
                        <ArrowLeftRight size={20} className="text-[hsl(var(--brand))]" />
                        <h3 className="font-bold text-base">Pending Manager Swap Approvals</h3>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                        {pendingManagerSwaps.map((swap: any) => (
                            <div key={swap.request_id} className="p-4 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--muted))]/5 space-y-3">
                                <div className="flex items-center gap-3">
                                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))] text-[10px] font-bold">
                                        {swap.Requester?.first_name?.[0]}{swap.Requester?.last_name?.[0]}
                                    </div>
                                    <div className="min-w-0">
                                        <p className="text-sm font-bold truncate">{swap.Requester?.first_name} {swap.Requester?.last_name}</p>
                                        <p className="text-[10px] text-[hsl(var(--muted-foreground))] truncate">
                                            {swap.Shift?.start_time ? `${formatShiftDate(swap.Shift.start_time)} · ${shiftClock(swap.Shift.start_time)}–${shiftClock(swap.Shift.end_time)}` : "—"}
                                            {swapExpired(swap) && <span className="ml-1 font-bold text-[hsl(var(--danger-fg))]">· Expired — shift has started</span>}
                                        </p>
                                    </div>
                                </div>
                                <div className="flex gap-2">
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        className="flex-1 h-8 text-[10px] font-bold"
                                        onClick={() => swapMutation.mutate({ id: swap.request_id, action: "reject" })}
                                    >
                                        <XCircle size={12} className="mr-1" /> Deny
                                    </Button>
                                    <Button
                                        variant="success"
                                        size="sm"
                                        className="flex-1 h-8 text-[10px] font-bold"
                                        onClick={() => swapMutation.mutate({ id: swap.request_id, action: "approve" })}
                                                disabled={swapExpired(swap)}
                                                title={swapExpired(swap) ? "The shift has already started, so this request can no longer be approved." : undefined}
                                    >
                                        <CheckCircle size={12} className="mr-1" /> Approve
                                    </Button>
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            )}

        </DashboardLayout>
    );
}
