"use client";

import React, { useEffect, useMemo } from "react";
import Link from "next/link";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { ClipboardList } from "lucide-react";
import { apiGet } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { useBusinessTimezone } from "@/lib/timezone-context";
import { getDateInTimezone } from "@/lib/timezone-utils";
import { useRealtimeInvalidator } from "@/hooks/use-realtime-invalidator";
import { LATE_GRACE_MINUTES, type EmployeeRoster, type RosterShift, type ShiftAttendanceState, type WorkedSession } from "@/lib/employee-roster";
import {
    AgendaDays, MonthCalendar, PeriodBody, PeriodCard, PeriodControls, PeriodLegend, Stat, StatChip, SummaryBar,
    duration, time24, usePeriodNav, type LegendItem, type PeriodDay,
} from "./period-view";

/** Clocked in with no shift: a ring, so it never reads as "working now". */
const UNROSTERED_DOT = "border-2 border-[hsl(var(--info))] bg-transparent";


const titleCase = (s: string | null) =>
    s ? s.toLowerCase().replace(/(^|[\s_-])(\w)/g, (_, sep, c) => `${sep === "_" ? " " : sep}${c.toUpperCase()}`) : "";

// ── Attendance state ─────────────────────────────────────────────────────────
// Status hues are for status, and each chip uses the wash + text-tone pair so
// the label clears contrast on its own background.

/** What each state means, shown on hover over its label. */
const STATE_HINT: Record<ShiftAttendanceState, string> = {
    on_time: `Clocked in no more than ${LATE_GRACE_MINUTES} minutes after the start.`,
    late: `Clocked in more than ${LATE_GRACE_MINUTES} minutes after the start.`,
    working: "Clocked in and the shift is still going.",
    no_clock_out: "Clocked in but never clocked out — the hours can't be counted until it is fixed on the Attendance page.",
    absent: "A published shift that ended with no clock-in.",
    not_started: "The shift has started but they haven't clocked in yet.",
    upcoming: "A published shift that hasn't started yet.",
    draft: "Not published, so they haven't been told about it and aren't expected to attend.",
};

const STATE_STYLE: Record<ShiftAttendanceState, { label: string; chip: string; dot: string }> = {
    on_time:      { label: "On time",        chip: "bg-[hsl(var(--success-light))] text-[hsl(var(--success-fg))]", dot: "bg-[hsl(var(--success))]" },
    late:         { label: "Late",           chip: "bg-[hsl(var(--warning-light))] text-[hsl(var(--warning-fg))]", dot: "bg-[hsl(var(--warning))]" },
    working:      { label: "Working now",    chip: "bg-[hsl(var(--info-light))] text-[hsl(var(--info-fg))]",       dot: "bg-[hsl(var(--info))]" },
    no_clock_out: { label: "No clock-out",   chip: "bg-[hsl(var(--warning-light))] text-[hsl(var(--warning-fg))]", dot: "bg-[hsl(var(--warning))]" },
    absent:       { label: "Absent",         chip: "bg-[hsl(var(--danger-light))] text-[hsl(var(--danger-fg))]",   dot: "bg-[hsl(var(--danger))]" },
    not_started:  { label: "Not clocked in", chip: "bg-[hsl(var(--warning-light))] text-[hsl(var(--warning-fg))]", dot: "bg-[hsl(var(--warning))]" },
    upcoming:     { label: "Upcoming",       chip: "bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))]",   dot: "bg-[hsl(var(--muted-foreground))]/40" },
    draft:        { label: "Draft",          chip: "border border-dashed border-[hsl(var(--border))] text-[hsl(var(--muted-foreground))]", dot: "border border-[hsl(var(--muted-foreground))]/50" },
};

/**
 * The key, grouped by COLOUR rather than by state: three states share amber
 * because they all mean "look at this", and listing amber three times would
 * make the key harder to read than the calendar.
 */
const LEGEND: LegendItem[] = [
    { label: "On time", dotClass: STATE_STYLE.on_time.dot },
    { label: "Has issue", dotClass: STATE_STYLE.late.dot },
    { label: "Absent", dotClass: STATE_STYLE.absent.dot },
    { label: "Working now", dotClass: STATE_STYLE.working.dot },
    { label: "Upcoming", dotClass: STATE_STYLE.upcoming.dot },
    { label: "Draft", dotClass: STATE_STYLE.draft.dot },
    { label: "Clocked in, not rostered", dotClass: UNROSTERED_DOT },
];

function StateChip({ shift }: { shift: RosterShift }) {
    const { state, late_minutes } = shift.attendance;
    const style = STATE_STYLE[state];
    const label = state === "late" || (state === "working" && late_minutes > 0)
        ? `${state === "working" ? "Working · " : ""}${duration(late_minutes)} late`
        : style.label;
    return <span title={STATE_HINT[state]} className={cn("inline-flex shrink-0 cursor-help items-center rounded-full px-2.5 py-0.5 text-xs font-medium", style.chip)}>{label}</span>;
}

/** What they actually did, in one line: "In 09:04 · Out 17:00 · 7h 56m". */
function sessionLine(session: WorkedSession, leftEarly = 0): string {
    const parts = [`In ${time24(session.clock_in)}`];
    parts.push(session.clock_out ? `Out ${time24(session.clock_out)}` : "no clock-out");
    if (session.worked_minutes != null) parts.push(duration(session.worked_minutes));
    if (leftEarly > 0) parts.push(`left ${duration(leftEarly)} early`);
    return parts.join(" · ");
}

function ShiftRow({ shift }: { shift: RosterShift }) {
    const { session, left_early_minutes, state } = shift.attendance;
    return (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 sm:flex-nowrap">
            <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold tabular-nums text-[hsl(var(--foreground))]">
                    {time24(shift.start)}–{time24(shift.end)}
                    <span className="block whitespace-nowrap font-normal text-[hsl(var(--muted-foreground))] sm:ml-2 sm:inline">
                        {duration(shift.rostered_minutes)}{shift.shift_type ? ` · ${titleCase(shift.shift_type)}` : ""}
                    </span>
                </p>
                <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-xs text-[hsl(var(--muted-foreground))]">
                    {session
                        ? <span className="tabular-nums">{sessionLine(session, left_early_minutes)}</span>
                        : state === "absent"
                            ? <span>No clock-in recorded</span>
                            : state === "draft"
                                ? <span>Not published yet — they haven&rsquo;t been told</span>
                                : <span>Not clocked in yet</span>}
                    {shift.tasks.total > 0 && (
                        <span className="inline-flex items-center gap-1">
                            <ClipboardList size={12} aria-hidden="true" />
                            {shift.tasks.done}/{shift.tasks.total} tasks
                        </span>
                    )}
                </p>
            </div>
            <StateChip shift={shift} />
        </div>
    );
}

function UnscheduledRow({ session }: { session: WorkedSession }) {
    return (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 sm:flex-nowrap">
            <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-[hsl(var(--foreground))]">Clocked in with no shift rostered</p>
                <p className="mt-0.5 text-xs tabular-nums text-[hsl(var(--muted-foreground))]">{sessionLine(session)}</p>
            </div>
            <span
                title="Clocked in on a day with no shift rostered for them."
                className="inline-flex shrink-0 cursor-help items-center rounded-full border border-[hsl(var(--info))]/40 px-2.5 py-0.5 text-xs font-medium text-[hsl(var(--info-fg))]"
            >
                Not rostered
            </span>
        </div>
    );
}

/**
 * Roster & attendance: one employee's shifts for a week, fortnight or month,
 * each matched to what they actually clocked.
 *
 * Paged on the server — each period is one request to
 * /api/employees/[id]/roster, and the neighbouring periods are fetched in the
 * background so stepping is instant.
 *
 * Shared by the owner profile and the manager / supervisor team profile
 * (app/manager/team/[id]), so both show the same periods, published / draft
 * state and attendance (ROSTER_AUDIT 9.8). `rosterHref` is where "open the
 * roster" points for the viewer.
 */
export function EmployeeShifts({ employeeId, rosterHref = "/owner/roster" }: { employeeId: string; rosterHref?: string }) {
    const { businessTimezone } = useBusinessTimezone();
    const queryClient = useQueryClient();

    // The business's today. This tab only renders after the employee has loaded
    // on the client, so reading the clock here never runs during SSR.
    const today = useMemo(() => getDateInTimezone(new Date().toISOString(), businessTimezone), [businessTimezone]);
    const nav = usePeriodNav(today);

    const rosterQuery = (f: string, t: string) => ({
        queryKey: ["employee-roster", employeeId, f, t],
        queryFn: () => apiGet<EmployeeRoster>(`/employees/${employeeId}/roster`, { from: f, to: t }),
        staleTime: 60_000,
    });

    const { data, isLoading, isFetching, isError, refetch } = useQuery({
        ...rosterQuery(nav.fromKey, nav.toKey),
        enabled: !!employeeId,
        // The last period stays on screen while the next loads — no flash of
        // skeleton on every arrow press.
        placeholderData: keepPreviousData,
    });

    // Keep the tab current while it is open: a shift edited, published, moved
    // or swapped, a clock-in at the kiosk, or a task ticked refetches this
    // person's periods (debounced by the invalidator).
    const realtimeConfigs = useMemo(() => [
        { table: "Shift", queryKeys: [["employee-roster", employeeId]] },
        { table: "AttendanceLog", queryKeys: [["employee-roster", employeeId]], filter: `employee_id=eq.${employeeId}` },
        { table: "ShiftChecklistItem", queryKeys: [["employee-roster", employeeId]] },
    ], [employeeId]);
    useRealtimeInvalidator(realtimeConfigs);

    useEffect(() => {
        for (const n of nav.neighbours) queryClient.prefetchQuery(rosterQuery(n.fromKey, n.toKey));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [nav.fromKey, nav.toKey, employeeId]);

    const days: PeriodDay[] = useMemo(
        () => (data?.days ?? []).map((day) => ({
            date: day.date,
            content: day.shifts.length === 0 && day.unscheduled.length === 0 ? null : (
                <>
                    {day.shifts.map((s) => <ShiftRow key={s.shift_id} shift={s} />)}
                    {day.unscheduled.map((s) => <UnscheduledRow key={s.clock_in} session={s} />)}
                </>
            ),
            marks: [
                ...day.shifts.map((s) => ({
                    key: s.shift_id,
                    dotClass: STATE_STYLE[s.attendance.state].dot,
                    label: `${time24(s.start)}–${time24(s.end)}`,
                })),
                ...day.unscheduled.map((s) => ({ key: s.clock_in, dotClass: UNROSTERED_DOT, label: "Not rostered" })),
            ],
        })),
        [data]
    );

    const summary = data?.summary;

    return (
        <PeriodCard>
            <PeriodControls nav={nav} />
            {summary && (
                <SummaryBar isFetching={isFetching}>
                    <Stat value={summary.shifts} label={summary.shifts === 1 ? "shift" : "shifts"} />
                    <Stat value={duration(summary.rostered_minutes)} label="rostered" />
                    <Stat value={duration(summary.worked_minutes)} label="worked" />
                    <StatChip count={summary.late} label="late" tone="warning" />
                    <StatChip count={summary.absent} label="absent" tone="danger" />
                </SummaryBar>
            )}
            <PeriodBody
                isLoading={isLoading}
                isError={isError}
                isFetching={isFetching}
                refetch={() => refetch()}
                isEmpty={days.every((d) => d.content === null)}
                period={nav.period}
                emptyTitle={`Nothing rostered or clocked this ${nav.period}`}
                emptyHint={
                    <>
                        Use the arrows to look at another {nav.period}, or{" "}
                        <Link href={rosterHref} className="font-semibold text-[hsl(var(--brand))] underline-offset-2 hover:underline">
                            open the roster
                        </Link>{" "}
                        to add shifts.
                    </>
                }
            >
                {nav.period === "month" ? (
                    <MonthCalendar
                        days={days}
                        from={nav.from}
                        today={today}
                        selected={nav.selected}
                        onSelect={nav.setSelected}
                        emptyTodayText="Nothing rostered this day"
                    />
                ) : (
                    <AgendaDays days={days} today={today} emptyTodayText="Nothing rostered today" />
                )}
            </PeriodBody>
            <PeriodLegend items={LEGEND} />
        </PeriodCard>
    );
}
