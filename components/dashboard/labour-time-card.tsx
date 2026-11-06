"use client";

/**
 * Average labour time per worker, with an employee picker. Moved out of the
 * owner dashboard page (2026-11-06) and switched from its own period pills to
 * the dashboard's shared range.
 */

import React, { useMemo, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { apiGet } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import {
    Clock, ClipboardList, Users, User, Filter, Calendar, Search, Check, X, ChevronDown,
} from "lucide-react";
import {
    ResponsiveContainer, AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ReferenceLine,
} from "recharts";

interface EmployeeOption {
    employee_id: string;
    first_name?: string | null;
    last_name?: string | null;
    role_title?: string | null;
}

interface LabourTimeTrend {
    employee_name?: string;
    overall_avg_hours: number;
    total_hours: number;
    total_shifts: number;
    active_staff_count: number;
    chart_data: Array<{
        date: string;
        fullDate: string;
        dayOfWeek: string;
        avg_hours: number;
        total_hours: number;
        hours?: number;
        staff_count: number;
        shifts: number;
    }>;
}

export function LabourTimeCard({ from, to }: { from: string; to: string }) {
    const [trendEmployeeId, setTrendEmployeeId] = useState<string>("all");
    const [employeeSearch, setEmployeeSearch] = useState<string>("");
    const [isEmployeePopoverOpen, setIsEmployeePopoverOpen] = useState<boolean>(false);

    const {
        data: trendReport,
        isLoading: isTrendLoading,
        isFetching: isTrendFetching,
    } = useQuery({
        queryKey: ["owner-labour-time-trend", from, to, trendEmployeeId],
        queryFn: () =>
            apiGet<LabourTimeTrend>(`/analytics/labour-time-trend?from=${from}&to=${to}&employee_id=${trendEmployeeId}`),
        staleTime: 60 * 1000,
        placeholderData: keepPreviousData,
    });

    const { data: employeesResponse } = useQuery({
        queryKey: ["employees-list-dropdown"],
        queryFn: () => apiGet<EmployeeOption[] | { employees?: EmployeeOption[] }>("/employees?paginate=false"),
        staleTime: 5 * 60 * 1000,
    });

    const sortedEmployees = useMemo(() => {
        const employees: EmployeeOption[] = Array.isArray(employeesResponse)
            ? employeesResponse
            : (employeesResponse?.employees ?? []);
        return [...employees].sort((a, b) => {
        const nameA = `${a.first_name || ""} ${a.last_name || ""}`.trim().toLowerCase();
        const nameB = `${b.first_name || ""} ${b.last_name || ""}`.trim().toLowerCase();
        return nameA.localeCompare(nameB);
        });
    }, [employeesResponse]);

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

    return (
        <div className="flex min-w-0 flex-col justify-between rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-4 sm:p-6">
            <div>
                {/* 1. Header with Title & Period Filter Pills */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
                    <div className="min-w-0">
                        <div className="flex items-center gap-2">
                            <h3 className="text-base font-semibold tracking-tight text-[hsl(var(--foreground))] sm:text-lg">
                                Average labour time
                            </h3>
                            {isTrendFetching && !isTrendLoading && (
                                <span className="text-xs text-[hsl(var(--muted-foreground))] animate-pulse">
                                    Updating...
                                </span>
                            )}
                        </div>
                        <p className="mt-0.5 text-xs text-[hsl(var(--muted-foreground))] sm:text-sm">
                            Hours per worker per day, for the selected period
                        </p>
                    </div>

                </div>

                {/* 2. Employee Search & Filter Controls Bar */}
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2.5">
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                        <span className="text-xs font-semibold text-[hsl(var(--muted-foreground))] shrink-0 flex items-center gap-1.5">
                            <Filter size={13} className="text-[hsl(var(--brand))]" />
                            Employee:
                        </span>

                        <Popover open={isEmployeePopoverOpen} onOpenChange={setIsEmployeePopoverOpen}>
                            <PopoverTrigger asChild>
                                <button
                                    type="button"
                                    className={cn(
                                        "inline-flex min-h-10 min-w-0 max-w-full items-center justify-between gap-2 truncate rounded-lg border px-3 text-xs font-semibold transition-colors sm:min-h-8",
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
                                            No employees matching &ldquo;{employeeSearch}&rdquo;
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
                                className="inline-flex min-h-10 items-center gap-1 rounded-lg bg-[hsl(var(--muted))]/60 px-3 text-xs font-semibold text-[hsl(var(--muted-foreground))] transition-colors hover:text-[hsl(var(--foreground))] sm:min-h-8"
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
                <div className="mb-4 grid grid-cols-2 gap-x-4 gap-y-3 rounded-lg bg-[hsl(var(--muted))]/50 p-3 sm:mb-5 sm:grid-cols-4">
                    <div>
                        <div className="flex items-center gap-1.5 text-xs font-medium text-[hsl(var(--muted-foreground))]">
                            <Clock size={13} className="text-[hsl(var(--brand))]" />
                            <span>{trendEmployeeId === "all" ? "Avg shift" : "Avg per day"}</span>
                        </div>
                        <span className="text-sm sm:text-base font-bold tabular-nums text-[hsl(var(--foreground))] mt-0.5 block">
                            {isTrendLoading ? "—" : `${trendReport?.overall_avg_hours ?? 0} hrs`}
                        </span>
                    </div>

                    <div>
                        <div className="flex items-center gap-1.5 text-xs font-medium text-[hsl(var(--muted-foreground))]">
                            <Calendar size={13} className="text-[hsl(var(--brand))]" />
                            <span>Total hours</span>
                        </div>
                        <span className="text-sm sm:text-base font-bold tabular-nums text-[hsl(var(--foreground))] mt-0.5 block">
                            {isTrendLoading ? "—" : `${trendReport?.total_hours ?? 0} hrs`}
                        </span>
                    </div>

                    <div>
                        <div className="flex items-center gap-1.5 text-xs font-medium text-[hsl(var(--muted-foreground))]">
                            <ClipboardList size={13} className="text-[hsl(var(--brand))]" />
                            <span>Total shifts</span>
                        </div>
                        <span className="text-sm sm:text-base font-bold tabular-nums text-[hsl(var(--foreground))] mt-0.5 block">
                            {isTrendLoading ? "—" : trendReport?.total_shifts ?? 0}
                        </span>
                    </div>

                    <div>
                        <div className="flex items-center gap-1.5 text-xs font-medium text-[hsl(var(--muted-foreground))]">
                            <Users size={13} className="text-[hsl(var(--brand))]" />
                            <span>{trendEmployeeId === "all" ? "Staff on duty" : "Staff member"}</span>
                        </div>
                        <span className="text-sm sm:text-base font-bold truncate block text-[hsl(var(--foreground))] mt-0.5">
                            {isTrendLoading ? "—" : (trendEmployeeId === "all" ? `${trendReport?.active_staff_count ?? 0} on duty` : trendReport?.employee_name)}
                        </span>
                    </div>
                </div>
            </div>

            {/* Trend Chart */}
            <div className={cn("h-56 sm:h-72 w-full min-w-0 transition-opacity duration-200", isTrendFetching && !isTrendLoading && "opacity-50")}>
                {isTrendLoading ? (
                    <div className="h-full flex items-center justify-center text-xs text-[hsl(var(--muted-foreground))] animate-pulse">
                        Loading…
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
                            <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
                            <XAxis
                                dataKey="date"
                                axisLine={false}
                                tickLine={false}
                                tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 11 }}
                                interval="preserveStartEnd"
                                minTickGap={16}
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
                            {trendReport && trendReport.overall_avg_hours > 0 && (
                                <ReferenceLine
                                    y={trendReport.overall_avg_hours}
                                    stroke="hsl(var(--muted-foreground))"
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
                                strokeWidth={2}
                                fillOpacity={1}
                                fill="url(#labourHoursGradient)"
                                dot={(trendReport?.chart_data?.length ?? 0) <= 31 ? { r: 4, fill: "hsl(var(--brand))", strokeWidth: 2, stroke: "hsl(var(--card))" } : false}
                                activeDot={{ r: 6, fill: "hsl(var(--brand))" }}
                                name="Hours"
                            />
                        </AreaChart>
                    </ResponsiveContainer>
                )}
            </div>
        </div>
    );
}
