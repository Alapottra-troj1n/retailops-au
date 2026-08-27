"use client";

import React from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui";
import { cn } from "@/lib/utils";
import {
    generateDateRange,
    getRangeLabel,
    getStartOfWeek,
    isToday,
    isWeekend,
    shiftAnchor,
    PERIOD_LABELS,
    type CalendarPeriod,
} from "@/lib/calendar-period";
import { VISITOR_TYPES, VISITOR_TYPE_LABELS } from "@/lib/visitor-utils";
import { VisitorType } from "@/types/database";

/**
 * The visitor register as a calendar — a row per visitor type, a column per day.
 *
 * Same shape as the attendance and sales calendars: a sticky left column naming
 * the thing being counted, dates across the top with today marked and weekends
 * dimmed, and a pinned total row. Someone who can read one of those can read
 * this without being taught.
 *
 * It answers a question the register cannot: WHEN do people come. A list sorted
 * by arrival tells you who was here; laid out as a grid, the delivery run every
 * Tuesday and the fortnight with no contractor at all are visible at a glance.
 *
 * Counts only, never names. The cells are deliberately not a summary of who
 * visited — a register row carries a phone number, and this view exists to be
 * looked at across a room. Clicking a day takes you to that day in the list,
 * which is where the detail belongs.
 *
 * Owns its own period and anchor because the list's From/To is a free range and
 * a calendar needs whole weeks or months. Picking a day here hands a concrete
 * date back to the list, so the two never show contradictory windows.
 */

const PERIODS: CalendarPeriod[] = ["week", "fortnight", "month"];

/** A visit reduced to what a calendar cell needs. */
export interface VisitorCalendarEntry {
    visit_date: string;
    visitor_type: VisitorType;
}

interface VisitorCalendarProps {
    entries: VisitorCalendarEntry[];
    loading?: boolean;
    anchor: Date;
    onAnchorChange: (next: Date) => void;
    period: CalendarPeriod;
    onPeriodChange: (next: CalendarPeriod) => void;
    /** Jump the list to one day. */
    onSelectDate: (dateKey: string) => void;
}

/** Solid, so rows cannot scroll through the pinned header or first column. */
const STUCK = "bg-[hsl(var(--muted))]";

export function VisitorCalendar({
    entries,
    loading,
    anchor,
    onAnchorChange,
    period,
    onPeriodChange,
    onSelectDate,
}: VisitorCalendarProps) {
    const dates = React.useMemo(() => generateDateRange(anchor, period), [anchor, period]);

    /**
     * `type|date` -> how many. Built once per render: a month of six types is
     * 186 cells, and filtering the entry list inside each one turns a cheap
     * render into a visibly slow one.
     */
    const counts = React.useMemo(() => {
        const map = new Map<string, number>();
        for (const entry of entries) {
            const key = `${entry.visitor_type}|${entry.visit_date}`;
            map.set(key, (map.get(key) ?? 0) + 1);
        }
        return map;
    }, [entries]);

    const dayTotals = React.useMemo(() => {
        const map = new Map<string, number>();
        for (const entry of entries) {
            map.set(entry.visit_date, (map.get(entry.visit_date) ?? 0) + 1);
        }
        return map;
    }, [entries]);

    // Only the types that actually appear, plus nothing. Showing all six
    // regardless would leave a venue that never books an auditor staring at a
    // permanently empty row.
    const rows = React.useMemo(() => {
        const seen = new Set(entries.map((e) => e.visitor_type));
        return VISITOR_TYPES.filter((t) => seen.has(t));
    }, [entries]);

    const rangeLabel = getRangeLabel(dates);
    const cell = "border-b border-r border-[hsl(var(--border))] px-2 py-2 text-center last:border-r-0";

    return (
        <div className="space-y-4">
            {/* Period controls */}
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="inline-flex rounded-lg border border-[hsl(var(--border))] p-1">
                    {PERIODS.map((option) => (
                        <button
                            key={option}
                            onClick={() => onPeriodChange(option)}
                            aria-pressed={period === option}
                            className={cn(
                                "rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
                                period === option
                                    ? "bg-[hsl(var(--brand))] text-white shadow-sm"
                                    : "text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--muted))]",
                            )}
                        >
                            {PERIOD_LABELS[option]}
                        </button>
                    ))}
                </div>

                <div className="flex items-center gap-2">
                    <Button
                        variant="outline"
                        size="icon"
                        aria-label={`Previous ${period}`}
                        onClick={() => onAnchorChange(shiftAnchor(anchor, period, -1))}
                    >
                        <ChevronLeft size={16} />
                    </Button>
                    <span className="min-w-48 text-center text-sm font-medium">{rangeLabel}</span>
                    <Button
                        variant="outline"
                        size="icon"
                        aria-label={`Next ${period}`}
                        onClick={() => onAnchorChange(shiftAnchor(anchor, period, 1))}
                    >
                        <ChevronRight size={16} />
                    </Button>
                    <Button variant="ghost" onClick={() => onAnchorChange(getStartOfWeek(new Date()))}>
                        Today
                    </Button>
                </div>
            </div>

            <div className="rounded-lg border border-[hsl(var(--border))]">
                {loading ? (
                    <p className="py-12 text-center text-sm text-[hsl(var(--muted-foreground))]">
                        Loading visitors…
                    </p>
                ) : rows.length === 0 ? (
                    <p className="py-12 text-center text-sm text-[hsl(var(--muted-foreground))]">
                        No visitors in this {period}.
                    </p>
                ) : (
                    // Scrolls in both directions inside this box: a month is 31
                    // columns wide, and the page body must never scroll sideways.
                    <div className="max-h-[60vh] overflow-auto">
                        <table className="w-full border-separate border-spacing-0 text-sm">
                            <thead>
                                <tr>
                                    <th
                                        scope="col"
                                        className={cn(
                                            // Pinned on BOTH axes, so it must sit above
                                            // the header row (20) and first column (10).
                                            "sticky left-0 top-0 z-30 min-w-36 border-b border-r border-[hsl(var(--border))] px-4 py-3 text-left text-xs font-bold uppercase tracking-wider text-[hsl(var(--muted-foreground))]",
                                            STUCK,
                                        )}
                                    >
                                        Type
                                    </th>
                                    {dates.map((dateKey) => {
                                        const [, , d] = dateKey.split("-").map(Number);
                                        const [y, m] = dateKey.split("-").map(Number);
                                        const weekday = new Date(y, m - 1, d).toLocaleDateString("en-AU", {
                                            weekday: "short",
                                        });
                                        const today = isToday(dateKey);
                                        const weekend = isWeekend(dateKey);

                                        return (
                                            <th
                                                key={dateKey}
                                                scope="col"
                                                className={cn(
                                                    "sticky top-0 z-20 min-w-16 border-b border-r border-[hsl(var(--border))] px-1 py-2 text-center last:border-r-0",
                                                    STUCK,
                                                    today && "bg-[hsl(var(--brand))]/10",
                                                )}
                                            >
                                                <button
                                                    onClick={() => onSelectDate(dateKey)}
                                                    title={`Show ${dateKey} in the register`}
                                                    className="flex w-full flex-col items-center gap-0.5"
                                                >
                                                    <span
                                                        className={cn(
                                                            "text-[10px] font-bold uppercase tracking-wider",
                                                            today
                                                                ? "text-[hsl(var(--brand))]"
                                                                : weekend
                                                                    ? "text-[hsl(var(--muted-foreground))]/50"
                                                                    : "text-[hsl(var(--muted-foreground))]",
                                                        )}
                                                    >
                                                        {weekday}
                                                    </span>
                                                    <span
                                                        className={cn(
                                                            "text-sm font-bold",
                                                            today
                                                                ? "flex h-7 w-7 items-center justify-center rounded-full bg-[hsl(var(--brand))] text-white"
                                                                : weekend
                                                                    ? "text-[hsl(var(--muted-foreground))]/60"
                                                                    : "text-[hsl(var(--foreground))]",
                                                        )}
                                                    >
                                                        {d}
                                                    </span>
                                                </button>
                                            </th>
                                        );
                                    })}
                                </tr>
                            </thead>

                            <tbody>
                                {rows.map((type) => (
                                    <tr key={type} className="hover:bg-[hsl(var(--muted))]/10">
                                        <th
                                            scope="row"
                                            className="sticky left-0 z-10 border-b border-r border-[hsl(var(--border))] bg-[hsl(var(--card))] px-4 py-2.5 text-left font-medium"
                                        >
                                            <span className="block truncate">
                                                {VISITOR_TYPE_LABELS[type]}
                                            </span>
                                        </th>

                                        {dates.map((dateKey) => {
                                            const count = counts.get(`${type}|${dateKey}`) ?? 0;
                                            const weekend = isWeekend(dateKey);
                                            const today = isToday(dateKey);

                                            return (
                                                <td
                                                    key={dateKey}
                                                    className={cn(
                                                        cell,
                                                        today && "bg-[hsl(var(--brand))]/5",
                                                        weekend && !today && "bg-[hsl(var(--muted))]/20",
                                                    )}
                                                >
                                                    {count > 0 ? (
                                                        <button
                                                            onClick={() => onSelectDate(dateKey)}
                                                            title={`${count} ${VISITOR_TYPE_LABELS[type]} on ${dateKey}`}
                                                            className="mx-auto flex h-8 w-8 items-center justify-center rounded-full bg-[hsl(var(--brand-light))] text-sm font-bold text-[hsl(var(--brand))] transition-transform hover:scale-110"
                                                        >
                                                            {count}
                                                        </button>
                                                    ) : (
                                                        // A dash, not a nought. A day with no
                                                        // contractor and a day nobody recorded
                                                        // look the same in a register, and
                                                        // printing 0 claims a certainty the
                                                        // data does not have.
                                                        <span className="text-[hsl(var(--muted-foreground))]/30">
                                                            —
                                                        </span>
                                                    )}
                                                </td>
                                            );
                                        })}
                                    </tr>
                                ))}
                            </tbody>

                            <tfoot>
                                <tr>
                                    <th
                                        scope="row"
                                        className={cn(
                                            "sticky bottom-0 left-0 z-30 border-r border-t border-[hsl(var(--border))] px-4 py-3 text-left text-xs font-bold uppercase tracking-wider text-[hsl(var(--muted-foreground))]",
                                            STUCK,
                                        )}
                                    >
                                        Total
                                    </th>
                                    {dates.map((dateKey) => {
                                        const total = dayTotals.get(dateKey) ?? 0;
                                        return (
                                            <td
                                                key={dateKey}
                                                className={cn(
                                                    "sticky bottom-0 z-20 border-r border-t border-[hsl(var(--border))] px-1 py-3 text-center text-sm font-bold tabular-nums last:border-r-0",
                                                    STUCK,
                                                )}
                                            >
                                                {total > 0 ? (
                                                    total
                                                ) : (
                                                    <span className="font-normal text-[hsl(var(--muted-foreground))]/30">
                                                        —
                                                    </span>
                                                )}
                                            </td>
                                        );
                                    })}
                                </tr>
                            </tfoot>
                        </table>
                    </div>
                )}
            </div>
        </div>
    );
}
