"use client";

import React from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Download, Plus, Receipt, Banknote, CreditCard } from "lucide-react";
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

export function SalesPage({ role }: { role: "owner" }) {
    const [period, setPeriod] = React.useState<SalesPeriod>("week");
    const [anchor, setAnchor] = React.useState(todayKey);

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
                <div
                    role="tablist"
                    aria-label="Reporting period"
                    className="inline-flex rounded-lg border border-border p-1"
                >
                    {PERIODS.map((option) => {
                        const active = period === option;
                        return (
                            <button
                                key={option}
                                role="tab"
                                aria-selected={active}
                                onClick={() => setPeriod(option)}
                                className={cn(
                                    "rounded-md px-4 py-1.5 text-sm font-medium transition-colors",
                                    // This project has no --primary token; brand is
                                    // the accent everything else uses.
                                    active
                                        ? "bg-[hsl(var(--brand))] text-white shadow-sm"
                                        : "text-muted-foreground hover:bg-muted hover:text-foreground",
                                )}
                            >
                                {SALES_PERIOD_LABELS[option]}
                            </button>
                        );
                    })}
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
                    <SalesGrid summary={summary} onOpenDay={openAdd} />
                    <ShiftsTable from={bounds.from} to={bounds.to} onEdit={openEdit} />
                </div>
            )}

            <ShiftFormDialog tradingDate={formDate} shift={editing} onClose={closeForm} />
        </DashboardLayout>
    );
}
