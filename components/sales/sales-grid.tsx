"use client";

import React from "react";
import { Pencil, Plus, Trash2, AlertTriangle, Clock, Eye } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatCurrency, cn } from "@/lib/utils";
import { formatTradingDate, weekdayShort, tradingDateSentence } from "@/lib/calendar-period";
import type { PeriodSales } from "@/lib/sales-engine";
import type { ShiftRecord } from "./shift-form-panel";
import type { ApprovalEntry } from "./sales-approvals";
import { WaitingEntry } from "./waiting-entry";
import { SalesDaySheet, dayPhotos } from "./sales-day-sheet";

/**
 * The sales grid, for a week, a fortnight or a month.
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
 *  5. EVERY ROW IS EDITABLE HERE. Correcting an entry used to mean scrolling
 *     past this grid to a second table that listed the same days again — you
 *     spotted the typo in one place and fixed it in another. A day now carries
 *     its own Edit and Delete.
 *
 *     Edit and Delete both act on the DAY. Edit opens every clerk recorded on
 *     it in one form (change a figure, remove a clerk, add another), so the
 *     old expand-the-row-to-reach-each-clerk step is gone: it made a two-clerk
 *     day cost two clicks more than a one-clerk day for the same correction.
 *
 * A day with no shifts offers "Add sales" rather than showing zeros: a real
 * zero-trade day and a day nobody has entered are different facts.
 */

/** What the footer row is called, per window. */
const TOTAL_LABELS: Record<PeriodSales["period"], string> = {
    week: "Week total",
    fortnight: "Fortnight total",
    month: "Month total",
};

interface SalesGridProps {
    summary: PeriodSales;
    /** The records behind each trading date — see use-sales-records.ts. */
    recordsByDate: Map<string, ShiftRecord[]>;
    /**
     * Opens the add-sales form for a date with nothing on it.
     *
     * Omitted when the viewer may not add or change records -- see the note in
     * sales-page.tsx. The controls that call these are rendered only when the
     * matching handler is present, so permission is expressed by what this
     * component is given rather than by a flag it has to interpret.
     */
    onAdd?: (tradingDate: string) => void;
    /**
     * Opens a recorded day for correction, with every clerk on it as a row.
     *
     * The DAY, not a record: the pencil sits on a day, so handing the dialog one
     * of that day's clerks made it highlight and select a figure nobody chose.
     * Omitted for a read-only viewer.
     */
    onEditDay?: (tradingDate: string) => void;
    /** Asks the page to confirm removing these records. Omitted without delete. */
    onDelete?: (records: ShiftRecord[]) => void;
    /**
     * Staff entries not in the totals yet (waiting, or sent back), by date.
     * Each sits under its own day with Approve / Send back (owner only).
     */
    waitingByDate?: Map<string, ApprovalEntry[]>;
}

/**
 * Solid, not translucent. A sticky header over `bg-muted/40` lets the rows
 * scroll through it and become unreadable.
 */
const STUCK = "bg-[hsl(var(--muted))]";

export function SalesGrid({ summary, recordsByDate, onAdd, onEditDay, onDelete, waitingByDate }: SalesGridProps) {
    const columns = summary.clerk_columns;
    const hasVariance = Math.abs(summary.cash_variance) > 0.005;

    // Date + (cash, card) per clerk + total + actions.
    const spanAcross = 1 + columns.length * 2 + 2;

    /** The day whose full details (every clerk, every receipt photo) are open. */
    const [detailsDate, setDetailsDate] = React.useState<string | null>(null);

    return (
        <>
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
                            <th
                                scope="col"
                                className={cn(
                                    "sticky top-0 z-20 w-24 border-b border-l border-border px-4 py-3 align-bottom font-medium",
                                    STUCK,
                                )}
                            >
                                <span className="sr-only">Actions</span>
                            </th>
                        </tr>
                    </thead>

                    <tbody>
                        {summary.days.map((day) => {
                            const records = recordsByDate.get(day.trading_date) ?? [];
                            const waiting = waitingByDate?.get(day.trading_date) ?? [];
                            const empty = day.shift_count === 0 || records.length === 0;
                            // Only staff entries waiting: not an empty day to add to.
                            const onlyWaiting = empty && waiting.length > 0;
                            const addable = empty && !onlyWaiting && !!onAdd;

                            return (
                                <React.Fragment key={day.trading_date}>
                                    <tr
                                        className={cn(
                                            "hover:bg-muted/50",
                                            addable && "cursor-pointer text-muted-foreground",
                                        )}
                                        // Only the empty row is click-to-add. A row
                                        // with figures on it has Edit and Delete of
                                        // its own, and a whole-row click there would
                                        // be ambiguous about which it meant.
                                        // Without onAdd the empty row is not a
                                        // button at all: keeping the role and the
                                        // tab stop would announce an action to a
                                        // screen reader that does nothing.
                                        onClick={addable ? () => onAdd!(day.trading_date) : undefined}
                                        tabIndex={addable ? 0 : undefined}
                                        role={addable ? "button" : undefined}
                                        aria-label={addable ? `Add sales for ${tradingDateSentence(day.trading_date)}` : undefined}
                                        onKeyDown={
                                            addable
                                                ? (e) => {
                                                      if (e.key === "Enter" || e.key === " ") {
                                                          e.preventDefault();
                                                          onAdd!(day.trading_date);
                                                      }
                                                  }
                                                : undefined
                                        }
                                    >
                                        {/* "1 Aug 26" leads, weekday beneath it.
                                            "Mon 31/8" left the reader to work out
                                            the year on a screen you can page back
                                            through months of, and 1/8 vs 8/1 is
                                            ambiguous to anyone who has ever used a
                                            US spreadsheet. The weekday still earns
                                            its place — Saturday takings read
                                            differently from Tuesday's — so it drops
                                            to the day-of-week marker style rather
                                            than competing with the date. */}
                                        <th
                                            scope="row"
                                            className="border-b border-border px-4 py-3 text-left font-normal whitespace-nowrap"
                                        >
                                            <span className="block tabular-nums">
                                                {formatTradingDate(day.trading_date)}
                                            </span>
                                            <span className="mt-0.5 block text-[10px] font-black uppercase tracking-widest text-muted-foreground">
                                                {weekdayShort(day.trading_date)}
                                                {records.length > 1 && (
                                                    <span className="font-normal normal-case tracking-normal">
                                                        {" "}· {records.length} clerks
                                                    </span>
                                                )}
                                            </span>
                                        </th>

                                        {empty ? (
                                            <td
                                                colSpan={spanAcross - 1}
                                                className="border-b border-border px-4 py-3 text-right"
                                            >
                                                {onlyWaiting ? (
                                                    <span className="inline-flex items-center gap-1.5 text-sm text-[hsl(var(--warning-fg))]">
                                                        <Clock size={14} aria-hidden="true" /> Staff sales waiting for approval — below
                                                    </span>
                                                ) : onAdd ? (
                                                    <span className="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
                                                        <Plus size={14} /> Add sales
                                                    </span>
                                                ) : (
                                                    <span className="text-sm text-muted-foreground">—</span>
                                                )}
                                            </td>
                                        ) : (
                                            <>
                                                {columns.map((column) => {
                                                    const clerk = day.by_clerk.find((c) => c.bucket_key === column.bucket_key);
                                                    const matchingRec = records.find((r) => r.operator_label.toLowerCase() === column.label.toLowerCase());
                                                    const recStamp = matchingRec?.entered_at || matchingRec?.submitted_at || matchingRec?.created_at;
                                                    const cellTitle = matchingRec
                                                        ? `${column.label}: ${matchingRec.entered_by_name ? `Entered by ${matchingRec.entered_by_name}` : "Entered"}${recStamp ? ` at ${new Date(recStamp).toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit", hour12: true })}` : ""}`
                                                        : undefined;

                                                    return (
                                                        <React.Fragment key={column.bucket_key}>
                                                            <td
                                                                className="border-b border-l border-border px-4 py-3 text-right tabular-nums"
                                                                title={cellTitle}
                                                            >
                                                                {clerk ? formatCurrency(clerk.cash_sales) : "—"}
                                                            </td>
                                                            <td
                                                                className="border-b border-border px-4 py-3 text-right tabular-nums"
                                                                title={cellTitle}
                                                            >
                                                                {clerk ? formatCurrency(clerk.card_sales) : "—"}
                                                            </td>
                                                        </React.Fragment>
                                                    );
                                                })}
                                                <td className="border-b border-l border-border px-4 py-3 text-right font-medium tabular-nums">
                                                    {formatCurrency(day.total_sales)}
                                                </td>
                                                <td className="border-b border-l border-border px-2 py-2">
                                                    <div className="flex items-center justify-end gap-0.5">
                                                        {/* View: the day's details and every receipt
                                                            photo, read-only — for view-only users too. */}
                                                        <Button
                                                            variant="ghost"
                                                            size="icon"
                                                            aria-label={`View sales details and photos for ${tradingDateSentence(day.trading_date)}`}
                                                            title={dayPhotos(records).length > 0 ? `View details · ${dayPhotos(records).length} photo${dayPhotos(records).length === 1 ? "" : "s"}` : "View details"}
                                                            onClick={() => setDetailsDate(day.trading_date)}
                                                        >
                                                            <Eye size={16} />
                                                        </Button>
                                                        {/* Edit opens the whole day — every clerk
                                                            as a row, plus "Add another clerk" —
                                                            so one button serves a day of any size.
                                                            It names the DAY, not a clerk: this
                                                            button used to hand over records[0],
                                                            which arrived in the dialog highlighted
                                                            and with its cash field selected, as
                                                            though the owner had picked that clerk.
                                                            They had not, and the next keystroke
                                                            overwrote a figure. */}
                                                        {onEditDay && (
                                                            <Button
                                                                variant="ghost"
                                                                size="icon"
                                                                aria-label={`Edit sales for ${tradingDateSentence(day.trading_date)}`}
                                                                onClick={() => onEditDay(day.trading_date)}
                                                            >
                                                                <Pencil size={16} />
                                                            </Button>
                                                        )}
                                                        {onDelete && (
                                                            <Button
                                                                variant="ghost"
                                                                size="icon"
                                                                // Reads as destructive only on approach: quiet in the
                                                                // row, red once the pointer commits to it.
                                                                className="hover:bg-[hsl(var(--danger-light))] hover:text-[hsl(var(--danger-fg))] focus-visible:text-[hsl(var(--danger-fg))]"
                                                                aria-label={`Delete sales for ${tradingDateSentence(day.trading_date)}`}
                                                                onClick={() => onDelete(records)}
                                                            >
                                                                <Trash2 size={16} />
                                                            </Button>
                                                        )}
                                                    </div>
                                                </td>
                                            </>
                                        )}
                                    </tr>
                                    {waiting.length > 0 && (
                                        <tr>
                                            <td colSpan={spanAcross} className="border-b border-border bg-[hsl(var(--warning-light))]/40 px-3 py-2.5">
                                                <div className="space-y-2">
                                                    {waiting.map((entry) => (
                                                        <WaitingEntry key={`${entry.shift_id}-${entry.approval_status}`} entry={entry} />
                                                    ))}
                                                </div>
                                            </td>
                                        </tr>
                                    )}
                                </React.Fragment>
                            );
                        })}
                    </tbody>

                    <tfoot>
                        <tr className="font-medium">
                            <th
                                scope="row"
                                className={cn(
                                    "sticky bottom-0 z-20 border-t-2 border-border px-4 py-3 text-left whitespace-nowrap",
                                    STUCK,
                                )}
                            >
                                {TOTAL_LABELS[summary.period]}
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
                            <td className={cn("sticky bottom-0 z-20 border-t-2 border-l border-border px-4 py-3", STUCK)} />
                        </tr>
                    </tfoot>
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
                        {summary.cash_variance < 0 ? "short" : "over"} across this {summary.period}.
                    </span>
                </div>
            )}
        </div>

        {detailsDate && (
            <SalesDaySheet
                tradingDate={detailsDate}
                records={recordsByDate.get(detailsDate) ?? []}
                open={!!detailsDate}
                onOpenChange={(v) => { if (!v) setDetailsDate(null); }}
            />
        )}
        </>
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
