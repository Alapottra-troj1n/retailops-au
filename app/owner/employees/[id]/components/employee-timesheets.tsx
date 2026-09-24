"use client";

import React, { useEffect, useMemo } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiGet } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { useBusinessTimezone } from "@/lib/timezone-context";
import { getDateInTimezone } from "@/lib/timezone-utils";
import { datesBetween } from "@/lib/employee-roster";
import {
    AgendaDays, MonthCalendar, PeriodBody, PeriodCard, PeriodControls, PeriodLegend, Stat, StatChip, SummaryBar,
    duration, time24, usePeriodNav, type LegendItem, type PeriodDay,
} from "./period-view";

/** A TimeSheet row as /api/timesheets/employee/[id] returns it. Numerics may arrive as strings. */
interface TimesheetRow {
    timesheet_id: string;
    date: string;
    status: "pending" | "approved" | "locked" | "rejected" | null;
    actual_start: string | null;
    actual_end: string | null;
    actual_hours: number | string | null;
    break_hours: number | string | null;
    rostered_start: string | null;
    rostered_end: string | null;
    gross_pay: number | string | null;
    hourly_rate: number | string | null;
    rate_type: string | null;
    paid_in_payroll_id: string | null;
    notes: string | null;
}

const num = (v: number | string | null | undefined) => (v === null || v === undefined || v === "" ? null : Number(v));
const aud = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" });

type TsState = "paid" | "approved" | "locked" | "pending" | "rejected";

/** Paid is the stronger fact: an approved timesheet already in a pay run reads as Paid. */
const stateOf = (ts: TimesheetRow): TsState => (ts.paid_in_payroll_id ? "paid" : ts.status ?? "pending");

const STATE_STYLE: Record<TsState, { label: string; chip: string; dot: string }> = {
    paid:     { label: "Paid",     chip: "bg-[hsl(var(--info-light))] text-[hsl(var(--info-fg))]",       dot: "bg-[hsl(var(--info))]" },
    approved: { label: "Approved", chip: "bg-[hsl(var(--success-light))] text-[hsl(var(--success-fg))]", dot: "bg-[hsl(var(--success))]" },
    locked:   { label: "Locked",   chip: "bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))]",   dot: "bg-[hsl(var(--muted-foreground))]" },
    pending:  { label: "Pending",  chip: "bg-[hsl(var(--warning-light))] text-[hsl(var(--warning-fg))]", dot: "bg-[hsl(var(--warning))]" },
    rejected: { label: "Rejected", chip: "bg-[hsl(var(--danger-light))] text-[hsl(var(--danger-fg))]",   dot: "bg-[hsl(var(--danger))]" },
};

/** What each status means, shown on hover over its label. */
const STATE_HINT: Record<TsState, string> = {
    pending: "Waiting for a manager or owner to approve it.",
    approved: "Approved and ready to be paid in the next pay run.",
    paid: "Included in a pay run that has been paid.",
    locked: "Locked — it can no longer be edited.",
    rejected: "Rejected. It won't be paid unless it is corrected and approved.",
};

/** The key, in the order a timesheet moves through them. */
const LEGEND: LegendItem[] = (["pending", "approved", "paid", "rejected", "locked"] as TsState[])
    .map((state) => ({ label: STATE_STYLE[state].label, dotClass: STATE_STYLE[state].dot }));

const RATE_LABEL: Record<string, string> = {
    weekday: "Weekday rate",
    saturday: "Saturday rate",
    sunday: "Sunday rate",
    "public Holiday": "Public holiday rate",
};

function TimesheetRowView({ ts }: { ts: TimesheetRow }) {
    const hours = num(ts.actual_hours);
    const breaks = num(ts.break_hours);
    const gross = num(ts.gross_pay);
    const state = stateOf(ts);
    const style = STATE_STYLE[state];
    const missingEnd = !!ts.actual_start && !ts.actual_end;

    return (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 sm:flex-nowrap">
            <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold tabular-nums text-[hsl(var(--foreground))]">
                    {time24(ts.actual_start)}–{missingEnd ? "?" : time24(ts.actual_end)}
                    <span className="block whitespace-nowrap font-normal text-[hsl(var(--muted-foreground))] sm:ml-2 sm:inline">
                        {hours !== null ? duration(hours * 60) : "No hours yet"}
                        {breaks ? ` · ${duration(breaks * 60)} break` : ""}
                    </span>
                </p>
                <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-xs text-[hsl(var(--muted-foreground))]">
                    {ts.rostered_start && (
                        <span className="tabular-nums">Rostered {time24(ts.rostered_start)}–{time24(ts.rostered_end)}</span>
                    )}
                    {missingEnd && <span className="font-medium text-[hsl(var(--warning-fg))]">Missing clock-out</span>}
                    {ts.rate_type && <span>{RATE_LABEL[ts.rate_type] ?? ts.rate_type}</span>}
                </p>
            </div>
            <div className="flex shrink-0 items-center gap-3">
                {/* Null for a manager viewing someone else — the API redacts pay. */}
                {gross !== null && (
                    <span className="text-sm font-semibold tabular-nums text-[hsl(var(--foreground))]">{aud.format(gross)}</span>
                )}
                <span title={STATE_HINT[state]} className={cn("inline-flex cursor-help items-center rounded-full px-2.5 py-0.5 text-xs font-medium", style.chip)}>{style.label}</span>
            </div>
        </div>
    );
}

/**
 * Timesheets: one employee's hours for a week, fortnight or month, in the same
 * view as Roster & attendance.
 *
 * Paged on the server: each period is one request to
 * /api/timesheets/employee/[id] with ?from&to — the list used to load every
 * timesheet the person ever had — and the neighbouring periods are fetched in
 * the background.
 */
export function EmployeeTimesheets({ employeeId }: { employeeId: string }) {
    const { businessTimezone } = useBusinessTimezone();
    const queryClient = useQueryClient();
    const today = useMemo(() => getDateInTimezone(new Date().toISOString(), businessTimezone), [businessTimezone]);
    const nav = usePeriodNav(today);

    const tsQuery = (f: string, t: string) => ({
        queryKey: ["employee-timesheets", employeeId, f, t],
        queryFn: () => apiGet<TimesheetRow[]>(`/timesheets/employee/${employeeId}`, { from: f, to: t }),
        staleTime: 60_000,
    });

    const { data, isLoading, isFetching, isError, refetch } = useQuery({
        ...tsQuery(nav.fromKey, nav.toKey),
        enabled: !!employeeId,
        placeholderData: keepPreviousData,
    });

    useEffect(() => {
        for (const n of nav.neighbours) queryClient.prefetchQuery(tsQuery(n.fromKey, n.toKey));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [nav.fromKey, nav.toKey, employeeId]);

    // Only the rows inside the period: while the next period loads, the previous
    // one's data stays up (placeholder) and must not be drawn on these dates.
    const rows = useMemo(
        () => (data ?? []).filter((ts) => ts.date >= nav.fromKey && ts.date <= nav.toKey),
        [data, nav.fromKey, nav.toKey]
    );

    const days: PeriodDay[] = useMemo(() => {
        const byDate = new Map<string, TimesheetRow[]>();
        for (const ts of rows) byDate.set(ts.date, [...(byDate.get(ts.date) ?? []), ts]);
        return datesBetween(nav.fromKey, nav.toKey).map((date) => {
            const list = (byDate.get(date) ?? []).sort((a, b) => (a.actual_start ?? "").localeCompare(b.actual_start ?? ""));
            return {
                date,
                content: list.length === 0 ? null : <>{list.map((ts) => <TimesheetRowView key={ts.timesheet_id} ts={ts} />)}</>,
                marks: list.map((ts) => {
                    const h = num(ts.actual_hours);
                    return {
                        key: ts.timesheet_id,
                        dotClass: STATE_STYLE[stateOf(ts)].dot,
                        // No clock-out: say so ("08:00–?") rather than a bare "0m".
                        label: ts.actual_start && !ts.actual_end
                            ? `${time24(ts.actual_start)}–?`
                            : h !== null ? duration(h * 60) : "—",
                    };
                }),
            };
        });
    }, [rows, nav.fromKey, nav.toKey]);

    const summary = useMemo(() => {
        const minutes = rows.reduce((sum, ts) => sum + (num(ts.actual_hours) ?? 0) * 60, 0);
        const grossRows = rows.filter((ts) => num(ts.gross_pay) !== null);
        const count = (s: TsState) => rows.filter((ts) => stateOf(ts) === s).length;
        return {
            timesheets: rows.length,
            minutes,
            gross: grossRows.length > 0 ? grossRows.reduce((sum, ts) => sum + (num(ts.gross_pay) ?? 0), 0) : null,
            pending: count("pending"),
            rejected: count("rejected"),
        };
    }, [rows]);

    return (
        <PeriodCard>
            <PeriodControls nav={nav} />
            {data && (
                <SummaryBar isFetching={isFetching}>
                    <Stat value={summary.timesheets} label={summary.timesheets === 1 ? "timesheet" : "timesheets"} />
                    <Stat value={duration(summary.minutes)} label="worked" />
                    {summary.gross !== null && <Stat value={aud.format(summary.gross)} label="gross" />}
                    <StatChip count={summary.pending} label="pending" tone="warning" />
                    <StatChip count={summary.rejected} label="rejected" tone="danger" />
                </SummaryBar>
            )}
            <PeriodBody
                isLoading={isLoading}
                isError={isError}
                isFetching={isFetching}
                refetch={() => refetch()}
                isEmpty={rows.length === 0}
                period={nav.period}
                emptyTitle={`No timesheets this ${nav.period}`}
                emptyHint={`Timesheets appear here once shifts are worked. Use the arrows to look at another ${nav.period}.`}
            >
                {nav.period === "month" ? (
                    <MonthCalendar
                        days={days}
                        from={nav.from}
                        today={today}
                        selected={nav.selected}
                        onSelect={nav.setSelected}
                        emptyTodayText="No timesheet this day"
                    />
                ) : (
                    <AgendaDays days={days} today={today} emptyTodayText="No timesheet today" />
                )}
            </PeriodBody>
            <PeriodLegend items={LEGEND} />
        </PeriodCard>
    );
}
