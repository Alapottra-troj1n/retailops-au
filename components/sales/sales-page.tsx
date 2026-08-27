"use client";

import React from "react";
import { useQuery } from "@tanstack/react-query";
import {
    ChevronLeft,
    ChevronRight,
    Download,
    Plus,
    Receipt,
    Banknote,
    CreditCard,
    CalendarDays,
    List,
} from "lucide-react";
import { DashboardLayout } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { MetricCard } from "@/components/ui/card";
import { apiGet } from "@/lib/api-client";
import { formatCurrency, cn } from "@/lib/utils";
import { toDateKey, getRangeLabel } from "@/lib/calendar-period";
import {
    periodDateKeys,
    SALES_PERIOD_LABELS,
    type PeriodSales,
    type SalesPeriod,
} from "@/lib/sales-engine";
import { SalesGrid, downloadSummaryCsv } from "./sales-grid";
import { SalesCalendar } from "./sales-calendar";
import { ShiftsTable } from "./shifts-table";
import { ShiftFormDialog } from "./shift-form-dialog";
import type { ShiftRecord } from "./shift-form-panel";

/**
 * Sales, at whichever window the owner wants: day, week or month.
 *
 * Owner-only, like the rest of this module: takings and drawer variances are
 * the owner's business, and the owner is the one who enters them.
 *
 * Two views of the same shifts, deliberately: the grid answers "how did the
 * week go", the table below answers "what exactly did I enter, and let me fix
 * it". Editing lives on the records, not on the totals.
 *
 * The three periods share one grid and one API call. Only the set of dates
 * differs, so a separate monthly screen would be a second place for the same
 * arithmetic to drift.
 */

const PERIODS: SalesPeriod[] = ["day", "week", "month"];

/** Steps the anchor one period forward or back, in calendar parts. */
function stepAnchor(anchor: string, period: SalesPeriod, direction: 1 | -1): string {
    const [y, m, d] = anchor.split("-").map(Number);
    const date = new Date(y, m - 1, d);

    if (period === "day") date.setDate(date.getDate() + direction);
    else if (period === "week") date.setDate(date.getDate() + 7 * direction);
    else date.setMonth(date.getMonth() + direction);

    return toDateKey(date);
}

function todayKey(): string {
    return toDateKey(new Date());
}

/** Which of the two views of the same period is on screen. */
type ViewMode = "table" | "calendar";

export function SalesPage({ role }: { role: "owner" }) {
    const [period, setPeriod] = React.useState<SalesPeriod>("week");
    const [anchor, setAnchor] = React.useState(todayKey);
    const [viewMode, setViewMode] = React.useState<ViewMode>("table");

    /**
     * A one-column calendar is not a calendar. Switching to it from the Day
     * period widens the window to the week that day sits in rather than showing
     * a single stripe — and the Day tab is disabled while the calendar is up,
     * so the state cannot be re-entered from the other direction.
     */
    const showCalendar = (next: ViewMode) => {
        setViewMode(next);
        if (next === "calendar" && period === "day") setPeriod("week");
    };

    // Non-null while the form dialog is open. `editing` distinguishes correcting
    // an existing shift from adding a new one on that date.
    const [formDate, setFormDate] = React.useState<string | null>(null);
    const [editing, setEditing] = React.useState<ShiftRecord | null>(null);

    const openAdd = (tradingDate: string) => {
        setEditing(null);
        setFormDate(tradingDate);
    };

    const openEdit = (shift: ShiftRecord) => {
        setEditing(shift);
        setFormDate(shift.trading_date);
    };

    const closeForm = () => {
        setFormDate(null);
        setEditing(null);
    };

    const { data: summary, isLoading } = useQuery({
        queryKey: ["sales-summary", period, anchor],
        queryFn: () => apiGet<PeriodSales>(`/sales/summary?period=${period}&anchor=${anchor}`),
    });

    const bounds = React.useMemo(() => {
        const keys = periodDateKeys(anchor, period);
        return { from: keys[0], to: keys[keys.length - 1] };
    }, [anchor, period]);

    // Labelled from the period's real boundaries, not the anchor, so the header
    // reads "17 Aug – 23 Aug" however far into the week the anchor sits.
    const rangeLabel = React.useMemo(() => {
        const keys = periodDateKeys(anchor, period);
        if (period === "day") {
            const [y, m, d] = keys[0].split("-").map(Number);
            return new Date(y, m - 1, d).toLocaleDateString("en-AU", {
                weekday: "long", day: "numeric", month: "long", year: "numeric",
            });
        }
        if (period === "month") {
            const [y, m] = keys[0].split("-").map(Number);
            return new Date(y, m - 1, 1).toLocaleDateString("en-AU", { month: "long", year: "numeric" });
        }
        return getRangeLabel(keys);
    }, [anchor, period]);

    const hasShifts = !!summary && summary.shift_count > 0;

    return (
        <DashboardLayout
            role={role}
            pageTitle="Sales"
            pageDescription="Takings by day and clerk"
            actions={
                <div className="flex items-center gap-2">
                    {/* Disabled rather than hidden when there is nothing to
                        export: a button that vanishes reads as a bug, whereas a
                        greyed one says "not now, and here is why". */}
                    <Button
                        variant="outline"
                        disabled={!hasShifts}
                        title={hasShifts ? undefined : "Nothing to export for this period"}
                        onClick={() => summary && hasShifts && downloadSummaryCsv(summary)}
                    >
                        <Download size={16} /> Export
                    </Button>
                    <Button onClick={() => openAdd(period === "day" ? anchor : todayKey())}>
                        <Plus size={16} /> Add daily sales
                    </Button>
                </div>
            }
        >
            <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
                <div className="flex flex-wrap items-center gap-3">
                    {/* View toggle — same control, icons and placement as the
                        attendance page, so the two screens are switched the
                        same way. */}
                    <div className="flex items-center rounded-lg bg-[hsl(var(--muted))] p-0.5">
                        <button
                            onClick={() => showCalendar("table")}
                            aria-pressed={viewMode === "table"}
                            className={cn(
                                "rounded-md p-2 transition-all",
                                viewMode === "table"
                                    ? "bg-[hsl(var(--card))] text-[hsl(var(--foreground))] shadow-sm"
                                    : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
                            )}
                            title="Table view"
                        >
                            <List size={16} />
                        </button>
                        <button
                            onClick={() => showCalendar("calendar")}
                            aria-pressed={viewMode === "calendar"}
                            className={cn(
                                "rounded-md p-2 transition-all",
                                viewMode === "calendar"
                                    ? "bg-[hsl(var(--card))] text-[hsl(var(--foreground))] shadow-sm"
                                    : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
                            )}
                            title="Calendar view"
                        >
                            <CalendarDays size={16} />
                        </button>
                    </div>

                    <div
                        role="tablist"
                        aria-label="Reporting period"
                        className="inline-flex rounded-lg border border-border p-1"
                    >
                        {PERIODS.map((option) => {
                            const active = period === option;
                            // See showCalendar: a single day makes no calendar.
                            const disabled = viewMode === "calendar" && option === "day";
                            return (
                                <button
                                    key={option}
                                    role="tab"
                                    aria-selected={active}
                                    disabled={disabled}
                                    title={disabled ? "Pick a week or month to see a calendar" : undefined}
                                    onClick={() => setPeriod(option)}
                                    className={cn(
                                        "rounded-md px-4 py-1.5 text-sm font-medium transition-colors",
                                        // This project has no --primary token; brand is
                                        // the accent everything else uses.
                                        active
                                            ? "bg-[hsl(var(--brand))] text-white shadow-sm"
                                            : disabled
                                                ? "cursor-not-allowed text-muted-foreground/40"
                                                : "text-muted-foreground hover:bg-muted hover:text-foreground",
                                    )}
                                >
                                    {SALES_PERIOD_LABELS[option]}
                                </button>
                            );
                        })}
                    </div>
                </div>

                <div className="flex items-center gap-2">
                    <Button
                        variant="outline"
                        size="icon"
                        aria-label={`Previous ${period}`}
                        onClick={() => setAnchor((a) => stepAnchor(a, period, -1))}
                    >
                        <ChevronLeft size={16} />
                    </Button>
                    <span className="min-w-56 text-center text-sm font-medium">{rangeLabel}</span>
                    <Button
                        variant="outline"
                        size="icon"
                        aria-label={`Next ${period}`}
                        onClick={() => setAnchor((a) => stepAnchor(a, period, 1))}
                    >
                        <ChevronRight size={16} />
                    </Button>
                    <Button variant="ghost" onClick={() => setAnchor(todayKey())}>
                        Today
                    </Button>
                </div>
            </div>

            <div className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-3">
                <MetricCard
                    title="Cash sales"
                    value={formatCurrency(summary?.cash_sales ?? null)}
                    icon={<Banknote size={24} />}
                />
                <MetricCard
                    title="Card sales"
                    value={formatCurrency(summary?.card_sales ?? null)}
                    icon={<CreditCard size={24} />}
                />
                <MetricCard
                    title="Total sales"
                    value={formatCurrency(summary?.total_sales ?? null)}
                    description={
                        summary
                            ? `${summary.shift_count} ${summary.shift_count === 1 ? "sale" : "sales"}`
                            : ""
                    }
                    icon={<Receipt size={24} />}
                />
            </div>

            {isLoading && (
                <p className="py-12 text-center text-sm text-muted-foreground">Loading…</p>
            )}

            {!isLoading && !hasShifts && (
                <div className="rounded-lg border border-dashed border-border px-6 py-12 text-center">
                    <p className="font-medium">
                        No sales recorded {period === "day" ? "on this day" : `this ${period}`}
                    </p>
                    <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
                        Add a day&rsquo;s sales and the daily, weekly and monthly totals all fill in
                        on their own.
                    </p>
                    <Button
                        className="mt-4"
                        onClick={() => openAdd(period === "day" ? anchor : todayKey())}
                    >
                        <Plus size={16} /> Add daily sales
                    </Button>
                </div>
            )}

            {!isLoading && summary && hasShifts && (
                <div className="space-y-6">
                    {viewMode === "calendar" ? (
                        <SalesCalendar summary={summary} onOpenDay={openAdd} />
                    ) : (
                        <SalesGrid summary={summary} onOpenDay={openAdd} />
                    )}

                    {/* The saved-records table stays under BOTH views. It is
                        where correcting an entry happens, and hiding it in
                        calendar mode would mean switching view to fix a typo
                        you just spotted in the calendar. */}
                    <ShiftsTable from={bounds.from} to={bounds.to} onEdit={openEdit} />
                </div>
            )}

            <ShiftFormDialog tradingDate={formDate} shift={editing} onClose={closeForm} />
        </DashboardLayout>
    );
}
