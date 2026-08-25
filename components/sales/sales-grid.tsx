"use client";

import React from "react";
import { Plus, AlertTriangle } from "lucide-react";
import { formatCurrency, cn } from "@/lib/utils";
import type { PeriodSales } from "@/lib/sales-engine";

/**
 * The sales grid, for a day, a week or a month.
 *
 * Reproduces the store's spreadsheet — a row per day, a column per clerk, then
 * the daily total — with these deliberate departures:
 *
 *  1. Each clerk shows CASH AND CARD, not cash alone. The spreadsheet had one
 *     Card Sales column for the whole day, but the shift form records card
 *     against a clerk like everything else, so a single column would throw away
 *     detail the owner has already typed and leave "whose card sales were
 *     those?" unanswerable.
 *
 *  2. Columns are DISCOVERED from whoever actually traded, not fixed at
 *     "Clerk 1 / Clerk 2 / Clerk 1 and 2". The fixed version only works while
 *     the store has exactly two clerks and forces a third to be folded into
 *     someone else's total.
 *
 *  3. Period totals are a footer ROW rather than the sheet's merged cells,
 *     which do not survive sorting or CSV export. Its numbers come from
 *     `PeriodSales.by_clerk`, computed by the engine — the grid does no
 *     arithmetic of its own, so what is displayed and what is exported cannot
 *     disagree.
 *
 *  4. The table scrolls INSIDE itself, with the header and totals pinned. A
 *     month is 31 rows; letting the page scroll instead would push the totals
 *     off-screen and take the column headings with them, so by row 20 you are
 *     reading unlabelled numbers.
 *
 * A day with no shifts offers "Add shift" rather than showing zeros: a real
 * zero-trade day and a day nobody has entered are different facts.
 */

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Weekday and date from calendar parts — never via `new Date(key)`, which shifts. */
function dayLabel(dateKey: string): string {
    const [y, m, d] = dateKey.split("-").map(Number);
    const weekday = WEEKDAYS[new Date(y, m - 1, d).getDay()];
    return `${weekday} ${d}/${m}`;
}

interface SalesGridProps {
    summary: PeriodSales;
    /** Opens the add-shift form for that date. */
    onOpenDay: (tradingDate: string) => void;
}

/**
 * Solid, not translucent. A sticky header over `bg-muted/40` lets the rows
 * scroll through it and become unreadable.
 */
const STUCK = "bg-[hsl(var(--muted))]";

export function SalesGrid({ summary, onOpenDay }: SalesGridProps) {
    const columns = summary.clerk_columns;
    const hasVariance = Math.abs(summary.cash_variance) > 0.005;

    // A single day needs no total row restating the one row above it.
    const showFooter = summary.days.length > 1;

    // Date + (cash, card) per clerk + total.
    const spanAcross = 1 + columns.length * 2 + 1;

    return (
        <div className="rounded-lg border border-border">
            {/* Scrolls in BOTH directions inside this box: vertically because a
                month is long, horizontally because several clerks are wide. The
                page body never scrolls sideways. */}
            <div className="max-h-[60vh] overflow-auto">
                <table className="w-full min-w-160 border-separate border-spacing-0 text-sm">
                    <thead>
                        <tr className="text-left">
                            <th
                                scope="col"
                                className={cn("sticky top-0 z-20 border-b border-border px-4 py-3 font-medium", STUCK)}
                            >
                                Date
                            </th>
                            {columns.map((column) => (
                                <React.Fragment key={column.bucket_key}>
                                    <th
                                        scope="col"
                                        className={cn(
                                            "sticky top-0 z-20 border-b border-l border-border px-4 py-3 text-right font-medium",
                                            STUCK,
                                        )}
                                    >
                                        <span className="block truncate text-xs font-normal text-muted-foreground">
                                            {column.label}
                                        </span>
                                        Cash
                                    </th>
                                    <th
                                        scope="col"
                                        className={cn(
                                            "sticky top-0 z-20 border-b border-border px-4 py-3 text-right font-medium",
                                            STUCK,
                                        )}
                                    >
                                        <span className="block truncate text-xs font-normal text-muted-foreground">
                                            {column.label}
                                        </span>
                                        Card
                                    </th>
                                </React.Fragment>
                            ))}
                            <th
                                scope="col"
                                className={cn(
                                    "sticky top-0 z-20 border-b border-l border-border px-4 py-3 text-right align-bottom font-medium",
                                    STUCK,
                                )}
                            >
                                <span className="block text-xs font-normal text-transparent">.</span>
                                Total
                            </th>
                        </tr>
                    </thead>

                    <tbody>
                        {summary.days.map((day) => {
                            const empty = day.shift_count === 0;

                            return (
                                <tr
                                    key={day.trading_date}
                                    onClick={() => onOpenDay(day.trading_date)}
                                    tabIndex={0}
                                    role="button"
                                    aria-label={`Shifts for ${day.trading_date}`}
                                    onKeyDown={(e) => {
                                        if (e.key === "Enter" || e.key === " ") {
                                            e.preventDefault();
                                            onOpenDay(day.trading_date);
                                        }
                                    }}
                                    className={cn(
                                        "cursor-pointer hover:bg-muted/50 focus:bg-muted/50 focus:outline-none",
                                        empty && "text-muted-foreground",
                                    )}
                                >
                                    <th
                                        scope="row"
                                        className="border-b border-border px-4 py-3 text-left font-normal whitespace-nowrap"
                                    >
                                        {dayLabel(day.trading_date)}
                                    </th>

                                    {empty ? (
                                        <td
                                            colSpan={spanAcross - 1}
                                            className="border-b border-border px-4 py-3 text-right"
                                        >
                                            <span className="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
                                                <Plus size={14} /> Add shift
                                            </span>
                                        </td>
                                    ) : (
                                        <>
                                            {columns.map((column) => {
                                                const clerk = day.by_clerk.find((c) => c.bucket_key === column.bucket_key);
                                                return (
                                                    <React.Fragment key={column.bucket_key}>
                                                        <td className="border-b border-l border-border px-4 py-3 text-right tabular-nums">
                                                            {clerk ? formatCurrency(clerk.cash_sales) : "—"}
                                                        </td>
                                                        <td className="border-b border-border px-4 py-3 text-right tabular-nums">
                                                            {clerk ? formatCurrency(clerk.card_sales) : "—"}
                                                        </td>
                                                    </React.Fragment>
                                                );
                                            })}
                                            <td className="border-b border-l border-border px-4 py-3 text-right font-medium tabular-nums">
                                                {formatCurrency(day.total_sales)}
                                            </td>
                                        </>
                                    )}
                                </tr>
                            );
                        })}
                    </tbody>

                    {showFooter && (
                        <tfoot>
                            <tr className="font-medium">
                                <th
                                    scope="row"
                                    className={cn(
                                        "sticky bottom-0 z-20 border-t-2 border-border px-4 py-3 text-left whitespace-nowrap",
                                        STUCK,
                                    )}
                                >
                                    {summary.period === "month" ? "Month total" : "Week total"}
                                </th>
                                {columns.map((column) => {
                                    const clerk = summary.by_clerk.find((c) => c.bucket_key === column.bucket_key);
                                    return (
                                        <React.Fragment key={column.bucket_key}>
                                            <td className={cn("sticky bottom-0 z-20 border-t-2 border-l border-border px-4 py-3 text-right tabular-nums", STUCK)}>
                                                {formatCurrency(clerk?.cash_sales ?? 0)}
                                            </td>
                                            <td className={cn("sticky bottom-0 z-20 border-t-2 border-border px-4 py-3 text-right tabular-nums", STUCK)}>
                                                {formatCurrency(clerk?.card_sales ?? 0)}
                                            </td>
                                        </React.Fragment>
                                    );
                                })}
                                <td className={cn("sticky bottom-0 z-20 border-t-2 border-l border-border px-4 py-3 text-right tabular-nums", STUCK)}>
                                    {formatCurrency(summary.total_sales)}
                                </td>
                            </tr>
                        </tfoot>
                    )}
                </table>
            </div>

            {/* The spreadsheet's own bottom-line columns, outside the scroll box
                so they stay visible however far down the month you are. */}
            <dl className="flex flex-wrap gap-x-8 gap-y-2 border-t border-border px-4 py-3 text-sm">
                <div className="flex gap-2">
                    <dt className="text-muted-foreground">Cash sales</dt>
                    <dd className="font-medium tabular-nums">{formatCurrency(summary.cash_sales)}</dd>
                </div>
                <div className="flex gap-2">
                    <dt className="text-muted-foreground">Card sales</dt>
                    <dd className="font-medium tabular-nums">{formatCurrency(summary.card_sales)}</dd>
                </div>
                <div className="flex gap-2">
                    <dt className="text-muted-foreground">Total sales</dt>
                    <dd className="font-medium tabular-nums">{formatCurrency(summary.total_sales)}</dd>
                </div>
            </dl>

            {hasVariance && (
                <div className="flex items-start gap-2.5 border-t border-border px-4 py-3 text-sm">
                    <AlertTriangle size={16} className="mt-0.5 shrink-0 text-amber-600 dark:text-amber-400" />
                    <span>
                        Drawers were{" "}
                        <span className="font-medium tabular-nums">
                            {formatCurrency(Math.abs(summary.cash_variance))}
                        </span>{" "}
                        {summary.cash_variance < 0 ? "short" : "over"} across this{" "}
                        {summary.period === "day" ? "day" : summary.period}.
                    </span>
                </div>
            )}
        </div>
    );
}

/**
 * CSV of the same grid.
 *
 * Every cell is quoted and embedded quotes doubled — the escaping version of
 * the two export implementations already in this repo. Totals come from the
 * engine, so the export cannot drift from what is on screen.
 */
export function summaryToCsv(summary: PeriodSales): string {
    const header = [
        "Date",
        ...summary.clerk_columns.flatMap((c) => [`${c.label} cash`, `${c.label} card`]),
        "Cash Sales",
        "Card Sales",
        "Total Sales",
    ];

    // Days with no shifts are DROPPED here, unlike on screen where a blank row
    // is a meaningful "add a shift for this day" affordance. In a file it is
    // just noise: exporting a week gave six rows of zeros around one real one,
    // and a month gave nearly thirty.
    const rows = summary.days
        .filter((day) => day.shift_count > 0)
        .map((day) => [
        day.trading_date,
        ...summary.clerk_columns.flatMap((column) => {
            const clerk = day.by_clerk.find((c) => c.bucket_key === column.bucket_key);
            return [(clerk?.cash_sales ?? 0).toFixed(2), (clerk?.card_sales ?? 0).toFixed(2)];
        }),
        day.cash_sales.toFixed(2),
        day.card_sales.toFixed(2),
        day.total_sales.toFixed(2),
    ]);

    const footer = [
        "Total",
        ...summary.clerk_columns.flatMap((column) => {
            const clerk = summary.by_clerk.find((c) => c.bucket_key === column.bucket_key);
            return [(clerk?.cash_sales ?? 0).toFixed(2), (clerk?.card_sales ?? 0).toFixed(2)];
        }),
        summary.cash_sales.toFixed(2),
        summary.card_sales.toFixed(2),
        summary.total_sales.toFixed(2),
    ];

    return [header, ...rows, footer]
        .map((row) => row.map((cell) => `"${String(cell ?? "").replace(/"/g, '""')}"`).join(","))
        .join("\n");
}

export function downloadSummaryCsv(summary: PeriodSales) {
    const blob = new Blob([summaryToCsv(summary)], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `sales_${summary.period}_${summary.start_date}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
}
