"use client";

import React from "react";
import { Plus } from "lucide-react";
import { formatCurrency, cn } from "@/lib/utils";
import { toDateKey } from "@/lib/calendar-period";
import type { PeriodSales } from "@/lib/sales-engine";

/**
 * Sales as a calendar — a row per clerk, a column per date.
 *
 * The same shape as the attendance calendar (components/attendance/attendance-
 * calendar.tsx): a sticky left column naming who, dates running across the top
 * with today marked and weekends dimmed, and one cell per intersection. Someone
 * who has read the roster or attendance calendar already knows how to read this
 * one, which is the whole reason for matching it rather than inventing a third
 * layout.
 *
 * It is the TRANSPOSE of SalesGrid, and that is the point of having both. The
 * grid lists days down the page and answers "what did each day take"; this
 * turns the period sideways so a clerk is a line you can follow, and answers
 * "who traded when, and where are the gaps". Same numbers, same source.
 *
 * Takes `PeriodSales` and nothing else — no period of its own, no fetching. The
 * page's existing day/week/month tabs and prev/next already decide the window,
 * and giving the calendar a second set would let the two disagree about which
 * dates are on screen.
 */

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/**
 * Weekday from the calendar parts, never `new Date("2026-08-24")` — that parses
 * as UTC midnight and lands on the previous day for anyone behind it, which in
 * Australia is every user.
 */
function parts(dateKey: string): { day: number; weekday: string; isWeekend: boolean } {
    const [y, m, d] = dateKey.split("-").map(Number);
    const dow = new Date(y, m - 1, d).getDay();
    return { day: d, weekday: WEEKDAYS[dow], isWeekend: dow === 0 || dow === 6 };
}

/** Solid, so rows cannot scroll through the pinned header or first column. */
const STUCK = "bg-[hsl(var(--muted))]";

interface SalesCalendarProps {
    summary: PeriodSales;
    /** Opens the day's sales form — same handler the grid uses. */
    onOpenDay: (tradingDate: string) => void;
}

export function SalesCalendar({ summary, onOpenDay }: SalesCalendarProps) {
    const todayStr = React.useMemo(() => toDateKey(new Date()), []);
    const clerks = summary.clerk_columns;

    /**
     * `bucket_key|date` -> that clerk's takings that day.
     *
     * Built once per render rather than scanning `day.by_clerk` inside every
     * cell: a month of five clerks is 155 cells, and a linear find in each turns
     * a cheap render into a visibly slow one.
     */
    const cells = React.useMemo(() => {
        const map = new Map<string, { cash: number; card: number; total: number }>();
        for (const day of summary.days) {
            for (const clerk of day.by_clerk) {
                map.set(`${clerk.bucket_key}|${day.trading_date}`, {
                    cash: clerk.cash_sales,
                    card: clerk.card_sales,
                    total: clerk.total_sales,
                });
            }
        }
        return map;
    }, [summary.days]);

    if (clerks.length === 0) return null;

    return (
        <div className="rounded-lg border border-border">
            {/* Scrolls in both directions inside this box: a month is 31 columns
                wide, and the page body must never scroll sideways. */}
            <div className="max-h-[60vh] overflow-auto">
                <table className="w-full border-separate border-spacing-0 text-sm">
                    <thead>
                        <tr>
                            <th
                                scope="col"
                                className={cn(
                                    // z-30: this one cell is pinned on BOTH axes, so
                                    // it has to sit above the header row (20) and the
                                    // first column (10) it belongs to.
                                    "sticky left-0 top-0 z-30 min-w-40 border-b border-r border-border px-4 py-3 text-left text-xs font-bold uppercase tracking-wider text-muted-foreground",
                                    STUCK,
                                )}
                            >
                                Clerk
                            </th>

                            {summary.days.map((day) => {
                                const { day: dayNum, weekday, isWeekend } = parts(day.trading_date);
                                const isToday = day.trading_date === todayStr;

                                return (
                                    <th
                                        key={day.trading_date}
                                        scope="col"
                                        className={cn(
                                            "sticky top-0 z-20 min-w-24 border-b border-r border-border px-2 py-2 text-center last:border-r-0",
                                            STUCK,
                                            isToday && "bg-[hsl(var(--brand))]/10",
                                        )}
                                    >
                                        <div className="flex flex-col items-center gap-0.5">
                                            <span
                                                className={cn(
                                                    "text-[10px] font-bold uppercase tracking-wider",
                                                    isToday
                                                        ? "text-[hsl(var(--brand))]"
                                                        : isWeekend
                                                            ? "text-muted-foreground/50"
                                                            : "text-muted-foreground",
                                                )}
                                            >
                                                {weekday}
                                            </span>
                                            <span
                                                className={cn(
                                                    "text-sm font-bold",
                                                    isToday
                                                        ? "flex h-7 w-7 items-center justify-center rounded-full bg-[hsl(var(--brand))] text-white"
                                                        : isWeekend
                                                            ? "text-muted-foreground/60"
                                                            : "text-foreground",
                                                )}
                                            >
                                                {dayNum}
                                            </span>
                                        </div>
                                    </th>
                                );
                            })}
                        </tr>
                    </thead>

                    <tbody>
                        {clerks.map((clerk) => (
                            <tr key={clerk.bucket_key} className="hover:bg-muted/10">
                                <th
                                    scope="row"
                                    className="sticky left-0 z-10 border-b border-r border-border bg-[hsl(var(--card))] px-4 py-2.5 text-left font-medium"
                                >
                                    <span className="block truncate">{clerk.label}</span>
                                </th>

                                {summary.days.map((day) => {
                                    const cellData = cells.get(`${clerk.bucket_key}|${day.trading_date}`);
                                    const { isWeekend } = parts(day.trading_date);
                                    const isToday = day.trading_date === todayStr;

                                    return (
                                        <td
                                            key={day.trading_date}
                                            className={cn(
                                                "border-b border-r border-border px-2 py-2 text-center align-middle last:border-r-0",
                                                isToday && "bg-[hsl(var(--brand))]/5",
                                                isWeekend && !isToday && "bg-muted/20",
                                            )}
                                        >
                                            {cellData ? (
                                                <button
                                                    onClick={() => onOpenDay(day.trading_date)}
                                                    className="w-full rounded-md px-1 py-1 transition-colors hover:bg-[hsl(var(--brand-light))]"
                                                    title={`${clerk.label} · ${day.trading_date} — cash ${formatCurrency(cellData.cash)}, card ${formatCurrency(cellData.card)}`}
                                                >
                                                    <span className="block text-sm font-semibold tabular-nums">
                                                        {formatCurrency(cellData.total)}
                                                    </span>
                                                    <span className="block text-[10px] tabular-nums text-muted-foreground">
                                                        {formatCurrency(cellData.cash)} ·{" "}
                                                        {formatCurrency(cellData.card)}
                                                    </span>
                                                </button>
                                            ) : (
                                                // An em dash, not a zero. A clerk who did
                                                // not trade and a clerk who took nothing
                                                // are different facts, and the grid makes
                                                // the same distinction.
                                                <button
                                                    onClick={() => onOpenDay(day.trading_date)}
                                                    aria-label={`Add sales for ${day.trading_date}`}
                                                    className="group/add w-full rounded-md px-1 py-2 text-muted-foreground/40 transition-colors hover:bg-[hsl(var(--brand-light))] hover:text-[hsl(var(--brand))]"
                                                >
                                                    <span className="group-hover/add:hidden">—</span>
                                                    <Plus size={14} className="mx-auto hidden group-hover/add:block" />
                                                </button>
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
                                    "sticky bottom-0 left-0 z-30 border-r border-t border-border px-4 py-3 text-left text-xs font-bold uppercase tracking-wider text-muted-foreground",
                                    STUCK,
                                )}
                            >
                                Day total
                            </th>
                            {summary.days.map((day) => (
                                <td
                                    key={day.trading_date}
                                    className={cn(
                                        "sticky bottom-0 z-20 border-r border-t border-border px-2 py-3 text-center text-sm font-bold tabular-nums last:border-r-0",
                                        STUCK,
                                    )}
                                >
                                    {day.total_sales > 0 ? (
                                        formatCurrency(day.total_sales)
                                    ) : (
                                        <span className="font-normal text-muted-foreground/40">—</span>
                                    )}
                                </td>
                            ))}
                        </tr>
                    </tfoot>
                </table>
            </div>
        </div>
    );
}
