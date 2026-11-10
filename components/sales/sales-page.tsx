"use client";

import React from "react";
import { useQuery } from "@tanstack/react-query";
import {
    ChevronLeft,
    ChevronRight,
    Download,
    Plus,
    CalendarDays,
    List,
} from "lucide-react";
import { DashboardLayout } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { ConfirmationModal } from "@/components/ui/confirmation-modal";
import { apiGet } from "@/lib/api-client";
import { useModulePermissions } from "@/hooks/use-permissions";
import { formatCurrency, cn } from "@/lib/utils";
import {
    toDateKey,
    getRangeLabel,
    shiftAnchor,
    tradingDateSentence,
} from "@/lib/calendar-period";
import {
    periodDateKeys,
    SALES_PERIOD_LABELS,
    type PeriodSales,
    type SalesPeriod,
} from "@/lib/sales-engine";
import { SalesGrid, downloadSummaryCsv } from "./sales-grid";
import { SalesCalendar } from "./sales-calendar";
import { SalesApprovals } from "./sales-approvals";
import { SalesAgenda } from "./sales-agenda";
import { SalesPinnedHeader } from "./sales-pinned-header";
import { useWaitingSales } from "./use-waiting-sales";
import { useSalesLive } from "./use-sales-live";
import { useAuth } from "@/hooks/use-auth";
import { ShiftFormDialog } from "./shift-form-dialog";
import { useSalesRecords, recordsTotal } from "./use-sales-records";
import type { ShiftRecord } from "./shift-form-panel";

/**
 * Sales, at whichever window the owner wants: week, fortnight or month.
 *
 * Owner-only, like the rest of this module: takings and drawer variances are
 * the owner's business, and the owner is the one who enters them.
 *
 * Two views of the same records, and BOTH are editable. The grid lists days down
 * the page with a column per clerk; the calendar lays the same days out as a
 * calendar and keeps the clerks one click inside each one. Whichever you are
 * looking at, a figure you can see is a figure you can correct or remove without
 * switching view first — which is what the separate saved-sales table under the
 * page used to be for.
 *
 * The three periods share one grid, one calendar and one API call. Only the set
 * of dates differs, so a separate monthly screen would be a second place for the
 * same arithmetic to drift.
 */

const PERIODS: SalesPeriod[] = ["week", "fortnight", "month"];

/** What a period is called mid-sentence. */
const PERIOD_NOUNS: Record<SalesPeriod, string> = {
    week: "week",
    fortnight: "fortnight",
    month: "month",
};

/**
 * Steps the anchor one period forward or back, in calendar parts.
 *
 * Delegates to shiftAnchor in lib/calendar-period.ts — the same stepping the
 * roster and attendance calendars use — so a fortnight moves by fourteen days
 * here for exactly the reason it does there.
 */
function stepAnchor(anchor: string, period: SalesPeriod, direction: 1 | -1): string {
    const [y, m, d] = anchor.split("-").map(Number);
    return toDateKey(shiftAnchor(new Date(y, m - 1, d), period, direction));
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


    // Non-null while the form dialog is open.
    const [formDate, setFormDate] = React.useState<string | null>(null);
    /*
      How the dialog was opened, kept as two independent facts rather than one
      "editing record", because there are three doors and they do not agree:

        add       — a blank clerk row is waiting to be typed into.
        edit      — the day's saved clerks, nothing pre-selected. The grid's
                    pencil comes through here: it acts on a DAY.
        focusId   — edit, plus "and it was THIS clerk I clicked". Only the
                    calendar can say that, because only it draws the clerks.

      Folding these into one nullable record made the grid's pencil pick a clerk
      arbitrarily and hand it over as though the owner had chosen it.
    */
    const [formMode, setFormMode] = React.useState<"add" | "edit">("add");
    const [focusShiftId, setFocusShiftId] = React.useState<string | null>(null);
    // True only when the page-level "Add daily sales" button opened the form:
    // that is the one entry with no day in mind, so it alone shows a date field.
    const [pickDate, setPickDate] = React.useState(false);

    /*
      Who may change the takings on this page.

      Decided once, here, and pushed into the grid and the calendar as ABSENT
      callbacks rather than as flags. Those two are presentational -- they render
      whatever handlers they are given -- so "no handler, no button" keeps the
      permission decision in one place instead of duplicating the same three
      conditions across two components that must never disagree.

      /api/sales asks for 'write' to add or correct a record and 'delete' to
      remove one, so an "Add & edit" role keeps every entry and correction
      control and loses only the bins.
    */
    const { canWrite: canEditSales, canDelete: canDeleteSales } = useModulePermissions("sales");

    const openAdd = (tradingDate: string, options?: { pickDate?: boolean }) => {
        setFormMode("add");
        setFocusShiftId(null);
        setPickDate(!!options?.pickDate);
        setFormDate(tradingDate);
    };

    /** The grid's pencil: this day, every clerk on it, none singled out. */
    const openEditDay = (tradingDate: string) => {
        setFormMode("edit");
        setFocusShiftId(null);
        setPickDate(false);
        setFormDate(tradingDate);
    };

    /** The calendar's pencil: the same day, with the clicked clerk in hand. */
    const openEdit = (shift: ShiftRecord) => {
        setFormMode("edit");
        setFocusShiftId(shift.shift_sale_id);
        setPickDate(false);
        setFormDate(shift.trading_date);
    };

    const closeForm = () => {
        setFormDate(null);
        setFormMode("add");
        setFocusShiftId(null);
        setPickDate(false);
    };

    const { data: summary, isLoading } = useQuery({
        queryKey: ["sales-summary", period, anchor],
        queryFn: () => apiGet<PeriodSales>(`/sales/summary?period=${period}&anchor=${anchor}`),
    });

    const bounds = React.useMemo(() => {
        const keys = periodDateKeys(anchor, period);
        return { from: keys[0], to: keys[keys.length - 1] };
    }, [anchor, period]);

    /*
      The records behind the summary.

      The summary's per-clerk figures are BUCKETS — they carry no id, so nothing
      in them can be edited or deleted. These are the rows themselves, indexed by
      trading date, which is the unit both views hang their actions off.
    */
    const records = useSalesRecords(bounds.from, bounds.to);

    // Staff entries not in the totals yet, shown on their own day with
    // Approve / Send back (owner only).
    const waitingAll = useWaitingSales(role === "owner");
    // Live: a staff entry submitted, changed or decided shows without a reload.
    const { user } = useAuth();
    useSalesLive(user?.business_id, role === "owner");
    const waitingByDate = React.useMemo(() => {
        const map = new Map<string, NonNullable<ReturnType<typeof waitingAll.get>>>();
        for (const [date, list] of waitingAll) if (date >= bounds.from && date <= bounds.to) map.set(date, list);
        return map;
    }, [waitingAll, bounds]);

    // Labelled from the period's real boundaries, not the anchor, so the header
    // reads "17 Aug – 23 Aug" however far into the week the anchor sits.
    const rangeLabel = React.useMemo(() => {
        const keys = periodDateKeys(anchor, period);
        if (period === "month") {
            const [y, m] = keys[0].split("-").map(Number);
            return new Date(y, m - 1, 1).toLocaleDateString("en-AU", { month: "long", year: "numeric" });
        }
        return getRangeLabel(keys);
    }, [anchor, period]);

    const hasShifts = !!summary && summary.shift_count > 0;
    // Show the views when there is anything to act on, approved or waiting.
    const hasAnything = hasShifts || waitingByDate.size > 0;

    const pendingTotal = records.pending ? recordsTotal(records.pending) : 0;
    const pendingDate = records.pending?.[0]?.trading_date;

    return (
        <DashboardLayout
            role={role}
            pageTitle="Sales"
            pageDescription="Takings by day and clerk"
            // Phones get the same two actions as icons in the toolbar below.
            hideActionsOnMobile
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
                    {/* Stays, and always starts on today. Entering one day's
                        takings is the most common thing on this page and has
                        nothing to do with which window is being reported on —
                        which is exactly why the Daily PERIOD went and this did
                        not. */}
                    {canEditSales && (
                        <Button onClick={() => openAdd(todayKey(), { pickDate: true })}>
                            <Plus size={16} /> Add daily sales
                        </Button>
                    )}
                </div>
            }
        >
            {/* Staff sales entries waiting for the owner (migration 054). */}
            {role === "owner" && (
                <React.Suspense fallback={null}>
                    <SalesApprovals />
                </React.Suspense>
            )}
            {/* Toolbar pinned on a phone, with the period's summary under it
                (components/sales/sales-pinned-header.tsx). */}
            <SalesPinnedHeader
                cash={summary?.cash_sales}
                card={summary?.card_sales}
                total={summary?.total_sales}
                salesCount={summary?.shift_count}
            >
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
                <div className="flex w-full flex-wrap items-center gap-3 md:w-auto">
                    {/* View toggle — same control, icons and placement as the
                        attendance page, so the two screens are switched the
                        same way. */}
                    <div className="hidden items-center rounded-lg bg-[hsl(var(--muted))] p-0.5 md:flex">
                        <button
                            onClick={() => setViewMode("table")}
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
                            onClick={() => setViewMode("calendar")}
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

                    {/* No period is off-limits to either view any more. Daily was
                        the one that had to be disabled for the calendar — a
                        single day is one column, which is not a calendar — and
                        it is gone. */}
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
                                        // Tighter on a phone, so the tabs and the two icon
                                        // buttons share one row down to 360 px.
                                        "rounded-md px-2.5 py-1.5 text-sm font-medium transition-colors sm:px-4",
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

                    {/* Phone: Export and Add as icons beside the period, so the
                        page does not spend a whole row on two labelled buttons.
                        44 px targets, named for screen readers. */}
                    <div className="ml-auto flex items-center gap-2 md:hidden">
                        <Button
                            variant="outline"
                            size="icon"
                            className="h-11 w-11"
                            disabled={!hasShifts}
                            aria-label={hasShifts ? "Export this period as CSV" : "Nothing to export for this period"}
                            onClick={() => summary && hasShifts && downloadSummaryCsv(summary)}
                        >
                            <Download size={18} aria-hidden="true" />
                        </Button>
                        {canEditSales && (
                            <Button
                                size="icon"
                                className="h-11 w-11"
                                aria-label="Add daily sales"
                                onClick={() => openAdd(todayKey(), { pickDate: true })}
                            >
                                <Plus size={20} aria-hidden="true" />
                            </Button>
                        )}
                    </div>
                </div>

                <div className="flex w-full items-center gap-2 md:w-auto">
                    <Button
                        variant="outline"
                        size="icon"
                        aria-label={`Previous ${PERIOD_NOUNS[period]}`}
                        onClick={() => setAnchor((a) => stepAnchor(a, period, -1))}
                    >
                        <ChevronLeft size={16} />
                    </Button>
                    <span className="min-w-0 flex-1 truncate text-center text-sm font-medium md:min-w-56 md:flex-none">{rangeLabel}</span>
                    <Button
                        variant="outline"
                        size="icon"
                        aria-label={`Next ${PERIOD_NOUNS[period]}`}
                        onClick={() => setAnchor((a) => stepAnchor(a, period, 1))}
                    >
                        <ChevronRight size={16} />
                    </Button>
                    <Button variant="ghost" onClick={() => setAnchor(todayKey())}>
                        Today
                    </Button>
                </div>
            </div>

            </SalesPinnedHeader>

            {isLoading && (
                <p className="py-12 text-center text-sm text-muted-foreground">Loading…</p>
            )}

            {!isLoading && !hasAnything && (
                <div className="rounded-lg border border-dashed border-border px-6 py-12 text-center">
                    <p className="font-medium">
                        No sales recorded this {PERIOD_NOUNS[period]}
                    </p>
                    {/*
                      The line under the heading follows the button. Telling
                      someone to "add a day's sales" and then giving them no way
                      to do it reads as a broken page rather than as a permission
                      they do not have.
                    */}
                    <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
                        {canEditSales
                            ? "Add a day’s sales and the weekly, fortnightly and monthly totals all fill in on their own."
                            : "Nothing has been entered for this period yet."}
                    </p>
                    {canEditSales && (
                        <Button className="mt-4" onClick={() => openAdd(todayKey(), { pickDate: true })}>
                            <Plus size={16} /> Add daily sales
                        </Button>
                    )}
                </div>
            )}

            {!isLoading && summary && hasAnything && (
                <>
                    {/* Phone: one agenda of day cards for both views; no
                        sideways-scrolling table, no thumb-sized calendar boxes. */}
                    <div className="md:hidden">
                        <SalesAgenda
                            summary={summary}
                            recordsByDate={records.byDate}
                            waitingByDate={waitingByDate}
                            onAdd={canEditSales ? openAdd : undefined}
                            onEditDay={canEditSales ? openEditDay : undefined}
                            onDelete={canDeleteSales ? records.requestDelete : undefined}
                        />
                    </div>
                    <div className="hidden md:block">
                        {viewMode === "calendar" ? (
                            <SalesCalendar
                                summary={summary}
                                recordsByDate={records.byDate}
                                waitingByDate={waitingByDate}
                                onAdd={canEditSales ? openAdd : undefined}
                                onEdit={canEditSales ? openEdit : undefined}
                                onDelete={canDeleteSales ? records.requestDelete : undefined}
                            />
                        ) : (
                            <SalesGrid
                                summary={summary}
                                recordsByDate={records.byDate}
                                waitingByDate={waitingByDate}
                                onAdd={canEditSales ? openAdd : undefined}
                                onEditDay={canEditSales ? openEditDay : undefined}
                                onDelete={canDeleteSales ? records.requestDelete : undefined}
                            />
                        )}
                    </div>
                </>
            )}

            {/* The dialog always gets the whole day. Add on a day that already
                has clerks opens those rows plus a fresh one; Edit opens them
                with the clicked clerk focused and "Add another clerk" under it. */}
            <ShiftFormDialog
                tradingDate={formDate}
                // The page-level button is "record a new sale", so it opens
                // blank even when today already has clerks — those stay, and
                // the form says so. A row's Add or Edit opens that day's rows.
                records={formDate && !pickDate ? records.byDate.get(formDate) ?? [] : []}
                existingForDate={(d) => records.byDate.get(d) ?? []}
                focusShiftId={focusShiftId}
                startWithNewRow={formMode === "add"}
                canDelete={canDeleteSales}
                allowDateChange={pickDate}
                onClose={closeForm}
            />

            {/*
              One confirmation for every delete on the page, whichever view
              raised it. The copy is built from the records themselves rather
              than from where they were clicked, so a cell, a row and a whole day
              all explain themselves without three near-identical modals.
            */}
            <ConfirmationModal
                isOpen={!!records.pending}
                onClose={records.cancelDelete}
                onConfirm={records.confirmDelete}
                title={
                    records.pending && records.pending.length === 1
                        ? "Delete this entry?"
                        : `Delete ${records.pending?.length ?? 0} entries?`
                }
                description={
                    records.pending ? (
                        <>
                            {records.pending.length === 1
                                ? `${records.pending[0].operator_label} on ${tradingDateSentence(records.pending[0].trading_date)}`
                                : `${records.pending.length} clerk entries${pendingDate ? ` on ${tradingDateSentence(pendingDate)}` : ""}`}
                            , totalling {formatCurrency(pendingTotal)}. The totals will be
                            recalculated without {records.pending.length === 1 ? "it" : "them"}.
                            This cannot be undone.
                        </>
                    ) : null
                }
                confirmLabel={
                    records.pending && records.pending.length === 1 ? "Delete entry" : "Delete entries"
                }
                isLoading={records.isDeleting}
            />
        </DashboardLayout>
    );
}
