"use client";

import * as React from "react";
import { cn } from "@/lib/utils";
import { ChevronLeft, ChevronRight, CalendarDays } from "lucide-react";
import {
    type CalendarPeriod, generateDateRange, getRangeLabel, isWeekend, isToday, shiftAnchor,
} from "@/lib/calendar-period";
import { employeeKey, employeesIn, TYPE_META, type ApprovalItem } from "./approval-item";

/* ============================================
   ApprovalsCalendar — employees down, days across

   The same shell as components/timesheet/timesheet-calendar, over the same
   lib/calendar-period, so the two modules cannot disagree about which fortnight
   it is or how you page between them.

   What it answers that a list cannot: whether the four leave requests in the
   queue are the same week, and who else is already off when you approve one.
   That is a question about a grid of people and days, and reading it off a
   stack of cards means holding four date ranges in your head at once.
   ============================================ */

/**
 * Status colours for a day cell.
 *
 * Tinted from the ACCENT tokens with `-fg` text, matching the timesheet grid —
 * the `-light` tokens sit at 95–97% lightness and three of them side by side are
 * indistinguishable. The border override carries a trailing `!` for the reason
 * documented in the timesheet calendar: app/globals.css sets `* { border-color }`
 * outside any cascade layer and would otherwise win.
 */
const STATUS_CHIP: Record<string, string> = {
    approved: "bg-[hsl(var(--success))]/15 text-[hsl(var(--success-fg))] border-[hsl(var(--success))]/60!",
    pending: "bg-[hsl(var(--warning))]/20 text-[hsl(var(--warning-fg))] border-[hsl(var(--warning))]/70!",
    rejected: "bg-[hsl(var(--danger))]/15 text-[hsl(var(--danger-fg))] border-[hsl(var(--danger))]/60!",
};

const chipClass = (item: ApprovalItem) =>
    item.isPending
        ? STATUS_CHIP.pending
        : STATUS_CHIP[item.status.toLowerCase()] ?? STATUS_CHIP.pending;

export function ApprovalsCalendar({
    items,
    loading,
    onSelect,
    period,
    onPeriodChange,
    anchor,
    onAnchorChange,
    emptyHint,
}: {
    items: ApprovalItem[];
    loading?: boolean;
    onSelect: (item: ApprovalItem) => void;
    /** Controlled, so the period survives switching back to the list. */
    period: CalendarPeriod;
    onPeriodChange: (p: CalendarPeriod) => void;
    anchor: Date;
    onAnchorChange: (d: Date) => void;
    emptyHint?: string;
}) {
    const dates = React.useMemo(() => generateDateRange(anchor, period), [anchor, period]);

    /**
     * `employee|date` → the requests on it.
     *
     * A list per cell, not a single item: one person can have a leave request
     * and an attendance correction on the same Tuesday, and dropping either
     * because the other got there first would hide work from the queue.
     */
    const byCell = React.useMemo(() => {
        const map = new Map<string, ApprovalItem[]>();
        for (const item of items) {
            for (const date of item.dates) {
                const key = `${employeeKey(item)}|${date}`;
                const bucket = map.get(key);
                if (bucket) bucket.push(item);
                else map.set(key, [item]);
            }
        }
        return map;
    }, [items]);

    /** Only people with something in the visible span — empty rows are noise. */
    const visibleEmployees = React.useMemo(() => {
        const inRange = new Set<string>();
        for (const date of dates) {
            for (const person of employeesIn(items)) {
                if (byCell.has(`${person.id}|${date}`)) inRange.add(person.id);
            }
        }
        return employeesIn(items).filter(person => inRange.has(person.id));
    }, [items, dates, byCell]);

    const compact = period !== "week";
    const rangeLabel = getRangeLabel(dates);

    return (
        <div className="space-y-4">
            {/* Period controls, matching the timesheet calendar's toolbar so the
                two grids are driven the same way. */}
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center rounded-lg bg-[hsl(var(--muted))] p-0.5">
                    {(["week", "fortnight", "month"] as const).map(p => (
                        <button
                            key={p}
                            onClick={() => onPeriodChange(p)}
                            aria-pressed={period === p}
                            className={cn(
                                "h-9 rounded-md px-3 text-xs font-semibold capitalize transition-colors",
                                period === p
                                    ? "bg-[hsl(var(--card))] text-[hsl(var(--foreground))] shadow-sm"
                                    // hsl(215 20% 40%) rather than --muted-foreground:
                                    // that token measures 4.3:1 on --muted, a near
                                    // miss. Same value the secondary badge uses.
                                    : "text-[hsl(215_20%_40%)] hover:text-[hsl(var(--foreground))]"
                            )}
                        >
                            {p}
                        </button>
                    ))}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    <div className="flex items-center gap-1">
                        <button
                            onClick={() => onAnchorChange(shiftAnchor(anchor, period, -1))}
                            aria-label={`Previous ${period}`}
                            className="flex h-9 w-9 items-center justify-center rounded-lg border border-[hsl(var(--border))] text-[hsl(var(--foreground))] transition-colors hover:bg-[hsl(var(--muted))]"
                        >
                            <ChevronLeft size={16} aria-hidden="true" />
                        </button>
                        <button
                            onClick={() => onAnchorChange(new Date())}
                            className="h-9 rounded-lg border border-[hsl(var(--border))] px-3 text-xs font-semibold text-[hsl(var(--foreground))] transition-colors hover:bg-[hsl(var(--muted))]"
                        >
                            Today
                        </button>
                        <button
                            onClick={() => onAnchorChange(shiftAnchor(anchor, period, 1))}
                            aria-label={`Next ${period}`}
                            className="flex h-9 w-9 items-center justify-center rounded-lg border border-[hsl(var(--border))] text-[hsl(var(--foreground))] transition-colors hover:bg-[hsl(var(--muted))]"
                        >
                            <ChevronRight size={16} aria-hidden="true" />
                        </button>
                    </div>
                </div>
            </div>

            {/* Names the span in text, so the grid is never just a wall of numbers
                you have to decode from the column headers. */}
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <p className="text-sm font-semibold text-[hsl(var(--foreground))]">{rangeLabel}</p>

                {/* Mobile Legend: visible at top of table on mobile screens */}
                <div className="sm:hidden flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl border border-[hsl(var(--border))]/60 bg-[hsl(var(--card))] p-2.5 text-[10px] text-[hsl(215_20%_40%)] shadow-xs">
                    {(Object.keys(TYPE_META) as Array<keyof typeof TYPE_META>).map(type => {
                        const Icon = TYPE_META[type].icon;
                        return (
                            <span key={type} className="flex shrink-0 items-center gap-1">
                                <Icon size={12} aria-hidden="true" />
                                {TYPE_META[type].label}
                            </span>
                        );
                    })}
                    <span aria-hidden="true" className="h-3 w-px bg-[hsl(var(--border))]" />
                    {(["pending", "approved", "rejected"] as const).map(s => (
                        <span key={s} className="flex shrink-0 items-center gap-1">
                            <span className={cn("h-2.5 w-2.5 rounded border", STATUS_CHIP[s])} aria-hidden="true" />
                            <span className="capitalize">{s}</span>
                        </span>
                    ))}
                </div>
            </div>

            <div className="overflow-hidden rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]">
                {loading ? (
                    <div className="space-y-2 p-4">
                        {[1, 2, 3].map(i => <div key={i} className="skeleton h-10 rounded-lg" />)}
                    </div>
                ) : visibleEmployees.length === 0 ? (
                    <div className="p-12 text-center">
                        <CalendarDays size={40} className="mx-auto mb-3 text-[hsl(var(--muted-foreground))]" aria-hidden="true" />
                        <p className="font-medium text-[hsl(var(--foreground))]">
                            Nothing to review in {rangeLabel}
                        </p>
                        <p className="mt-1 text-sm text-[hsl(215_20%_40%)]">
                            {emptyHint ?? `Use the arrows to look at another ${period}, or Today to come back.`}
                        </p>
                    </div>
                ) : (
                    // Horizontal scroll rather than a squeezed grid — a month is 31
                    // columns and will never fit a phone.
                    <div className="overflow-x-auto">
                        <table className={cn("w-full border-collapse", compact ? "min-w-300" : "min-w-180")}>
                            <thead>
                                <tr className="border-b border-[hsl(var(--border))] bg-[hsl(var(--muted))]/40">
                                    <th
                                        scope="col"
                                        className="sticky left-0 z-10 w-32 min-w-32 bg-[hsl(var(--muted))]/40 px-3 py-2 text-left text-[10px] font-black uppercase tracking-wider text-[hsl(215_20%_40%)] backdrop-blur sm:w-44 sm:min-w-44"
                                    >
                                        Employee
                                    </th>
                                    {dates.map(d => {
                                        const [, , dd] = d.split("-");
                                        const dow = new Date(
                                            Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(dd)
                                        ).toLocaleDateString("en-AU", { weekday: "narrow" });
                                        return (
                                            <th
                                                key={d}
                                                scope="col"
                                                className={cn(
                                                    "px-1 py-2 text-center text-[10px] font-bold text-[hsl(var(--foreground))]",
                                                    isWeekend(d) && "bg-[hsl(var(--muted))]/60",
                                                    isToday(d) && "text-[hsl(var(--brand))]"
                                                )}
                                            >
                                                <span className="block font-semibold text-[hsl(215_20%_40%)]">{dow}</span>
                                                <span className={cn("block", isToday(d) && "font-black")}>{Number(dd)}</span>
                                            </th>
                                        );
                                    })}
                                </tr>
                            </thead>

                            <tbody>
                                {visibleEmployees.map(person => (
                                    <tr key={person.id} className="border-b border-[hsl(var(--border))] last:border-0">
                                        <th
                                            scope="row"
                                            title={person.name}
                                            className="sticky left-0 z-10 w-32 max-w-32 bg-[hsl(var(--card))] px-3 py-2 text-left text-xs font-semibold text-[hsl(var(--foreground))] sm:w-44 sm:max-w-44"
                                        >
                                            <span className="flex items-center gap-2">
                                                <span
                                                    aria-hidden="true"
                                                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[hsl(var(--brand-light))] text-[10px] font-bold text-[hsl(var(--brand))]"
                                                >
                                                    {person.name.split(" ").map(p => p[0] ?? "").join("").slice(0, 2).toUpperCase() || "??"}
                                                </span>
                                                <span className="truncate">{person.name}</span>
                                            </span>
                                        </th>

                                        {dates.map(d => {
                                            const cell = byCell.get(`${person.id}|${d}`) ?? [];

                                            if (cell.length === 0) {
                                                return (
                                                    <td
                                                        key={d}
                                                        className={cn("px-1 py-1.5", isWeekend(d) && "bg-[hsl(var(--muted))]/30")}
                                                    >
                                                        <span className="block text-center text-[10px] text-[hsl(var(--muted-foreground))]/40">·</span>
                                                    </td>
                                                );
                                            }

                                            return (
                                                <td
                                                    key={d}
                                                    className={cn("px-1 py-1.5 align-top", isWeekend(d) && "bg-[hsl(var(--muted))]/30")}
                                                >
                                                    <div className="flex flex-col gap-0.5">
                                                        {cell.map(item => {
                                                            const Icon = TYPE_META[item.type].icon;
                                                            return (
                                                                <button
                                                                    key={`${item.type}-${item.id}`}
                                                                    onClick={() => onSelect(item)}
                                                                    title={`${item.employeeName} · ${item.title} · ${item.status}`}
                                                                    // The icon names the TYPE and the tint
                                                                    // names the STATE, so neither meaning
                                                                    // rests on colour alone — and the
                                                                    // tooltip and aria-label spell both out.
                                                                    aria-label={`${TYPE_META[item.type].label}: ${item.title} for ${item.employeeName}, ${item.status}. Open to decide.`}
                                                                    className={cn(
                                                                        "flex w-full items-center justify-center rounded-md border px-0.5 py-1 transition-transform active:scale-95",
                                                                        chipClass(item)
                                                                    )}
                                                                >
                                                                    <Icon size={12} aria-hidden="true" />
                                                                </button>
                                                            );
                                                        })}
                                                    </div>
                                                </td>
                                            );
                                        })}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>

            {/* Desktop Legend: kept at bottom on big screens */}
            <div className="hidden sm:flex flex-wrap items-center gap-x-4 gap-y-2 text-[11px] text-[hsl(215_20%_40%)]">
                {(Object.keys(TYPE_META) as Array<keyof typeof TYPE_META>).map(type => {
                    const Icon = TYPE_META[type].icon;
                    return (
                        <span key={type} className="flex items-center gap-1.5">
                            <Icon size={12} aria-hidden="true" />
                            {TYPE_META[type].label}
                        </span>
                    );
                })}
                <span aria-hidden="true" className="h-3 w-px bg-[hsl(var(--border))]" />
                {(["pending", "approved", "rejected"] as const).map(s => (
                    <span key={s} className="flex items-center gap-1.5">
                        <span className={cn("h-3 w-3 rounded border", STATUS_CHIP[s])} aria-hidden="true" />
                        <span className="capitalize">{s}</span>
                    </span>
                ))}
            </div>
        </div>
    );
}
