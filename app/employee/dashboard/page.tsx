"use client";

import React from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { DashboardLayout } from "@/components/layout";
import { MetricCard } from "@/components/ui/card";
import { Card, CardContent } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/badge";
import { apiGet } from "@/lib/api-client";
import { useBusinessTimezone } from "@/lib/timezone-context";
import { CalendarDays, Clock, Umbrella, DollarSign, ClipboardList } from "lucide-react";
import { useEffect, useMemo } from "react";
import { createClient } from "@/lib/supabase/client";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/hooks/use-auth";
import { formatDecimalHours } from "@/lib/utils";
import { useClientNow } from "@/hooks/use-client-now";
import { businessNow } from "@/lib/business-time";
import { classifyShiftsByTime, formatShiftDate, shiftClock, shiftTimeStatus } from "@/lib/shift-utils";

/** How many upcoming shifts the dashboard counts before showing "10+". */
const UPCOMING_LIMIT = 10;

export default function EmployeeDashboardPage() {
    const queryClient = useQueryClient();
    const { user } = useAuth();
    const { businessTimezone } = useBusinessTimezone();

    // Business clock (not the browser's): what "now" and "upcoming" mean for
    // this business. Null until the page runs in the browser.
    const clientNow = useClientNow(30_000);
    const nowLocal = clientNow ? businessNow(businessTimezone, clientNow) : "";
    const today = nowLocal.slice(0, 10);

    // /shifts/me only ever returns this person's PUBLISHED shifts, so a draft
    // never shows here. "Now" is read at request time and kept out of the key,
    // so the card doesn't reload every tick (ROSTER_AUDIT 9.23 / 9.4).
    const { data: ongoingShifts = [] } = useQuery({
        queryKey: ["my-shifts", "dashboard-ongoing", today],
        queryFn: () => {
            const n = businessNow(businessTimezone);
            return apiGet<any[]>("/shifts/me", { tab: "ongoing", today: n.slice(0, 10), nowLocal: n });
        },
        enabled: !!today,
        refetchInterval: 60_000,
        placeholderData: keepPreviousData,
    });
    const { data: upcomingData } = useQuery({
        queryKey: ["my-shifts", "dashboard-upcoming", today],
        queryFn: () => {
            const n = businessNow(businessTimezone);
            return apiGet<{ shifts: any[]; hasMore: boolean }>("/shifts/me", {
                tab: "upcoming", today: n.slice(0, 10), nowLocal: n, limit: UPCOMING_LIMIT, offset: 0,
            });
        },
        enabled: !!today,
        placeholderData: keepPreviousData,
    });

    // Real-time listener for shifts
    useEffect(() => {
        const supabase = createClient();
        // Shift and task changes arrive for the whole business (so a shift moved
        // AWAY from this person is seen too). Coalesce bursts into one refetch.
        let shiftsTimer: ReturnType<typeof setTimeout> | undefined;
        const refreshShifts = () => {
            if (shiftsTimer) clearTimeout(shiftsTimer);
            shiftsTimer = setTimeout(() => queryClient.invalidateQueries({ queryKey: ["my-shifts"] }), 500);
        };
        const channel = supabase
            .channel('employee-dashboard-realtime')
            .on(
                'postgres_changes',
                {
                    event: 'INSERT',
                    schema: 'public',
                    table: 'Shift',
                    filter: user?.employee_id ? `employee_id=eq.${user.employee_id}` : undefined
                },
                refreshShifts
            )
            // Unfiltered on purpose: realtime matches a filter against the NEW
            // row, so a shift reassigned or swapped AWAY from this person never
            // matched `employee_id=eq.<me>` and stayed on their dashboard.
            .on(
                'postgres_changes',
                {
                    event: 'UPDATE',
                    schema: 'public',
                    table: 'Shift'
                },
                refreshShifts
            )
            .on(
                'postgres_changes',
                {
                    event: 'DELETE',
                    schema: 'public',
                    table: 'Shift'
                },
                refreshShifts
            )
            // The next-shift card shows a task count; keep it current when a
            // manager adds, removes or re-syncs tasks.
            .on(
                'postgres_changes',
                {
                    event: '*',
                    schema: 'public',
                    table: 'ShiftChecklistItem'
                },
                refreshShifts
            )
            .on(
                'postgres_changes',
                {
                    event: '*',
                    schema: 'public',
                    table: 'ShiftSwapRequest',
                    filter: user?.employee_id ? `requester_id=eq.${user.employee_id}` : undefined
                },
                () => queryClient.invalidateQueries({ queryKey: ["my-swap-requests"] })
            )
            .on(
                'postgres_changes',
                {
                    event: '*',
                    schema: 'public',
                    table: 'ShiftSwapRequest',
                    filter: user?.employee_id ? `target_employee_id=eq.${user.employee_id}` : undefined
                },
                () => queryClient.invalidateQueries({ queryKey: ["my-swap-requests"] })
            )
            .on(
                'postgres_changes',
                {
                    event: 'INSERT',
                    schema: 'public',
                    table: 'ShiftSwapRequest',
                    filter: 'target_employee_id=is.null'
                },
                () => queryClient.invalidateQueries({ queryKey: ["my-swap-requests"] })
            )
            .subscribe();

        return () => {
            if (shiftsTimer) clearTimeout(shiftsTimer);
            supabase.removeChannel(channel);
        };
    }, [user?.employee_id, queryClient]);

    const { data: leaveBalances = [] } = useQuery({
        queryKey: ["my-leave-balances"],
        queryFn: () => apiGet<any[]>("/leave/balances"),
    });

    const { data: timesheets = [] } = useQuery({
        queryKey: ["my-timesheets"],
        queryFn: () => apiGet<any[]>("/timesheets"),
    });

    const { data: swapRequests = [] } = useQuery({
        queryKey: ["my-swap-requests"],
        queryFn: () => apiGet<any[]>("/shifts/swaps"),
    });

    // Re-sorted on each clock tick: a shift that has just started moves from
    // "upcoming" to "on now" without a refetch.
    const upcomingShifts = useMemo(() => {
        const all = [...ongoingShifts, ...(upcomingData?.shifts ?? [])];
        const unique = Array.from(new Map(all.map((s: any) => [String(s.shift_id), s])).values());
        return classifyShiftsByTime(unique, nowLocal);
    }, [ongoingShifts, upcomingData, nowLocal]);

    // The shift on now, else the next one to start.
    const currentShift = upcomingShifts.ongoing[0];
    const nextShift = currentShift ?? upcomingShifts.upcoming[0];
    const upcomingCount = upcomingShifts.upcoming.length;
    const upcomingCountLabel = upcomingData?.hasMore && upcomingCount >= UPCOMING_LIMIT ? `${UPCOMING_LIMIT}+` : upcomingCount;

    // Total leave balance
    const totalLeaveHours = leaveBalances.reduce((sum: number, lb: any) => sum + (lb.balance_hours || 0), 0);

    // Latest timesheet gross pay
    const latestTimesheet = timesheets[0];

    const getShiftStatus = (shift: any) => {
        if (!shift) return "upcoming";
        const timeStatus = shiftTimeStatus(shift, nowLocal);
        if (timeStatus !== "upcoming") return timeStatus;

        // Check for active swap/transfer requests for THIS shift
        const activeRequest = (swapRequests || []).find((sr: any) =>
            sr.shift_id === shift.shift_id &&
            ['pending_acceptance', 'pending_approval'].includes(sr.status)
        );

        if (activeRequest) {
            if (!activeRequest.target_employee_id) {
                return activeRequest.manager_note === 'swap' ? "pooled_swap" : "pooled_transfer";
            }
            return activeRequest.target_shift_id ? "swap_pending" : "transfer_pending";
        }

        return timeStatus;
    };

    return (
        <DashboardLayout
            role="employee"
            pageTitle="Dashboard"
            pageDescription="Your work at a glance"
        >
            {/* Metric Cards */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4 mb-4 sm:mb-8">
                <MetricCard
                    compact
                    title="Upcoming Shifts"
                    value={upcomingCountLabel}
                    icon={<CalendarDays size={24} />}
                />
                <MetricCard
                    compact
                    title="Leave Balance"
                    value={formatDecimalHours(totalLeaveHours)}
                    icon={<Umbrella size={24} />}
                />
                <MetricCard
                    compact
                    title="This Week Hours"
                    value={formatDecimalHours(timesheets.reduce((s: number, t: any) => s + (t.actual_hours || 0), 0))}
                    icon={<Clock size={24} />}
                />
                <MetricCard
                    compact
                    title="Last Pay"
                    value={latestTimesheet ? `$${latestTimesheet.gross_pay?.toFixed(2)}` : "—"}
                    icon={<DollarSign size={24} />}
                />
            </div>

            {/* Next Shift Card */}
            <Card className="mb-4 sm:mb-6">
                <CardContent className="p-4 sm:p-6">
                    <h2 className="text-base sm:text-lg font-semibold mb-3 sm:mb-4">{currentShift ? "Current Shift" : "Next Shift"}</h2>
                    {nextShift ? (
                        <div className="flex items-center gap-3 sm:gap-4">
                            <div className="flex h-10 w-10 sm:h-14 sm:w-14 shrink-0 items-center justify-center rounded-xl bg-[hsl(var(--brand-light))]">
                                <CalendarDays size={20} className="sm:w-7 sm:h-7 text-[hsl(var(--brand))]" />
                            </div>
                            <div className="min-w-0 flex-1">
                                <p className="font-semibold text-sm sm:text-lg truncate">
                                    {formatShiftDate(nextShift.start_time, { weekday: "long", month: "short", day: "numeric" })}
                                </p>
                                <p className="text-xs sm:text-sm text-[hsl(var(--muted-foreground))]">
                                    {shiftClock(nextShift.start_time)}
                                    {" – "}
                                    {shiftClock(nextShift.end_time)}
                                </p>
                                {nextShift.ShiftChecklistItem && nextShift.ShiftChecklistItem.length > 0 && (
                                    <div className="mt-1.5 sm:mt-2 flex items-center gap-1.5">
                                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-600 border border-emerald-100 font-bold text-[10px] uppercase">
                                            <ClipboardList size={11} className="shrink-0" />
                                            {nextShift.ShiftChecklistItem.length} Tasks
                                        </span>
                                    </div>
                                )}
                            </div>
                            <div className="ml-auto shrink-0">
                                <StatusBadge status={getShiftStatus(nextShift)} />
                            </div>
                        </div>
                    ) : (
                        <p className="text-xs sm:text-sm text-[hsl(var(--muted-foreground))]">No upcoming published shifts.</p>
                    )}
                </CardContent>
            </Card>

            {/* Leave Balances */}
            {leaveBalances.length > 0 && (
                <Card>
                    <CardContent className="p-4 sm:p-6">
                        <h2 className="text-base sm:text-lg font-semibold mb-3 sm:mb-4">Leave Balances</h2>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 sm:gap-4">
                            {leaveBalances.map((lb: any) => (
                                <div key={lb.balance_id} className="rounded-xl bg-[hsl(var(--muted))] p-3 sm:p-4 text-center">
                                    <p className="text-lg sm:text-2xl font-bold text-[hsl(var(--foreground))]">{formatDecimalHours(lb.balance_hours)}</p>
                                    <p className="text-[11px] sm:text-xs text-[hsl(var(--muted-foreground))] mt-0.5 sm:mt-1 truncate">{lb.leave_type || "Leave"}</p>
                                </div>
                            ))}
                        </div>
                    </CardContent>
                </Card>
            )}
        </DashboardLayout>
    );
}
