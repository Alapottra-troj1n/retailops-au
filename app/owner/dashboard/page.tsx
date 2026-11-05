"use client";

import React, { useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { DashboardLayout } from "@/components/layout";
import { MetricCard } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { apiGet } from "@/lib/api-client";
import { toast } from "sonner";
import Link from "next/link";
import { useAuth } from "@/hooks/use-auth";
import {
    DollarSign, AlertTriangle, TrendingUp,
    Clock, ClipboardList, ArrowRight, CheckCircle2,
    Users, User, Filter, BarChart3, Calendar,
    Search, Check, X, ChevronDown, CreditCard, Banknote
} from "lucide-react";
import {
    ResponsiveContainer, BarChart, Bar, AreaChart, Area,
    XAxis, YAxis, CartesianGrid, Tooltip, ReferenceLine
} from "recharts";

type PeriodOption = "daily" | "weekly" | "fortnightly" | "monthly";
type LabourCostPeriod = "daily" | "weekly" | "fortnightly" | "monthly";

export default function OwnerDashboardPage() {
    const { user: authUser } = useAuth();

    // Query parameters for Xero connection notification
    const [xeroStatusParam, setXeroStatusParam] = useState<string | null>(null);
    const [xeroErrorMsg, setXeroErrorMsg] = useState<string | null>(null);

    React.useEffect(() => {
        const searchParams = new URLSearchParams(window.location.search);
        setXeroStatusParam(searchParams.get("xero"));
        setXeroErrorMsg(searchParams.get("msg"));
    }, []);

    // Filters state
    const [labourCostFilter, setLabourCostFilter] = useState<LabourCostPeriod>("daily");
    const [labourVsRevenuePeriod, setLabourVsRevenuePeriod] = useState<PeriodOption>("weekly");
    const [salesReportPeriod, setSalesReportPeriod] = useState<PeriodOption>("weekly");
    const [trendPeriod, setTrendPeriod] = useState<PeriodOption>("weekly");
    const [trendEmployeeId, setTrendEmployeeId] = useState<string>("all");
    const [employeeSearch, setEmployeeSearch] = useState<string>("");
    const [isEmployeePopoverOpen, setIsEmployeePopoverOpen] = useState<boolean>(false);

    // 1. Fetch dashboard overview summary (tasks, daily orders)
    const { data: dashboard, isLoading: isSummaryLoading } = useQuery({
        queryKey: ["owner-dashboard-summary"],
        queryFn: () => apiGet<any>("/dashboard/summary?role=owner"),
        staleTime: 2 * 60 * 1000,
    });

    // 2. Fetch Labour vs Revenue analytics with period filter
    const {
        data: labourAnalytics,
        isLoading: isLabourLoading,
        isFetching: isLabourFetching,
    } = useQuery({
        queryKey: ["owner-labour-vs-revenue", labourVsRevenuePeriod],
        queryFn: () => apiGet<any>(`/analytics/labour-vs-revenue?period=${labourVsRevenuePeriod}`),
        staleTime: 60 * 1000,
    });

    // 3. Fetch Sales Report analytics with period filter
    const {
        data: salesReport,
        isLoading: isSalesLoading,
        isFetching: isSalesFetching,
    } = useQuery({
        queryKey: ["owner-sales-report", salesReportPeriod],
        queryFn: () => apiGet<any>(`/analytics/sales-report?period=${salesReportPeriod}`),
        staleTime: 60 * 1000,
    });

    // 4. Fetch Average Labour Time Trend Report with period and employee filter
    const {
        data: trendReport,
        isLoading: isTrendLoading,
        isFetching: isTrendFetching,
    } = useQuery({
        queryKey: ["owner-labour-time-trend", trendPeriod, trendEmployeeId],
        queryFn: () =>
            apiGet<any>(
                `/analytics/labour-time-trend?period=${trendPeriod}&employee_id=${trendEmployeeId}`
            ),
        staleTime: 60 * 1000,
    });

    // 5. Fetch Employees list for the employee filter dropdown
    const { data: employeesResponse } = useQuery({
        queryKey: ["employees-list-dropdown"],
        queryFn: () => apiGet<any>("/employees?paginate=false"),
        staleTime: 5 * 60 * 1000,
    });

    const employees: any[] = Array.isArray(employeesResponse)
        ? employeesResponse
        : (employeesResponse?.employees ?? []);

    const sortedEmployees = [...employees].sort((a, b) => {
        const nameA = `${a.first_name || ""} ${a.last_name || ""}`.trim().toLowerCase();
        const nameB = `${b.first_name || ""} ${b.last_name || ""}`.trim().toLowerCase();
        return nameA.localeCompare(nameB);
    });

    const selectedEmployee = sortedEmployees.find((e) => e.employee_id === trendEmployeeId);

    const filteredEmployees = useMemo(() => {
        const q = employeeSearch.trim().toLowerCase();
        if (!q) return sortedEmployees;
        return sortedEmployees.filter((emp) => {
            const fullName = `${emp.first_name || ""} ${emp.last_name || ""}`.toLowerCase();
            const role = (emp.role_title || "").toLowerCase();
            return fullName.includes(q) || role.includes(q);
        });
    }, [sortedEmployees, employeeSearch]);

    // Derived summary data
    const summary = dashboard?.summary;
    const dailyOrders: any[] = dashboard?.daily_orders ?? [];
    const totalOrderItems = dailyOrders.length;
    const completedOrderItems = dailyOrders.filter(
        (t: any) => t.order_status !== "pending" && (t.order_status !== "issue" || t.comment_reason)
    ).length;
    const orderCompletionPercent = totalOrderItems > 0 ? Math.round((completedOrderItems / totalOrderItems) * 100) : 0;

    // Shift checklist tasks progress (fallback to daily orders if tasks_today is 0)
    const totalChecklistTasks = (summary?.tasks_today && summary.tasks_today > 0)
        ? summary.tasks_today
        : totalOrderItems;
    const completedChecklistTasks = (summary?.tasks_today && summary.tasks_today > 0)
        ? (summary?.tasks_done_today ?? 0)
        : completedOrderItems;
    const checklistCompletionPercent = totalChecklistTasks > 0
        ? Math.round((completedChecklistTasks / totalChecklistTasks) * 100)
        : 0;

    // Multi-period labour stats for the Estimated Labour Cost card
    const periodLabourMap = labourAnalytics?.labour_by_period;
    const activeLabourMetrics = periodLabourMap?.[labourCostFilter]
        ?? (labourCostFilter === "daily" ? (periodLabourMap?.["daily"] ?? periodLabourMap?.["today"]) : undefined)
        ?? {
            cost: summary?.estimated_labour_cost_today ?? 0,
            revenue: 0,
            hours: 0,
            labour_percentage: 0,
        };

    const labourCostPeriodLabels: Record<LabourCostPeriod, string> = {
        daily: "Today",
        weekly: "This Week (7d)",
        fortnightly: "Fortnight (14d)",
        monthly: "Month (30d)",
    };

    const periodPillLabels: Record<PeriodOption, string> = {
        daily: "Daily",
        weekly: "Weekly",
        fortnightly: "Fortnightly",
        monthly: "Monthly",
    };

    return (
        <DashboardLayout
            role="owner"
            pageTitle="Dashboard"
            pageDescription="Executive financial & labour efficiency tracking"
        >
            {/* Xero Connection Banner */}
            {xeroStatusParam === "connected" && (
                <div className="mb-6 flex items-center gap-3 rounded-xl border border-[hsl(var(--success))]/20 bg-[hsl(var(--success-light))] p-4 animate-in fade-in">
                    <CheckCircle2 size={20} className="text-[hsl(var(--success))] shrink-0" />
                    <div>
                        <p className="text-sm font-semibold text-[hsl(var(--success))]">Xero Connected</p>
                        <p className="text-sm text-[hsl(var(--success))]/80">Your business accounts are successfully synced with Xero.</p>
                    </div>
                </div>
            )}

            {xeroStatusParam === "error" && (
                <div className="mb-6 flex items-center gap-3 rounded-xl border border-[hsl(var(--danger))]/20 bg-[hsl(var(--danger-light))] p-4 animate-in fade-in">
                    <AlertTriangle size={20} className="text-[hsl(var(--danger))] shrink-0" />
                    <div>
                        <p className="text-sm font-semibold text-[hsl(var(--danger))]">Xero Connection Failed</p>
                        <p className="text-sm text-[hsl(var(--danger))]/80">{xeroErrorMsg || "Something went wrong. Please try reconnecting in Settings."}</p>
                    </div>
                </div>
            )}

            {/* Labour Cost Alert Banner */}
            {labourAnalytics?.alert_status === "critical_high" && (
                <div className="mb-6 flex items-center gap-3 rounded-xl border border-[hsl(var(--danger))]/20 bg-[hsl(var(--danger-light))] p-4 animate-in fade-in">
                    <AlertTriangle size={20} className="text-[hsl(var(--danger))] shrink-0" />
                    <div className="flex-1">
                        <p className="text-sm font-semibold text-[hsl(var(--danger))]">High Labour Cost Alert</p>
                        <p className="text-sm text-[hsl(var(--danger))]/80">
                            Labour is at <strong className="font-bold">{labourAnalytics?.labour_percentage?.toFixed(1)}%</strong> of revenue for this {labourVsRevenuePeriod} view, exceeding your target threshold of {labourAnalytics?.threshold_max}%.
                        </p>
                    </div>
                </div>
            )}

            {/* TOP METRIC CARDS ROW */}
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
                {/* 1. Estimated Labour Cost (with Period Filter) */}
                <div className="rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-5 shadow-sm flex flex-col justify-between">
                    <div>
                        <div className="flex items-center justify-between gap-2 mb-2">
                            <span className="text-xs font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                                Est. Labour Cost
                            </span>
                            <div className="h-8 w-8 rounded-lg bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))] flex items-center justify-center shrink-0">
                                <DollarSign size={18} />
                            </div>
                        </div>

                        {/* Cost Value */}
                        <div className="flex items-baseline gap-2 mt-1">
                            <span className="text-2xl sm:text-3xl font-extrabold tracking-tight tabular-nums text-[hsl(var(--foreground))]">
                                {isLabourLoading ? "—" : `$${(activeLabourMetrics.cost || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
                            </span>
                        </div>

                        <p className="text-xs text-[hsl(var(--muted-foreground))] mt-1 font-medium">
                            {activeLabourMetrics.hours > 0 ? (
                                <span className="inline-flex items-center gap-1">
                                    <Clock size={12} className="inline" />
                                    <strong className="font-semibold text-[hsl(var(--foreground))]">{activeLabourMetrics.hours} hrs</strong> logged · {labourCostPeriodLabels[labourCostFilter]}
                                </span>
                            ) : (
                                <span>{labourCostPeriodLabels[labourCostFilter]}</span>
                            )}
                        </p>
                    </div>

                    {/* Filter Segmented Pills */}
                    <div className="mt-4 pt-3 border-t border-[hsl(var(--border))]">
                        <div className="grid grid-cols-4 gap-1 p-0.5 rounded-lg bg-[hsl(var(--muted))]/40">
                            {(["daily", "weekly", "fortnightly", "monthly"] as LabourCostPeriod[]).map((period) => (
                                <button
                                    key={period}
                                    type="button"
                                    onClick={() => setLabourCostFilter(period)}
                                    className={cn(
                                        "py-1 text-xs font-bold rounded-md transition-all text-center capitalize",
                                        labourCostFilter === period
                                            ? "bg-[hsl(var(--card))] text-[hsl(var(--foreground))] shadow-xs"
                                            : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                                    )}
                                >
                                    {period === "fortnightly" ? "Fort." : period === "weekly" ? "Week" : period === "monthly" ? "Month" : "Daily"}
                                </button>
                            ))}
                        </div>
                    </div>
                </div>

                {/* 2. Labour % vs Revenue */}
                <div className="rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-5 shadow-sm flex flex-col justify-between">
                    <div>
                        <div className="flex items-center justify-between gap-2 mb-2">
                            <span className="text-xs font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                                Labour Cost %
                            </span>
                            <div className={cn(
                                "h-8 w-8 rounded-lg flex items-center justify-center shrink-0",
                                labourAnalytics?.labour_percentage > (labourAnalytics?.threshold_max ?? 35)
                                    ? "bg-[hsl(var(--danger-light))] text-[hsl(var(--danger))]"
                                    : "bg-[hsl(var(--success-light))] text-[hsl(var(--success))]"
                            )}>
                                <TrendingUp size={18} />
                            </div>
                        </div>

                        <div className="flex items-baseline gap-2 mt-1">
                            <span className="text-2xl sm:text-3xl font-extrabold tracking-tight tabular-nums text-[hsl(var(--foreground))]">
                                {isLabourLoading ? "—" : `${labourAnalytics?.labour_percentage?.toFixed(1) ?? "0.0"}%`}
                            </span>
                            <span className={cn(
                                "text-xs font-bold px-2 py-0.5 rounded-full",
                                (labourAnalytics?.labour_percentage ?? 0) > (labourAnalytics?.threshold_max ?? 35)
                                    ? "bg-[hsl(var(--danger-light))] text-[hsl(var(--danger))]"
                                    : "bg-[hsl(var(--success-light))] text-[hsl(var(--success))]"
                            )}>
                                {(labourAnalytics?.labour_percentage ?? 0) > (labourAnalytics?.threshold_max ?? 35)
                                    ? "Above Target"
                                    : "Healthy"}
                            </span>
                        </div>

                        <p className="text-xs text-[hsl(var(--muted-foreground))] mt-2 font-medium">
                            Target benchmark: <strong className="font-semibold text-[hsl(var(--foreground))]">{labourAnalytics?.threshold_min ?? 25}% – {labourAnalytics?.threshold_max ?? 35}%</strong>
                        </p>
                    </div>

                    <div className="mt-4 pt-3 border-t border-[hsl(var(--border))] flex items-center justify-between text-xs text-[hsl(var(--muted-foreground))]">
                        <span>Period:</span>
                        <span className="font-bold text-[hsl(var(--foreground))] capitalize">{labourVsRevenuePeriod}</span>
                    </div>
                </div>

                {/* 3. Total Period Revenue */}
                <div className="rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-5 shadow-sm flex flex-col justify-between">
                    <div>
                        <div className="flex items-center justify-between gap-2 mb-2">
                            <span className="text-xs font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                                Total Revenue
                            </span>
                            <div className="h-8 w-8 rounded-lg bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))] flex items-center justify-center shrink-0">
                                <DollarSign size={18} />
                            </div>
                        </div>

                        <div className="flex items-baseline gap-2 mt-1">
                            <span className="text-2xl sm:text-3xl font-extrabold tracking-tight tabular-nums text-[hsl(var(--foreground))]">
                                {isLabourLoading ? "—" : `$${(labourAnalytics?.total_revenue || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
                            </span>
                        </div>

                        <p className="text-xs text-[hsl(var(--muted-foreground))] mt-2 font-medium">
                            Sales recorded across {labourAnalytics?.chart_data?.length ?? 7} days
                        </p>
                    </div>

                    <div className="mt-4 pt-3 border-t border-[hsl(var(--border))] flex items-center justify-between text-xs text-[hsl(var(--muted-foreground))]">
                        <span>Net Takings Gap:</span>
                        <span className="font-bold text-[hsl(var(--foreground))]">
                            ${Math.max(0, (labourAnalytics?.total_revenue || 0) - (labourAnalytics?.total_labour || 0)).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </span>
                    </div>
                </div>

                {/* 4. Daily Checklists Status */}
                <div className="rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-5 shadow-sm flex flex-col justify-between">
                    <div>
                        <div className="flex items-center justify-between gap-2 mb-2">
                            <span className="text-xs font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                                Daily Checklists
                            </span>
                            <div className="h-8 w-8 rounded-lg bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))] flex items-center justify-center shrink-0">
                                <ClipboardList size={18} />
                            </div>
                        </div>

                        <div className="flex items-baseline gap-2 mt-1">
                            <span className="text-2xl sm:text-3xl font-extrabold tracking-tight tabular-nums text-[hsl(var(--foreground))]">
                                {isSummaryLoading ? "—" : `${checklistCompletionPercent}%`}
                            </span>
                            <span className="text-xs font-medium text-[hsl(var(--muted-foreground))]">
                                {completedChecklistTasks} of {totalChecklistTasks} tasks completed
                            </span>
                        </div>

                        {/* Progress Bar */}
                        <div className="w-full h-1.5 bg-[hsl(var(--muted))] rounded-full overflow-hidden mt-3">
                            <div
                                className="h-full bg-[hsl(var(--brand))] rounded-full transition-all duration-300"
                                style={{ width: `${checklistCompletionPercent}%` }}
                            />
                        </div>
                    </div>

                    <div className="mt-4 pt-3 border-t border-[hsl(var(--border))]">
                        <Link
                            href={authUser?.role === "owner" ? "/owner/checklists/audit" : "/manager/checklists/audit"}
                            className="inline-flex items-center justify-between w-full text-xs font-bold text-[hsl(var(--brand))] hover:text-[hsl(var(--brand-hover))] transition-colors"
                        >
                            <span>Open Checklist Audit</span>
                            <ArrowRight size={14} />
                        </Link>
                    </div>
                </div>
            </div>

            {/* CHARTS CONTAINER: FLEX / SIDE-BY-SIDE ON LARGE SCREENS */}
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 mb-8 items-stretch">
                {/* SECTION 1: LABOUR VS REVENUE CHART WITH PERIOD FILTER */}
                <div className="rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-5 sm:p-6 shadow-sm flex flex-col justify-between">
                    <div>
                        {/* Header with Title and Period Filter Pills */}
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-6">
                            <div>
                                <h3 className="text-lg font-bold tracking-tight text-[hsl(var(--foreground))]">
                                    Labour vs Revenue
                                </h3>
                                <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                    Staff expenditure vs venue sales ({labourVsRevenuePeriod})
                                </p>
                            </div>

                            {/* Filter Segmented Control: Daily | Weekly | Fortnightly | Monthly */}
                            <div className="flex items-center self-start sm:self-auto gap-1 p-1 rounded-xl bg-[hsl(var(--muted))]/40 border border-[hsl(var(--border))]/50">
                                {((["daily", "weekly", "fortnightly", "monthly"]) as PeriodOption[]).map((period) => (
                                    <button
                                        key={period}
                                        type="button"
                                        onClick={() => setLabourVsRevenuePeriod(period)}
                                        className={cn(
                                            "px-2.5 py-1 text-xs font-bold rounded-lg transition-all",
                                            labourVsRevenuePeriod === period
                                                ? "bg-[hsl(var(--card))] text-[hsl(var(--foreground))] shadow-xs"
                                                : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                                        )}
                                    >
                                        {periodPillLabels[period]}
                                    </button>
                                ))}
                            </div>
                        </div>

                        {/* Key Summary Chips */}
                        <div className="grid grid-cols-3 gap-2 mb-6 p-3 rounded-xl bg-[hsl(var(--muted))]/20 border border-[hsl(var(--border))]/40">
                            <div>
                                <span className="text-xs font-medium text-[hsl(var(--muted-foreground))] block">
                                    Period Revenue
                                </span>
                                <div className="flex items-center gap-1.5 mt-0.5">
                                    <span className="h-2 w-2 rounded-full bg-[hsl(var(--brand))]" />
                                    <span className="text-sm sm:text-base font-bold tabular-nums">
                                        ${(labourAnalytics?.total_revenue ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                    </span>
                                </div>
                            </div>

                            <div>
                                <span className="text-xs font-medium text-[hsl(var(--muted-foreground))] block">
                                    Period Labour
                                </span>
                                <div className="flex items-center gap-1.5 mt-0.5">
                                    <span className="h-2 w-2 rounded-full bg-[hsl(var(--danger))]" />
                                    <span className="text-sm sm:text-base font-bold tabular-nums">
                                        ${(labourAnalytics?.total_labour ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                    </span>
                                </div>
                            </div>

                            <div>
                                <span className="text-xs font-medium text-[hsl(var(--muted-foreground))] block">
                                    Labour Ratio
                                </span>
                                <div className="flex items-center gap-1.5 mt-0.5">
                                    <span className={cn(
                                        "text-sm sm:text-base font-bold tabular-nums",
                                        (labourAnalytics?.labour_percentage ?? 0) > (labourAnalytics?.threshold_max ?? 35)
                                            ? "text-[hsl(var(--danger))]"
                                            : "text-[hsl(var(--success))]"
                                    )}>
                                        {labourAnalytics?.labour_percentage?.toFixed(1) ?? "0.0"}%
                                    </span>
                                    <span className="text-xs text-[hsl(var(--muted-foreground))] hidden sm:inline">
                                        (Max {labourAnalytics?.threshold_max ?? 35}%)
                                    </span>
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* Chart Container */}
                    <div className="h-72 sm:h-80 w-full">
                        {isLabourLoading ? (
                            <div className="h-full flex items-center justify-center text-xs text-[hsl(var(--muted-foreground))] animate-pulse">
                                Loading labour vs revenue data...
                            </div>
                        ) : (
                            <ResponsiveContainer width="100%" height="100%">
                                <BarChart
                                    data={labourAnalytics?.chart_data || []}
                                    margin={{ top: 10, right: 10, left: -20, bottom: 0 }}
                                >
                                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                                    <XAxis
                                        dataKey="date"
                                        axisLine={false}
                                        tickLine={false}
                                        tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 11 }}
                                        interval={labourVsRevenuePeriod === "monthly" ? 2 : 0}
                                    />
                                    <YAxis
                                        axisLine={false}
                                        tickLine={false}
                                        tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 11 }}
                                        tickFormatter={(val) => `$${val >= 1000 ? `${(val / 1000).toFixed(0)}k` : val}`}
                                    />
                                    <Tooltip
                                        cursor={{ fill: "hsl(var(--muted))", opacity: 0.3 }}
                                        content={({ active, payload }) => {
                                            if (!active || !payload?.length) return null;
                                            const d = payload[0].payload;
                                            return (
                                                <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-3 shadow-lg min-w-44 text-xs">
                                                    <p className="font-bold text-[hsl(var(--foreground))] mb-1.5 border-b border-[hsl(var(--border))] pb-1">
                                                        {d.dayOfWeek ? `${d.dayOfWeek}, ` : ""}{d.fullDate || d.date}
                                                    </p>
                                                    <div className="space-y-1">
                                                        <div className="flex items-center justify-between">
                                                            <span className="text-[hsl(var(--muted-foreground))] flex items-center gap-1.5">
                                                                <span className="h-2 w-2 rounded-full bg-[hsl(var(--brand))]" />
                                                                Revenue:
                                                            </span>
                                                            <span className="font-bold tabular-nums">
                                                                ${Number(d.revenue || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                                            </span>
                                                        </div>
                                                        <div className="flex items-center justify-between">
                                                            <span className="text-[hsl(var(--muted-foreground))] flex items-center gap-1.5">
                                                                <span className="h-2 w-2 rounded-full bg-[hsl(var(--danger))]" />
                                                                Labour:
                                                            </span>
                                                            <span className="font-bold tabular-nums">
                                                                ${Number(d.labour || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                                            </span>
                                                        </div>
                                                        {d.hours !== undefined && (
                                                            <div className="flex items-center justify-between text-[11px] text-[hsl(var(--muted-foreground))]">
                                                                <span>Hours:</span>
                                                                <span className="font-semibold tabular-nums text-[hsl(var(--foreground))]">{d.hours} hrs</span>
                                                            </div>
                                                        )}
                                                        <div className="flex items-center justify-between pt-1 border-t border-[hsl(var(--border))]/50">
                                                            <span className="text-[hsl(var(--muted-foreground))]">Labour %:</span>
                                                            <span className={cn(
                                                                "font-bold tabular-nums",
                                                                d.labour_percentage > (labourAnalytics?.threshold_max ?? 35)
                                                                    ? "text-[hsl(var(--danger))]"
                                                                    : "text-[hsl(var(--success))]"
                                                            )}>
                                                                {Number(d.labour_percentage || 0).toFixed(1)}%
                                                            </span>
                                                        </div>
                                                    </div>
                                                </div>
                                            );
                                        }}
                                    />
                                    <Bar dataKey="revenue" fill="hsl(var(--brand))" radius={[4, 4, 0, 0]} maxBarSize={56} name="Revenue" />
                                    <Bar dataKey="labour" fill="hsl(var(--danger))" opacity={0.7} radius={[4, 4, 0, 0]} maxBarSize={56} name="Labour Cost" />
                                </BarChart>
                            </ResponsiveContainer>
                        )}
                    </div>

                    {/* Bottom Legend and Info Bar */}
                    <div className="mt-4 pt-3 border-t border-[hsl(var(--border))] flex items-center justify-between text-xs text-[hsl(var(--muted-foreground))]">
                        <div className="flex items-center gap-4">
                            <div className="flex items-center gap-1.5">
                                <span className="h-2.5 w-2.5 rounded-sm bg-[hsl(var(--brand))]" />
                                <span className="font-medium">Revenue</span>
                            </div>
                            <div className="flex items-center gap-1.5">
                                <span className="h-2.5 w-2.5 rounded-sm bg-[hsl(var(--danger))] opacity-70" />
                                <span className="font-medium">Labour Cost</span>
                            </div>
                        </div>
                        <span className="font-medium">
                            {labourAnalytics?.chart_data?.length ?? 0} trading days recorded
                        </span>
                    </div>
                </div>

                {/* SECTION 2: SALES REPORT GRAPH CHART WITH PERIOD FILTER */}
                <div className="rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-5 sm:p-6 shadow-sm flex flex-col justify-between">
                    <div>
                        {/* Header with Title and Period Filter Pills */}
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-6">
                            <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                    <h3 className="text-lg font-bold tracking-tight text-[hsl(var(--foreground))]">
                                        Sales Report
                                    </h3>
                                    {isSalesFetching && !isSalesLoading && (
                                        <span className="text-xs text-[hsl(var(--muted-foreground))] animate-pulse">
                                            Updating...
                                        </span>
                                    )}
                                </div>
                                <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                    Gross revenue breakdown &amp; payment tender ({salesReportPeriod})
                                </p>
                            </div>

                            {/* Filter Segmented Control: Daily | Weekly | Fortnightly | Monthly */}
                            <div className="flex items-center self-start sm:self-auto gap-1 p-1 rounded-xl bg-[hsl(var(--muted))]/40 border border-[hsl(var(--border))]/50 shrink-0 sm:ml-auto">
                                {((["daily", "weekly", "fortnightly", "monthly"]) as PeriodOption[]).map((period) => (
                                    <button
                                        key={period}
                                        type="button"
                                        onClick={() => setSalesReportPeriod(period)}
                                        className={cn(
                                            "px-2.5 py-1 text-xs font-bold rounded-lg transition-all text-center",
                                            salesReportPeriod === period
                                                ? "bg-[hsl(var(--card))] text-[hsl(var(--foreground))] shadow-xs"
                                                : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                                        )}
                                    >
                                        {periodPillLabels[period]}
                                    </button>
                                ))}
                            </div>
                        </div>

                        {/* Key Summary Chips */}
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-6 p-3 rounded-xl bg-[hsl(var(--muted))]/20 border border-[hsl(var(--border))]/40">
                            <div>
                                <span className="text-xs font-medium text-[hsl(var(--muted-foreground))] block">
                                    Total Sales
                                </span>
                                <div className="flex items-center gap-1.5 mt-0.5">
                                    <span className="h-2 w-2 rounded-full bg-[hsl(var(--brand))]" />
                                    <span className="text-sm sm:text-base font-bold tabular-nums">
                                        ${(salesReport?.total_sales || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                    </span>
                                </div>
                            </div>

                            <div>
                                <span className="text-xs font-medium text-[hsl(var(--muted-foreground))] block">
                                    Card (EFTPOS)
                                </span>
                                <div className="flex items-center gap-1.5 mt-0.5">
                                    <span className="h-2 w-2 rounded-full bg-[hsl(var(--brand))]" />
                                    <span className="text-sm sm:text-base font-bold tabular-nums">
                                        ${(salesReport?.card_sales || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                    </span>
                                    <span className="text-xs text-[hsl(var(--muted-foreground))] hidden sm:inline">
                                        ({salesReport?.card_percentage ?? 0}%)
                                    </span>
                                </div>
                            </div>

                            <div>
                                <span className="text-xs font-medium text-[hsl(var(--muted-foreground))] block">
                                    Cash Takings
                                </span>
                                <div className="flex items-center gap-1.5 mt-0.5">
                                    <span className="h-2 w-2 rounded-full bg-[hsl(var(--success))]" />
                                    <span className="text-sm sm:text-base font-bold tabular-nums text-[hsl(var(--success-fg))]">
                                        ${(salesReport?.cash_sales || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                    </span>
                                    <span className="text-xs text-[hsl(var(--muted-foreground))] hidden sm:inline">
                                        ({salesReport?.cash_percentage ?? 0}%)
                                    </span>
                                </div>
                            </div>

                            <div>
                                <span className="text-xs font-medium text-[hsl(var(--muted-foreground))] block">
                                    Daily Average
                                </span>
                                <div className="flex items-center gap-1.5 mt-0.5">
                                    <span className="h-2 w-2 rounded-full bg-[hsl(var(--muted-foreground))]" />
                                    <span className="text-sm sm:text-base font-bold tabular-nums">
                                        ${(salesReport?.avg_daily_sales || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                    </span>
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* Chart Container */}
                    <div className="h-72 sm:h-80 w-full">
                        {isSalesLoading ? (
                            <div className="h-full flex items-center justify-center text-xs text-[hsl(var(--muted-foreground))] animate-pulse">
                                Loading sales report data...
                            </div>
                        ) : !salesReport?.chart_data || salesReport.chart_data.length === 0 ? (
                            <div className="h-full flex flex-col items-center justify-center text-center p-6 text-xs text-[hsl(var(--muted-foreground))]">
                                <CreditCard size={28} className="text-[hsl(var(--muted-foreground))]/60 mb-2" />
                                <p className="font-semibold text-[hsl(var(--foreground))]">No sales data for this period</p>
                                <p className="mt-1 max-w-xs">Record daily sales in the sales register or upload shift sales dockets to view takings analytics.</p>
                            </div>
                        ) : (
                            <ResponsiveContainer width="100%" height="100%">
                                <BarChart
                                    data={salesReport?.chart_data || []}
                                    margin={{ top: 10, right: 10, left: -20, bottom: 0 }}
                                >
                                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                                    <XAxis
                                        dataKey="date"
                                        axisLine={false}
                                        tickLine={false}
                                        tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 11 }}
                                        interval={salesReportPeriod === "monthly" ? 2 : 0}
                                    />
                                    <YAxis
                                        axisLine={false}
                                        tickLine={false}
                                        tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 11 }}
                                        tickFormatter={(val) => `$${val >= 1000 ? `${(val / 1000).toFixed(0)}k` : val}`}
                                    />
                                    <Tooltip
                                        cursor={{ fill: "hsl(var(--muted))", opacity: 0.3 }}
                                        content={({ active, payload }) => {
                                            if (!active || !payload?.length) return null;
                                            const d = payload[0].payload;
                                            return (
                                                <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-3 shadow-lg min-w-48 text-xs">
                                                    <p className="font-bold text-[hsl(var(--foreground))] mb-1.5 border-b border-[hsl(var(--border))] pb-1">
                                                        {d.dayOfWeek ? `${d.dayOfWeek}, ` : ""}{d.fullDate || d.date}
                                                    </p>
                                                    <div className="space-y-1.5">
                                                        <div className="flex items-center justify-between">
                                                            <span className="text-[hsl(var(--muted-foreground))]">Total Sales:</span>
                                                            <span className="font-bold tabular-nums text-[hsl(var(--foreground))]">
                                                                ${d.total_sales?.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                                            </span>
                                                        </div>
                                                        <div className="flex items-center justify-between">
                                                            <span className="text-[hsl(var(--muted-foreground))] flex items-center gap-1.5">
                                                                <span className="h-2 w-2 rounded-full bg-[hsl(var(--brand))]" />
                                                                Card (EFTPOS):
                                                            </span>
                                                            <span className="font-bold tabular-nums text-[hsl(var(--brand))]">
                                                                ${d.card_sales?.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                                            </span>
                                                        </div>
                                                        <div className="flex items-center justify-between">
                                                            <span className="text-[hsl(var(--muted-foreground))] flex items-center gap-1.5">
                                                                <span className="h-2 w-2 rounded-full bg-[hsl(var(--success))]" />
                                                                Cash Takings:
                                                            </span>
                                                            <span className="font-bold tabular-nums text-[hsl(var(--success-fg))]">
                                                                ${d.cash_sales?.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                                            </span>
                                                        </div>
                                                        {(d.gst_collected > 0 || d.transactions > 0) && (
                                                            <div className="pt-1.5 border-t border-[hsl(var(--border))]/50 space-y-1">
                                                                {d.gst_collected > 0 && (
                                                                    <div className="flex items-center justify-between text-[hsl(var(--muted-foreground))]">
                                                                        <span>GST Included:</span>
                                                                        <span className="font-medium tabular-nums">
                                                                            ${d.gst_collected?.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                                                        </span>
                                                                    </div>
                                                                )}
                                                                {d.transactions > 0 && (
                                                                    <div className="flex items-center justify-between text-[hsl(var(--muted-foreground))]">
                                                                        <span>Transactions:</span>
                                                                        <span className="font-medium tabular-nums">{d.transactions} orders</span>
                                                                    </div>
                                                                )}
                                                            </div>
                                                        )}
                                                    </div>
                                                </div>
                                            );
                                        }}
                                    />
                                    {salesReport?.avg_daily_sales > 0 && (
                                        <ReferenceLine
                                            y={salesReport.avg_daily_sales}
                                            stroke="hsl(var(--muted-foreground))"
                                            strokeDasharray="4 4"
                                            strokeOpacity={0.6}
                                            label={{
                                                value: `Avg: $${Math.round(salesReport.avg_daily_sales).toLocaleString()}`,
                                                position: "right",
                                                fill: "hsl(var(--muted-foreground))",
                                                fontSize: 10,
                                            }}
                                        />
                                    )}
                                    <Bar dataKey="card_sales" stackId="tender" fill="hsl(var(--brand))" maxBarSize={56} name="Card (EFTPOS)" />
                                    <Bar dataKey="cash_sales" stackId="tender" fill="hsl(var(--success))" radius={[4, 4, 0, 0]} maxBarSize={56} name="Cash" />
                                </BarChart>
                            </ResponsiveContainer>
                        )}
                    </div>

                    {/* Bottom Legend and Actions Bar */}
                    <div className="mt-4 pt-3 border-t border-[hsl(var(--border))] flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-4 text-[hsl(var(--muted-foreground))]">
                            <div className="flex items-center gap-1.5">
                                <span className="h-2.5 w-2.5 rounded-sm bg-[hsl(var(--brand))]" />
                                <span className="font-medium">Card (EFTPOS)</span>
                            </div>
                            <div className="flex items-center gap-1.5">
                                <span className="h-2.5 w-2.5 rounded-sm bg-[hsl(var(--success))]" />
                                <span className="font-medium">Cash</span>
                            </div>
                            {salesReport?.avg_daily_sales > 0 && (
                                <div className="flex items-center gap-1.5 sm:flex">
                                    <span className="w-3 border-b-2 border-dashed border-[hsl(var(--muted-foreground))]" />
                                    <span className="font-medium">Daily Avg</span>
                                </div>
                            )}
                        </div>

                        <Link
                            href="/owner/sales"
                            className="inline-flex items-center gap-1 font-bold text-[hsl(var(--brand))] hover:text-[hsl(var(--brand-hover))] transition-colors"
                        >
                            <span>View Sales Register</span>
                            <ArrowRight size={13} />
                        </Link>
                    </div>
                </div>

                {/* SECTION 3: AVERAGE LABOUR TIME TREND REPORT (WITH SEARCH & FILTER OPTIONS) */}
                <div className="xl:col-span-2 rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-5 sm:p-6 shadow-sm flex flex-col justify-between">
                    <div>
                        {/* 1. Header with Title & Period Filter Pills */}
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
                            <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                    <h3 className="text-lg font-bold tracking-tight text-[hsl(var(--foreground))]">
                                        Average Labour Time Trend
                                    </h3>
                                    {isTrendFetching && !isTrendLoading && (
                                        <span className="text-xs text-[hsl(var(--muted-foreground))] animate-pulse">
                                            Updating...
                                        </span>
                                    )}
                                </div>
                                <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                    Daily working hours trend and staff allocation
                                </p>
                            </div>

                            {/* Time Period Filter Pills pinned to right edge */}
                            <div className="flex items-center self-start sm:self-auto gap-1 p-1 rounded-xl bg-[hsl(var(--muted))]/40 border border-[hsl(var(--border))]/50 shrink-0 sm:ml-auto">
                                {((["daily", "weekly", "fortnightly", "monthly"]) as PeriodOption[]).map((period) => (
                                    <button
                                        key={period}
                                        type="button"
                                        onClick={() => setTrendPeriod(period)}
                                        className={cn(
                                            "px-2.5 py-1 text-xs font-bold rounded-lg transition-all text-center",
                                            trendPeriod === period
                                                ? "bg-[hsl(var(--card))] text-[hsl(var(--foreground))] shadow-xs"
                                                : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                                        )}
                                    >
                                        {periodPillLabels[period]}
                                    </button>
                                ))}
                            </div>
                        </div>

                        {/* 2. Employee Search & Filter Controls Bar */}
                        <div className="flex flex-wrap items-center justify-between gap-2.5 mb-5 p-2.5 rounded-xl bg-[hsl(var(--muted))]/20 border border-[hsl(var(--border))]/40">
                            <div className="flex items-center gap-2 flex-1 min-w-50">
                                <span className="text-xs font-semibold text-[hsl(var(--muted-foreground))] shrink-0 flex items-center gap-1.5">
                                    <Filter size={13} className="text-[hsl(var(--brand))]" />
                                    Employee:
                                </span>

                                <Popover open={isEmployeePopoverOpen} onOpenChange={setIsEmployeePopoverOpen}>
                                    <PopoverTrigger asChild>
                                        <button
                                            type="button"
                                            className={cn(
                                                "inline-flex items-center justify-between gap-2 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-all max-w-full truncate",
                                                trendEmployeeId === "all"
                                                    ? "border-[hsl(var(--border))] bg-[hsl(var(--card))] text-[hsl(var(--foreground))] hover:bg-[hsl(var(--muted))]/40"
                                                    : "border-[hsl(var(--brand))]/30 bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))] shadow-xs"
                                            )}
                                        >
                                            <div className="flex items-center gap-1.5 truncate">
                                                {trendEmployeeId === "all" ? (
                                                    <>
                                                        <Users size={13} className="shrink-0 text-[hsl(var(--muted-foreground))]" />
                                                        <span className="truncate">All Employees ({sortedEmployees.length})</span>
                                                    </>
                                                ) : (
                                                    <>
                                                        <User size={13} className="shrink-0 text-[hsl(var(--brand))]" />
                                                        <span className="font-bold truncate">
                                                            {selectedEmployee?.first_name} {selectedEmployee?.last_name}
                                                        </span>
                                                        {selectedEmployee?.role_title && (
                                                            <span className="text-xs px-1.5 py-0.5 rounded bg-[hsl(var(--brand))]/10 text-[hsl(var(--brand))] uppercase font-bold shrink-0">
                                                                {selectedEmployee.role_title}
                                                            </span>
                                                        )}
                                                    </>
                                                )}
                                            </div>
                                            <ChevronDown size={13} className="shrink-0 text-[hsl(var(--muted-foreground))]" />
                                        </button>
                                    </PopoverTrigger>

                                    <PopoverContent className="w-72 p-0 z-50 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] shadow-xl" align="start">
                                        {/* Search Field */}
                                        <div className="p-2.5 border-b border-[hsl(var(--border))]">
                                            <div className="relative flex items-center">
                                                <Search size={14} className="absolute left-2.5 text-[hsl(var(--muted-foreground))] pointer-events-none" />
                                                <input
                                                    type="text"
                                                    value={employeeSearch}
                                                    onChange={(e) => setEmployeeSearch(e.target.value)}
                                                    placeholder="Search employee by name or role..."
                                                    className="w-full rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--muted))]/20 pl-8 pr-7 py-1.5 text-xs text-[hsl(var(--foreground))] placeholder:text-[hsl(var(--muted-foreground))] focus:outline-none focus:ring-2 focus:ring-[hsl(var(--brand))]/20 focus:border-[hsl(var(--brand))]"
                                                    autoFocus
                                                />
                                                {employeeSearch && (
                                                    <button
                                                        type="button"
                                                        onClick={() => setEmployeeSearch("")}
                                                        className="absolute right-2 text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                                                    >
                                                        <X size={12} />
                                                    </button>
                                                )}
                                            </div>
                                        </div>

                                        {/* Employee List */}
                                        <div className="max-h-56 overflow-y-auto p-1 divide-y divide-[hsl(var(--border))]/20">
                                            {/* All Employees Option */}
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setTrendEmployeeId("all");
                                                    setIsEmployeePopoverOpen(false);
                                                    setEmployeeSearch("");
                                                }}
                                                className={cn(
                                                    "w-full flex items-center justify-between p-2 rounded-lg text-xs font-semibold text-left transition-colors",
                                                    trendEmployeeId === "all"
                                                        ? "bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))]"
                                                        : "text-[hsl(var(--foreground))] hover:bg-[hsl(var(--muted))]/40"
                                                )}
                                            >
                                                <div className="flex items-center gap-2">
                                                    <div className="h-6 w-6 rounded-full bg-[hsl(var(--muted))]/50 flex items-center justify-center text-[hsl(var(--muted-foreground))]">
                                                        <Users size={12} />
                                                    </div>
                                                    <span>All Employees (Entire Team)</span>
                                                </div>
                                                {trendEmployeeId === "all" && <Check size={14} className="text-[hsl(var(--brand))]" />}
                                            </button>

                                            {/* Filtered Employees */}
                                            {filteredEmployees.length === 0 ? (
                                                <div className="p-4 text-center text-xs text-[hsl(var(--muted-foreground))]">
                                                    No employees matching "{employeeSearch}"
                                                </div>
                                            ) : (
                                                filteredEmployees.map((emp) => {
                                                    const isSelected = trendEmployeeId === emp.employee_id;
                                                    return (
                                                        <button
                                                            key={emp.employee_id}
                                                            type="button"
                                                            onClick={() => {
                                                                setTrendEmployeeId(emp.employee_id);
                                                                setIsEmployeePopoverOpen(false);
                                                                setEmployeeSearch("");
                                                            }}
                                                            className={cn(
                                                                "w-full flex items-center justify-between p-2 rounded-lg text-xs font-medium text-left transition-colors",
                                                                isSelected
                                                                    ? "bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))] font-bold"
                                                                    : "text-[hsl(var(--foreground))] hover:bg-[hsl(var(--muted))]/40"
                                                            )}
                                                        >
                                                            <div className="flex items-center gap-2 truncate">
                                                                <div className="h-6 w-6 rounded-full bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))] text-xs font-bold flex items-center justify-center shrink-0">
                                                                    {emp.first_name?.[0] || ""}{emp.last_name?.[0] || ""}
                                                                </div>
                                                                <div className="truncate">
                                                                    <span className="block truncate">{emp.first_name} {emp.last_name}</span>
                                                                    {emp.role_title && (
                                                                        <span className="block text-xs text-[hsl(var(--muted-foreground))] capitalize">
                                                                            {emp.role_title}
                                                                        </span>
                                                                    )}
                                                                </div>
                                                            </div>
                                                            {isSelected && <Check size={14} className="text-[hsl(var(--brand))] shrink-0" />}
                                                        </button>
                                                    );
                                                })
                                            )}
                                        </div>
                                    </PopoverContent>
                                </Popover>

                                {/* Reset Filter Button if specific employee selected */}
                                {trendEmployeeId !== "all" && (
                                    <button
                                        type="button"
                                        onClick={() => setTrendEmployeeId("all")}
                                        className="inline-flex items-center gap-1 text-xs font-bold text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] px-2 py-1 rounded bg-[hsl(var(--muted))]/40 transition-colors"
                                        title="Clear filter and view all employees"
                                    >
                                        <X size={12} /> Clear
                                    </button>
                                )}
                            </div>

                            {/* Active Scope Badge */}
                            <div className="text-xs text-[hsl(var(--muted-foreground))] font-medium flex items-center gap-1.5 shrink-0">
                                <span className="h-2 w-2 rounded-full bg-[hsl(var(--brand))]" />
                                <span>
                                    {trendEmployeeId === "all"
                                        ? `${trendReport?.active_staff_count ?? 0} active staff`
                                        : `${trendReport?.employee_name}`}
                                </span>
                            </div>
                        </div>

                        {/* 3. Refined Chart Info KPI Strip */}
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 mb-6 p-3 rounded-xl bg-[hsl(var(--muted))]/20 border border-[hsl(var(--border))]/40">
                            <div>
                                <div className="flex items-center gap-1.5 text-xs font-medium text-[hsl(var(--muted-foreground))]">
                                    <Clock size={13} className="text-[hsl(var(--brand))]" />
                                    <span>{trendEmployeeId === "all" ? "Avg Shift" : "Avg / Day"}</span>
                                </div>
                                <span className="text-sm sm:text-base font-bold tabular-nums text-[hsl(var(--foreground))] mt-0.5 block">
                                    {isTrendLoading ? "—" : `${trendReport?.overall_avg_hours ?? 0} hrs`}
                                </span>
                            </div>

                            <div>
                                <div className="flex items-center gap-1.5 text-xs font-medium text-[hsl(var(--muted-foreground))]">
                                    <Calendar size={13} className="text-[hsl(var(--brand))]" />
                                    <span>Total Hours</span>
                                </div>
                                <span className="text-sm sm:text-base font-bold tabular-nums text-[hsl(var(--foreground))] mt-0.5 block">
                                    {isTrendLoading ? "—" : `${trendReport?.total_hours ?? 0} hrs`}
                                </span>
                            </div>

                            <div>
                                <div className="flex items-center gap-1.5 text-xs font-medium text-[hsl(var(--muted-foreground))]">
                                    <ClipboardList size={13} className="text-[hsl(var(--brand))]" />
                                    <span>Total Shifts</span>
                                </div>
                                <span className="text-sm sm:text-base font-bold tabular-nums text-[hsl(var(--foreground))] mt-0.5 block">
                                    {isTrendLoading ? "—" : trendReport?.total_shifts ?? 0}
                                </span>
                            </div>

                            <div>
                                <div className="flex items-center gap-1.5 text-xs font-medium text-[hsl(var(--muted-foreground))]">
                                    <Users size={13} className="text-[hsl(var(--brand))]" />
                                    <span>{trendEmployeeId === "all" ? "Staff on Duty" : "Staff Member"}</span>
                                </div>
                                <span className="text-sm sm:text-base font-bold truncate block text-[hsl(var(--foreground))] mt-0.5">
                                    {isTrendLoading ? "—" : (trendEmployeeId === "all" ? `${trendReport?.active_staff_count ?? 0} on duty` : trendReport?.employee_name)}
                                </span>
                            </div>
                        </div>
                    </div>

                    {/* Trend Chart */}
                    <div className="h-72 sm:h-80 w-full">
                        {isTrendLoading ? (
                            <div className="h-full flex items-center justify-center text-xs text-[hsl(var(--muted-foreground))] animate-pulse">
                                Loading trend data...
                            </div>
                        ) : (
                            <ResponsiveContainer width="100%" height="100%">
                                <AreaChart
                                    data={trendReport?.chart_data || []}
                                    margin={{ top: 10, right: 10, left: -20, bottom: 0 }}
                                >
                                    <defs>
                                        <linearGradient id="labourHoursGradient" x1="0" y1="0" x2="0" y2="1">
                                            <stop offset="5%" stopColor="hsl(var(--brand))" stopOpacity={0.3} />
                                            <stop offset="95%" stopColor="hsl(var(--brand))" stopOpacity={0.0} />
                                        </linearGradient>
                                    </defs>
                                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                                    <XAxis
                                        dataKey="date"
                                        axisLine={false}
                                        tickLine={false}
                                        tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 11 }}
                                        interval={trendPeriod === "monthly" ? 2 : 0}
                                    />
                                    <YAxis
                                        axisLine={false}
                                        tickLine={false}
                                        tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 11 }}
                                        tickFormatter={(val) => `${val}h`}
                                    />
                                    <Tooltip
                                        content={({ active, payload }) => {
                                            if (!active || !payload?.length) return null;
                                            const d = payload[0].payload;
                                            return (
                                                <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-3 shadow-lg min-w-44 text-xs">
                                                    <p className="font-bold text-[hsl(var(--foreground))] mb-1.5 border-b border-[hsl(var(--border))] pb-1">
                                                        {d.dayOfWeek ? `${d.dayOfWeek}, ` : ""}{d.fullDate || d.date}
                                                    </p>
                                                    <div className="space-y-1">
                                                        {trendEmployeeId === "all" ? (
                                                            <>
                                                                <div className="flex items-center justify-between">
                                                                    <span className="text-[hsl(var(--muted-foreground))]">Avg Hours / Worker:</span>
                                                                    <span className="font-bold tabular-nums text-[hsl(var(--brand))]">{d.avg_hours} hrs</span>
                                                                </div>
                                                                <div className="flex items-center justify-between">
                                                                    <span className="text-[hsl(var(--muted-foreground))]">Total Staff Hours:</span>
                                                                    <span className="font-bold tabular-nums">{d.total_hours} hrs</span>
                                                                </div>
                                                                <div className="flex items-center justify-between">
                                                                    <span className="text-[hsl(var(--muted-foreground))]">Staff on Duty:</span>
                                                                    <span className="font-bold tabular-nums">{d.staff_count}</span>
                                                                </div>
                                                                <div className="flex items-center justify-between">
                                                                    <span className="text-[hsl(var(--muted-foreground))]">Total Shifts:</span>
                                                                    <span className="font-bold tabular-nums">{d.shifts}</span>
                                                                </div>
                                                            </>
                                                        ) : (
                                                            <>
                                                                <div className="flex items-center justify-between">
                                                                    <span className="text-[hsl(var(--muted-foreground))]">Hours Worked:</span>
                                                                    <span className="font-bold tabular-nums text-[hsl(var(--brand))]">{d.hours ?? d.avg_hours} hrs</span>
                                                                </div>
                                                                <div className="flex items-center justify-between">
                                                                    <span className="text-[hsl(var(--muted-foreground))]">Shifts:</span>
                                                                    <span className="font-bold tabular-nums">{d.shifts}</span>
                                                                </div>
                                                            </>
                                                        )}
                                                    </div>
                                                </div>
                                            );
                                        }}
                                    />
                                    {trendReport?.overall_avg_hours > 0 && (
                                        <ReferenceLine
                                            y={trendReport.overall_avg_hours}
                                            stroke="hsl(var(--brand))"
                                            strokeDasharray="4 4"
                                            strokeOpacity={0.6}
                                            label={{
                                                value: `Avg: ${trendReport.overall_avg_hours}h`,
                                                position: "right",
                                                fill: "hsl(var(--muted-foreground))",
                                                fontSize: 10,
                                            }}
                                        />
                                    )}
                                    <Area
                                        type="monotone"
                                        dataKey="avg_hours"
                                        stroke="hsl(var(--brand))"
                                        strokeWidth={2.5}
                                        fillOpacity={1}
                                        fill="url(#labourHoursGradient)"
                                        dot={{ r: 4, fill: "hsl(var(--brand))", strokeWidth: 1.5, stroke: "hsl(var(--card))" }}
                                        activeDot={{ r: 6, fill: "hsl(var(--brand))" }}
                                        name="Hours"
                                    />
                                </AreaChart>
                            </ResponsiveContainer>
                        )}
                    </div>
                </div>
            </div>
        </DashboardLayout>
    );
}
