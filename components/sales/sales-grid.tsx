"use client";

import React from "react";
import { ChevronRight, Pencil, Plus, Trash2, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatCurrency, cn } from "@/lib/utils";
import type { PeriodSales } from "@/lib/sales-engine";
import { money, recordTotal } from "./use-sales-records";
import type { ShiftRecord } from "./shift-form-panel";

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
 *     A day with one clerk acts on that record directly. A day with several
 *     expands, because a day's total is a sum of separate records and is the
 *     wrong thing to hang an edit off — but Delete still works at the day level,
 *     where "remove what I entered for Tuesday" is a thing people actually mean.
 *
 * A day with no shifts offers "Add sales" rather than showing zeros: a real
 * zero-trade day and a day nobody has entered are different facts.
 */

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Weekday and date from calendar parts — never via `new Date(key)`, which shifts. */
function dayLabel(dateKey: string): string {
    const [y, m, d] = dateKey.split("-").map(Number);
    const weekday = WEEKDAYS[new Date(y, m - 1, d).getDay()];
    return `${weekday} ${d}/${m}`;
}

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
    /** Opens one record for correction. Omitted for a read-only viewer. */
    onEdit?: (shift: ShiftRecord) => void;
    /** Asks the page to confirm removing these records. Omitted without delete. */
    onDelete?: (records: ShiftRecord[]) => void;
}

/**
 * Solid, not translucent. A sticky header over `bg-muted/40` lets the rows
 * scroll through it and become unreadable.
 */
const STUCK = "bg-[hsl(var(--muted))]";

export function SalesGrid({ summary, recordsByDate, onAdd, onEdit, onDelete }: SalesGridProps) {
    const columns = summary.clerk_columns;
    const hasVariance = Math.abs(summary.cash_variance) > 0.005;

    const [expanded, setExpanded] = React.useState<Set<string>>(new Set());

    // A date from last month is not a date in this one, so the open rows reset
    // when the window moves. Adjusted during render — React's documented way to
    // react to a prop change, and one render cheaper than an effect.
    const windowKey = `${summary.period}|${summary.start_date}`;
    const [lastWindow, setLastWindow] = React.useState(windowKey);
    if (windowKey !== lastWindow) {
        setLastWindow(windowKey);
        if (expanded.size > 0) setExpanded(new Set());
    }

    const toggleExpanded = (date: string) => {
        setExpanded((prev) => {
            const next = new Set(prev);
            if (next.has(date)) next.delete(date);
            else next.add(date);
            return next;
        });
    };

    // Date + (cash, card) per clerk + total + actions.
    const spanAcross = 1 + columns.length * 2 + 2;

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
                            const empty = day.shift_count === 0 || records.length === 0;
                            const single = records.length === 1;
                            const isOpen = expanded.has(day.trading_date);

                            return (
                                <React.Fragment key={day.trading_date}>
                                    <tr
                                        className={cn(
                                            "hover:bg-muted/50",
                                            empty && "cursor-pointer text-muted-foreground",
                                        )}
                                        // Only the empty row is click-to-add. A row
                                        // with figures on it has Edit and Delete of
                                        // its own, and a whole-row click there would
                                        // be ambiguous about which it meant.
                                        // Without onAdd the empty row is not a
                                        // button at all: keeping the role and the
                                        // tab stop would announce an action to a
                                        // screen reader that does nothing.
                                        onClick={empty && onAdd ? () => onAdd(day.trading_date) : undefined}
                                        tabIndex={empty && onAdd ? 0 : undefined}
                                        role={empty && onAdd ? "button" : undefined}
                                        aria-label={empty && onAdd ? `Add sales for ${day.trading_date}` : undefined}
                                        onKeyDown={
                                            empty && onAdd
                                                ? (e) => {
                                                      if (e.key === "Enter" || e.key === " ") {
                                                          e.preventDefault();
                                                          onAdd(day.trading_date);
                                                      }
                                                  }
                                                : undefined
                                        }
                                    >
                                        <th
                                            scope="row"
                                            className="border-b border-border px-4 py-3 text-left font-normal whitespace-nowrap"
                                        >
                                            {!empty && !single ? (
                                                <button
                                                    onClick={() => toggleExpanded(day.trading_date)}
                                                    aria-expanded={isOpen}
                                                    className="flex items-center gap-1.5 hover:text-[hsl(var(--brand))]"
                                                >
                                                    <ChevronRight
                                                        size={14}
                                                        className={cn(
                                                            "shrink-0 transition-transform",
                                                            isOpen && "rotate-90",
                                                        )}
                                                    />
                                                    {dayLabel(day.trading_date)}
                                                    <span className="text-xs text-muted-foreground">
                                                        ({records.length})
                                                    </span>
                                                </button>
                                            ) : (
                                                dayLabel(day.trading_date)
                                            )}
                                        </th>

                                        {empty ? (
                                            <td
                                                colSpan={spanAcross - 1}
                                                className="border-b border-border px-4 py-3 text-right"
                                            >
                                                <span className="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
                                                    <Plus size={14} /> Add sales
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
                                                <td className="border-b border-l border-border px-2 py-2">
                                                    <div className="flex items-center justify-end gap-0.5">
                                                        {/* Edit is offered at day level only when
                                                            there is one record to mean. With
                                                            several, the chevron on the date opens
                                                            them and each carries its own. */}
                                                        {single && onEdit && (
                                                            <Button
                                                                variant="ghost"
                                                                size="icon"
                                                                aria-label={`Edit ${records[0].operator_label} on ${dayLabel(day.trading_date)}`}
                                                                onClick={() => onEdit(records[0])}
                                                            >
                                                                <Pencil size={16} />
                                                            </Button>
                                                        )}
                                                        {onDelete && (
                                                            <Button
                                                                variant="ghost"
                                                                size="icon"
                                                                aria-label={`Delete sales for ${dayLabel(day.trading_date)}`}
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

                                    {/* The day's own records, one per clerk. Laid
                                        out inside a single spanning cell rather
                                        than against the clerk columns: a record
                                        belongs to one clerk, so spreading it
                                        across all of their columns would leave
                                        every other column blank and the row
                                        unreadable. */}
                                    {!empty && !single && isOpen &&
                                        records.map((record) => (
                                            <tr key={record.shift_sale_id} className="bg-muted/20">
                                                <td colSpan={spanAcross} className="border-b border-border px-4 py-2">
                                                    <div className="flex items-center gap-3 pl-6 text-sm">
                                                        <span className="min-w-32 flex-1 truncate">
                                                            {record.operator_label}
                                                            {typeof record.notes === "string" && record.notes && (
                                                                <span className="block truncate text-xs text-muted-foreground">
                                                                    {record.notes}
                                                                </span>
                                                            )}
                                                        </span>
                                                        <span className="w-24 text-right tabular-nums text-muted-foreground">
                                                            {formatCurrency(money(record.cash_sales))}
                                                        </span>
                                                        <span className="w-24 text-right tabular-nums text-muted-foreground">
                                                            {formatCurrency(money(record.eftpos_sales))}
                                                        </span>
                                                        <span className="w-24 text-right font-medium tabular-nums">
                                                            {formatCurrency(recordTotal(record))}
                                                        </span>
                                                        <span className="flex items-center gap-0.5">
                                                            {onEdit && (
                                                                <Button
                                                                    variant="ghost"
                                                                    size="icon"
                                                                    aria-label={`Edit ${record.operator_label} on ${dayLabel(record.trading_date)}`}
                                                                    onClick={() => onEdit(record)}
                                                                >
                                                                    <Pencil size={16} />
                                                                </Button>
                                                            )}
                                                            {onDelete && (
                                                                <Button
                                                                    variant="ghost"
                                                                    size="icon"
                                                                    aria-label={`Delete ${record.operator_label} on ${dayLabel(record.trading_date)}`}
                                                                    onClick={() => onDelete([record])}
                                                                >
                                                                    <Trash2 size={16} />
                                                                </Button>
                                                            )}
                                                        </span>
                                                    </div>
                                                </td>
                                            </tr>
                                        ))}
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
