"use client";

import React from "react";
import { Camera, Clock, Eye, Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
    Dialog,
    DialogBody,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    sheetHeaderClass,
} from "@/components/ui/dialog";
import { formatCurrency, cn } from "@/lib/utils";
import { toDateKey } from "@/lib/calendar-period";
import type { PeriodSales, DailySales } from "@/lib/sales-engine";
import { money, recordTotal } from "./use-sales-records";
import type { ShiftRecord } from "./shift-form-panel";
import type { ApprovalEntry } from "./sales-approvals";
import { WaitingEntry } from "./waiting-entry";
import { SalesDaySheet, salePhotos } from "./sales-day-sheet";

/**
 * Sales as a calendar — one cell per DAY, seven to a row, with a week total.
 *
 * It used to be a clerk-per-row matrix, a transpose of SalesGrid. That answered
 * "who traded when", which the grid already answers with a column each, and it
 * cost a row per clerk: a month with five clerks was 155 cells, nearly all of
 * them an em dash, and the day's own total — the number anyone opening a
 * calendar is looking for — was pushed into a footer under all of it.
 *
 * A calendar's unit is the day, so the day is the cell. It carries the total for
 * everyone who traded, and the clerks are one click inside it: the same detail,
 * behind the question that asks for it, rather than spread across the screen
 * whether or not anybody wanted it.
 *
 * WHAT THE BARS ARE FOR
 *   A month of currency figures is thirty numbers of the same size and colour,
 *   and picking the good weeks out of it means reading every one. Each day is
 *   drawn against the period's BEST day, so the shape of the month is legible
 *   before any of it is read — and the bar is split cash | card, which is the
 *   one comparison this business actually makes between days.
 *
 *   Scaled to the best day rather than to a fixed ceiling: a quiet week and a
 *   busy one both need to use the full width, or the quiet one is a row of
 *   stubs saying nothing.
 *
 * Seven columns for every window, plus the week's total. A week is one row, a
 * fortnight two, a month four to six — periodDateKeys starts a month on the 1st
 * rather than on a Monday, so the leading days are padded out and the month
 * lines up under its weekday headings like a calendar rather than starting
 * wherever it likes.
 *
 * The weeks SCROLL INSIDE the box, with the weekday headings pinned, and the
 * cells are sized so a month fits in it. Unbounded, six week-rows ran off the
 * bottom of a laptop screen with the metric cards and the period bar above them
 * — the last week of the month was there but nobody could see it, and the
 * headings had scrolled away by the time you found it. SalesGrid bounds itself
 * the same way and for the same reason.
 *
 * Takes the period it is given — no period of its own, no fetching. The page's
 * week/fortnight/month tabs and prev/next already decide the window, and giving
 * the calendar a second set would let the two disagree about which dates are on
 * screen.
 *
 * Every figure comes from the rolled-up summary, which does the arithmetic; the
 * records arrive separately because the summary has no ids and so nothing in it
 * can be edited or deleted. See use-sales-records.ts.
 */

/** Monday-first, matching generateDateRange and the rest of the app's calendars. */
const WEEKDAY_HEADINGS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/**
 * Seven equal day columns and a narrower total. Written out rather than
 * `grid-cols-8` so the total column cannot steal a day's width on a phone.
 */
const GRID = "grid grid-cols-[repeat(7,minmax(0,1fr))_minmax(4rem,0.7fr)]";

/**
 * Row height, named once so the day cells, the padding blanks and the week
 * total cannot drift apart.
 *
 * 5rem, down from 6.5. Six of the taller rows plus the headings came to roughly
 * 700px, which does not fit under the metric cards and the period bar on a
 * laptop; at this height a whole month sits inside the scroll box on most
 * screens and only the deepest months need scrolling at all.
 */
const CELL_HEIGHT = "min-h-20";

/**
 * Calendar parts from the key, never `new Date("2026-08-24")` — that parses as
 * UTC midnight and lands on the previous day for anyone behind it, which in
 * Australia is every user.
 */
function parts(dateKey: string): { day: number; mondayIndex: number; isWeekend: boolean } {
    const [y, m, d] = dateKey.split("-").map(Number);
    const dow = new Date(y, m - 1, d).getDay();
    return {
        day: d,
        // getDay() is Sunday-first; the grid is Monday-first.
        mondayIndex: (dow + 6) % 7,
        isWeekend: dow === 0 || dow === 6,
    };
}

function humanDate(dateKey: string): string {
    const [y, m, d] = dateKey.split("-").map(Number);
    return new Date(y, m - 1, d).toLocaleDateString("en-AU", {
        weekday: "long",
        day: "numeric",
        month: "long",
        year: "numeric",
    });
}

interface SalesCalendarProps {
    summary: PeriodSales;
    /** trading_date -> its records. See use-sales-records.ts. */
    recordsByDate: Map<string, ShiftRecord[]>;
    /**
     * Opens the add-sales form for a date — the same handler the grid uses.
     * Omitted when the viewer may not add records; see sales-page.tsx.
     */
    onAdd?: (tradingDate: string) => void;
    /** Opens one record for correction. Omitted for a read-only viewer. */
    onEdit?: (shift: ShiftRecord) => void;
    /** Asks the page to confirm removing these records. Omitted without delete. */
    onDelete?: (records: ShiftRecord[]) => void;
    /** Staff entries not in the totals yet, by date (owner only). */
    waitingByDate?: Map<string, ApprovalEntry[]>;
}

export function SalesCalendar({
    summary,
    recordsByDate,
    onAdd,
    onEdit,
    onDelete,
    waitingByDate,
}: SalesCalendarProps) {
    const todayStr = React.useMemo(() => toDateKey(new Date()), []);

    /** The date whose clerks are open, or null. */
    const [openDate, setOpenDate] = React.useState<string | null>(null);
    /** The day whose full details (every clerk, every receipt photo) are open. */
    const [detailsDate, setDetailsDate] = React.useState<string | null>(null);
    const detailsRecords = detailsDate ? recordsByDate.get(detailsDate) ?? [] : [];
    const showDetails = () => { if (openDate) { setDetailsDate(openDate); setOpenDate(null); } };

    const openRecords = openDate ? recordsByDate.get(openDate) ?? [] : [];
    const openWaiting = openDate ? waitingByDate?.get(openDate) ?? [] : [];
    const openDay = openDate
        ? summary.days.find((d) => d.trading_date === openDate)
        : undefined;

    // Deleting the last clerk on the open day would leave an empty panel sitting
    // over the calendar. Closed during render rather than in an effect — React's
    // documented way to react to changed input, and one render cheaper. It
    // cannot loop: the next render has no openDate for the test to match.
    if (openDate && openRecords.length === 0 && openWaiting.length === 0) setOpenDate(null);

    /**
     * The days laid out as calendar weeks.
     *
     * Blanks before the first date so a month sits under the right weekday, and
     * after the last so the grid closes as a rectangle rather than a ragged
     * edge. A week and a fortnight already start on a Monday and pad by none.
     */
    const weeks = React.useMemo(() => {
        if (summary.days.length === 0) return [];

        const leading = parts(summary.days[0].trading_date).mondayIndex;
        const cells: (DailySales | null)[] = [
            ...Array.from({ length: leading }, () => null),
            ...summary.days,
        ];
        while (cells.length % 7 !== 0) cells.push(null);

        return Array.from({ length: cells.length / 7 }, (_, i) => {
            const row = cells.slice(i * 7, i * 7 + 7);
            return {
                cells: row,
                // Summed from the engine's own per-day figures, never re-derived
                // from the records — the grid's footer is computed the same way,
                // so the two views cannot disagree about a week.
                total: row.reduce((sum, day) => sum + (day?.total_sales ?? 0), 0),
            };
        });
    }, [summary.days]);

    /** The best day in the window — every bar is drawn against this. */
    const peak = React.useMemo(
        () => summary.days.reduce((best, day) => Math.max(best, day.total_sales), 0),
        [summary.days],
    );

    return (
        <>
            {/* shrink-0: see SalesApprovals — the page body is a flex column. */}
            <div className="shrink-0 overflow-hidden rounded-lg border border-border">
                {/* Scrolls inside itself so a six-week month cannot push its last
                    row past the bottom of the screen. The headings are pinned:
                    scrolling to the end of a month must not leave you reading
                    seven unlabelled columns. */}
                <div className="max-h-[58vh] overflow-y-auto">
                    <div
                        className={cn(
                            GRID,
                            // Solid, not translucent — the rows scroll under this.
                            "sticky top-0 z-10 border-b border-border bg-[hsl(var(--muted))]",
                        )}
                    >
                        {WEEKDAY_HEADINGS.map((heading, index) => (
                            <div
                                key={heading}
                                className={cn(
                                    "px-1.5 py-1.5 text-center text-[10px] font-bold uppercase tracking-wider",
                                    index >= 5 ? "text-muted-foreground/60" : "text-muted-foreground",
                                )}
                            >
                                {heading}
                            </div>
                        ))}
                        <div className="border-l border-border px-1.5 py-1.5 text-right text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                            Total
                        </div>
                    </div>

                    {weeks.map((week, weekIndex) => (
                        <div key={weekIndex} className={GRID}>
                            {week.cells.map((day, dayIndex) =>
                                day ? (
                                    <DayCell
                                        key={day.trading_date}
                                        day={day}
                                        peak={peak}
                                        isToday={day.trading_date === todayStr}
                                        clerkCount={recordsByDate.get(day.trading_date)?.length ?? 0}
                                        waiting={waitingByDate?.get(day.trading_date) ?? []}
                                        onOpen={() => setOpenDate(day.trading_date)}
                                        onAdd={onAdd ? () => onAdd(day.trading_date) : undefined}
                                    />
                                ) : (
                                    <div
                                        key={`blank-${weekIndex}-${dayIndex}`}
                                        className={cn(CELL_HEIGHT, "border-b border-r border-border bg-muted/20")}
                                    />
                                ),
                            )}

                            <div
                                className={cn(
                                    CELL_HEIGHT,
                                    "flex flex-col justify-end border-b border-l border-border bg-muted/30 px-1.5 py-1.5 text-right",
                                )}
                            >
                                <span className="text-[13px] font-bold tabular-nums">
                                    {week.total > 0 ? (
                                        formatCurrency(week.total)
                                    ) : (
                                        <span className="font-normal text-muted-foreground/40">—</span>
                                    )}
                                </span>
                            </div>
                        </div>
                    ))}
                </div>

                {/* The bars are a comparison, and a comparison nobody has been
                    told the terms of is decoration. One line, once, under the
                    thing it explains. */}
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border px-4 py-2 text-xs text-muted-foreground">
                    <span>Each bar is that day against the best day in this period.</span>
                    <span className="flex items-center gap-1.5">
                        <span className="h-2 w-4 rounded-sm bg-[hsl(var(--brand))]" /> Cash
                        <span className="ml-2 h-2 w-4 rounded-sm bg-[hsl(var(--brand))]/35" /> Card
                    </span>
                </div>
            </div>

            {/*
              The day's clerks, opened by its cell.

              A sheet below 640px and a centred dialog above it, like every other
              dialog here. Editing from inside opens the shift form on top and
              leaves this behind it, so closing that returns you to the day you
              were looking at rather than to the calendar.
            */}
            <Dialog open={!!openDate} onOpenChange={(open) => !open && setOpenDate(null)}>
                <DialogContent variant="sheet">
                    <DialogHeader className={sheetHeaderClass}>
                        <DialogTitle>{openDate ? humanDate(openDate) : ""}</DialogTitle>
                        <DialogDescription>
                            {openRecords.length === 0 ? "Nothing approved yet · " : <>{openRecords.length} {openRecords.length === 1 ? "clerk" : "clerks"} ·{" "}</>}
                            {formatCurrency(openDay?.total_sales ?? 0)} taken · cash{" "}
                            {formatCurrency(openDay?.cash_sales ?? 0)}, card{" "}
                            {formatCurrency(openDay?.card_sales ?? 0)}
                        </DialogDescription>
                    </DialogHeader>

                    <DialogBody className="py-2">
                        {openWaiting.length > 0 && (
                            <div className="space-y-2 pb-3">
                                {openWaiting.map((entry) => (
                                    <WaitingEntry key={`${entry.shift_id}-${entry.approval_status}`} entry={entry} />
                                ))}
                            </div>
                        )}
                        <ul className="divide-y divide-border">
                            {openRecords.map((record) => (
                                <li
                                    key={record.shift_sale_id}
                                    className="flex items-center gap-3 py-2.5"
                                >
                                    <div className="min-w-0 flex-1">
                                        <p className="truncate text-sm font-medium">
                                            {record.operator_label}
                                        </p>
                                        <p className="truncate text-xs tabular-nums text-muted-foreground">
                                            Cash {formatCurrency(money(record.cash_sales))} · Card{" "}
                                            {formatCurrency(money(record.eftpos_sales))}
                                        </p>
                                        {(record.entered_by_name || record.entered_at || record.submitted_at || record.created_at) && (
                                            <p className="truncate text-xs text-muted-foreground mt-0.5">
                                                {record.entered_by_name ? `Entered by ${record.entered_by_name}` : "Entered"}
                                                {(record.entered_at || record.submitted_at || record.created_at) && (
                                                    <> at {new Date(record.entered_at || record.submitted_at || record.created_at!).toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit", hour12: true })}</>
                                                )}
                                            </p>
                                        )}
                                        {typeof record.notes === "string" && record.notes && (
                                            <p className="truncate text-xs text-muted-foreground">
                                                {record.notes}
                                            </p>
                                        )}
                                    </div>

                                    <span className="shrink-0 text-sm font-semibold tabular-nums">
                                        {formatCurrency(recordTotal(record))}
                                    </span>

                                    <span className="flex shrink-0 items-center gap-0.5">
                                        {/* Receipt photos of an approved entry: opens the day's
                                            details, where every photo can be viewed full size. */}
                                        {salePhotos(record).length > 0 && (
                                            <Button
                                                variant="ghost"
                                                size="icon"
                                                aria-label={`View receipt photos for ${record.operator_label}`}
                                                title="View photos"
                                                onClick={showDetails}
                                            >
                                                <Camera size={16} />
                                            </Button>
                                        )}
                                        {onEdit && (
                                            <Button
                                                variant="ghost"
                                                size="icon"
                                                aria-label={`Edit ${record.operator_label}`}
                                                onClick={() => onEdit(record)}
                                            >
                                                <Pencil size={16} />
                                            </Button>
                                        )}
                                        {onDelete && (
                                            <Button
                                                variant="ghost"
                                                size="icon"
                                                className="hover:bg-[hsl(var(--danger-light))] hover:text-[hsl(var(--danger-fg))] focus-visible:text-[hsl(var(--danger-fg))]"
                                                aria-label={`Delete ${record.operator_label}`}
                                                onClick={() => onDelete([record])}
                                            >
                                                <Trash2 size={16} />
                                            </Button>
                                        )}
                                    </span>
                                </li>
                            ))}
                        </ul>
                    </DialogBody>

                    <DialogFooter className="gap-2 sm:justify-between">
                        {/* Deleting the day is offered here rather than on the
                            cell: a calendar cell is small, and a one-click bin
                            for a whole day's takings on a hover target is not a
                            gesture this screen should make easy. */}
                        {/* An empty span keeps "Add another clerk" on the right
                            of the footer when Delete day is absent; sm:justify-between
                            would otherwise pull it left and make the dialog look
                            like a different one. */}
                        <span className="flex flex-wrap gap-2">
                            {onDelete && (
                                <Button
                                    variant="outline"
                                    className="h-11 text-rose-600 hover:text-rose-700 sm:h-10"
                                    disabled={openRecords.length === 0}
                                    onClick={() => onDelete(openRecords)}
                                >
                                    <Trash2 size={16} /> Delete day
                                </Button>
                            )}
                            {/* Every clerk's details and receipt photos, read-only;
                                offered to view-only users too. */}
                            {openRecords.length > 0 && (
                                <Button variant="outline" className="h-11 sm:h-10" onClick={showDetails}>
                                    <Eye size={16} /> View details
                                </Button>
                            )}
                        </span>
                        {onAdd && (
                            <Button
                                className="h-11 sm:h-10"
                                onClick={() => openDate && onAdd(openDate)}
                            >
                                <Plus size={16} /> Add another clerk
                            </Button>
                        )}
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {detailsDate && (
                <SalesDaySheet
                    tradingDate={detailsDate}
                    records={detailsRecords}
                    open={!!detailsDate}
                    onOpenChange={(v) => { if (!v) setDetailsDate(null); }}
                />
            )}
        </>
    );
}

function DayCell({
    day,
    peak,
    isToday,
    clerkCount,
    waiting,
    onOpen,
    onAdd,
}: {
    day: DailySales;
    peak: number;
    isToday: boolean;
    clerkCount: number;
    /** Staff entries on this day not in the totals yet. */
    waiting: ApprovalEntry[];
    onOpen: () => void;
    /** Absent when the viewer may not add records; the cell then only opens. */
    onAdd?: () => void;
}) {
    const { day: dayNum, isWeekend } = parts(day.trading_date);
    // A day nobody entered and a day that genuinely took nothing are different
    // facts, so an empty cell offers to add rather than showing a zero.
    const empty = day.shift_count === 0 || clerkCount === 0;

    // Both segments are measured against the PERIOD's peak, not against the
    // day's own total — so they add up to the day's share of the best day, and
    // two cells can be compared by width alone.
    const cashWidth = peak > 0 ? (day.cash_sales / peak) * 100 : 0;
    const cardWidth = peak > 0 ? (day.card_sales / peak) * 100 : 0;

    // An empty cell is an invitation to add — but only for someone who may. A
    // read-only viewer gets a cell that opens the (empty) day instead of one
    // that announces "Add sales" and then does nothing.
    const waitingCount = waiting.filter((e) => e.approval_status === "pending").length;
    const sentBack = waiting.length - waitingCount;
    const offersAdd = empty && waiting.length === 0 && !!onAdd;

    return (
        <button
            onClick={offersAdd ? onAdd : onOpen}
            aria-label={
                offersAdd
                    ? `Add sales for ${humanDate(day.trading_date)}`
                    : `${humanDate(day.trading_date)} — ${formatCurrency(day.total_sales)} across ${clerkCount} ${clerkCount === 1 ? "clerk" : "clerks"}${waitingCount ? `, ${waitingCount} waiting for approval` : ""}`
            }
            title={
                empty
                    ? undefined
                    : `Cash ${formatCurrency(day.cash_sales)} · Card ${formatCurrency(day.card_sales)}`
            }
            className={cn(
                CELL_HEIGHT,
                "group/day flex flex-col items-stretch border-b border-r border-border px-1.5 py-1.5 text-left transition-colors",
                "hover:bg-[hsl(var(--brand-light))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[hsl(var(--ring))]",
                isToday && "bg-[hsl(var(--brand))]/5",
                isWeekend && !isToday && "bg-muted/20",
            )}
        >
            <span
                className={cn(
                    "text-[11px] font-bold leading-none",
                    isToday
                        ? "flex h-5 w-5 items-center justify-center rounded-full bg-[hsl(var(--brand))] text-white"
                        : isWeekend
                            ? "text-muted-foreground/60"
                            : "text-foreground",
                )}
            >
                {dayNum}
            </span>

            <span className="mt-auto">
                {waiting.length > 0 && (
                    <span
                        className={cn(
                            "mb-1 flex items-center gap-1 truncate rounded px-1 py-0.5 text-[11px] font-semibold leading-none",
                            waitingCount
                                ? "bg-[hsl(var(--warning-light))] text-[hsl(var(--warning-fg))]"
                                : "bg-[hsl(var(--danger-light))] text-[hsl(var(--danger-fg))]",
                        )}
                    >
                        <Clock size={10} className="shrink-0" aria-hidden="true" />
                        <span className="truncate">
                            {waitingCount ? `${formatCurrency(waiting.filter((e) => e.approval_status === "pending").reduce((t, e) => t + e.total, 0))} waiting` : `${sentBack} sent back`}
                        </span>
                    </span>
                )}
                {empty && waiting.length > 0 ? null : empty ? (
                    <span className="flex items-center gap-1 text-xs text-muted-foreground/40 transition-colors group-hover/day:text-[hsl(var(--brand))]">
                        <Plus size={12} /> Add
                    </span>
                ) : (
                    <>
                        <span className="block truncate text-[13px] font-semibold leading-tight tabular-nums">
                            {formatCurrency(day.total_sales)}
                        </span>

                        {/* aria-hidden: the figures above and the label on the
                            button already say everything this draws. */}
                        <span
                            aria-hidden="true"
                            className="mt-0.5 flex h-1 w-full overflow-hidden rounded-full bg-[hsl(var(--muted))]"
                        >
                            <span
                                className="h-full bg-[hsl(var(--brand))]"
                                style={{ width: `${cashWidth}%` }}
                            />
                            <span
                                className="h-full bg-[hsl(var(--brand))]/35"
                                style={{ width: `${cardWidth}%` }}
                            />
                        </span>

                        <span className="mt-0.5 block truncate text-[10px] leading-none text-muted-foreground">
                            {clerkCount} {clerkCount === 1 ? "clerk" : "clerks"}
                        </span>
                    </>
                )}
            </span>
        </button>
    );
}
