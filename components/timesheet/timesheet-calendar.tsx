"use client";

import * as React from "react";
import { cn, formatDecimalHours } from "@/lib/utils";
import { RefreshCcw, CalendarDays, X, Search, ArrowUpDown, Check } from "lucide-react";
import {
    DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { getRangeLabel, isWeekend, isToday } from "@/lib/calendar-period";
import { hasWarning } from "./timesheet-flags";
import { formatStoredTime, type TimesheetRecord } from "./timesheet-table";
import type { TimesheetPeriod } from "./timesheet-range-picker";

/* ============================================
   TimesheetCalendar — employees down, days across

   Same shell as components/attendance/attendance-calendar, sharing
   lib/calendar-period so the two views can never disagree about which
   fortnight it is. The cells differ: a timesheet cell shows the hours and their
   approval state, not clock-in/out sessions.

   The period controls used to live here. They now belong to the page
   (TimesheetRangePicker), because the list view and the overview cards share
   the same span — this grid just receives the `dates` and draws them.
   ============================================ */

interface CalendarEmployee {
    employee_id: string;
    first_name: string;
    last_name: string;
    role_title?: string;
}

interface TimesheetCalendarProps {
    records: TimesheetRecord[];
    employees: CalendarEmployee[];
    loading?: boolean;
    onCellClick?: (ts: TimesheetRecord) => void;
    /**
     * Bulk selection, mirroring the list view. Omit all three to render the grid
     * read-only — which is what the employee view wants.
     *
     * Selection was list-only, so an operator who works in the calendar had to
     * switch views to approve a fortnight in one go. The grid is the better
     * surface for that: it is where you can see that Tuesday is the only day
     * still pending across the whole team.
     */
    selectedIds?: Set<string>;
    onToggleSelect?: (id: string) => void;
    /** Set or unset a whole batch at once — used by the per-employee checkbox. */
    onSelectMany?: (ids: string[], selected: boolean) => void;
    /**
     * Whether a record can be selected at all. The rule (approved rows are
     * locked, a manager cannot decide their own) belongs to the page, not here —
     * this view only asks.
     */
    canSelect?: (ts: TimesheetRecord) => boolean;
    /**
     * The days to draw, resolved by the page from its range picker. Owning
     * them there is what lets the list, the cards and this grid agree.
     */
    dates: string[];
    /** Names the span in copy ("another week") and sets the cell density. */
    period: TimesheetPeriod;
    /** The page's TimesheetRangePicker, drawn where the old controls were. */
    rangeControls?: React.ReactNode;
    /**
     * Filters currently narrowing `records`, so they can be seen and undone.
     *
     * The status and employee filters live inside the DataTable's toolbar, which
     * this view replaces — so filtering the list to Rejected and switching to
     * Calendar left the filter applied with no control anywhere on screen
     * showing it. An empty month then read as "nobody worked", when it meant
     * "nothing rejected".
     */
    activeFilters?: Array<{ label: string; onClear: () => void }>;
    /**
     * The page's own filter controls (status, employee), rendered in this view's
     * toolbar. They are the SAME nodes the list view puts in its DataTable
     * toolbar, so the two views cannot drift apart — and it means the filters
     * can be changed here, not just seen and cleared.
     */
    filters?: React.ReactNode;
}

/**
 * Colour carries the status, but never alone — the cell always states the hours,
 * the legend below names each colour, and every cell's tooltip spells the status
 * out in words.
 *
 * These are tinted from the ACCENT tokens, not the `-light` ones. The `-light`
 * tokens are already at 95–97% lightness — near white — and these were then
 * knocked back to 30–40% opacity on top of that, so approved, pending and
 * rejected all resolved to very nearly the same white cell with a hairline
 * border. The status was, in practice, invisible.
 *
 * Text uses the `-fg` tokens for the same reason it does on the badges: the raw
 * accent on a pale tint of itself does not reach 4.5:1.
 *
 * The borders carry a trailing `!`. app/globals.css declares
 *   * { border-color: hsl(var(--border)); }
 * OUTSIDE any cascade layer, and unlayered rules beat layered ones — so it wins
 * against every Tailwind border-color utility in the app, and these three
 * borders were all rendering as the same grey. Fixing that globally (moving the
 * rule into `@layer base`) would switch on ~324 dormant coloured borders across
 * every page at once, which is a much bigger change than this one; the override
 * is scoped here until that is done deliberately.
 */
/**
 * Collapse whitespace before comparing or matching.
 *
 * The stored names carry stray spaces — "JASMIN  ckz" is a real row — and a
 * space sorts BEFORE any letter, so a plain localeCompare put "JASMIN  ckz"
 * ahead of "jasmin bank" and the A–Z sort looked broken. Searching has the same
 * problem: typing "jasmin b" would never match "jasmin  bank".
 */
type SortKey = "name" | "hours-desc" | "hours-asc";

/** Declared once so the trigger's aria-label and the menu cannot disagree. */
const SORT_OPTIONS: Array<{ key: SortKey; label: string }> = [
    { key: "name", label: "Name (A–Z)" },
    { key: "hours-desc", label: "Most hours" },
    { key: "hours-asc", label: "Fewest hours" },
];

const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
const fullName = (e: { first_name: string; last_name: string }) =>
    `${e.first_name ?? ""} ${e.last_name ?? ""}`.replace(/\s+/g, " ").trim();

const STATUS_CELL: Record<string, string> = {
    approved: "bg-[hsl(var(--success))]/15 text-[hsl(var(--success-fg))] border-[hsl(var(--success))]/60!",
    pending: "bg-[hsl(var(--warning))]/20 text-[hsl(var(--warning-fg))] border-[hsl(var(--warning))]/70!",
    rejected: "bg-[hsl(var(--danger))]/15 text-[hsl(var(--danger-fg))] border-[hsl(var(--danger))]/60!",
};

export function TimesheetCalendar({
    records,
    employees,
    loading,
    onCellClick,
    selectedIds,
    onToggleSelect,
    onSelectMany,
    canSelect,
    dates,
    period,
    rangeControls,
    activeFilters,
    filters,
}: TimesheetCalendarProps) {
    /**
     * Search and sort are the calendar's own, not the list's.
     *
     * The list gets these from DataTable, which this view replaces — so in
     * calendar mode there was no way to find one person in a long roster or to
     * bring the biggest weeks to the top. They operate on the employee ROWS,
     * which is the only axis a grid of employees-by-days can meaningfully sort.
     */
    const [search, setSearch] = React.useState("");
    const [sortKey, setSortKey] = React.useState<SortKey>("name");
    /** Collapsed to an icon until asked for, exactly as the list view's does. */
    const [showSearch, setShowSearch] = React.useState(false);

    /** One lookup per employee+date rather than scanning the list per cell. */
    const byCell = React.useMemo(() => {
        const map = new Map<string, TimesheetRecord>();
        for (const ts of records) {
            map.set(`${ts.employee_id}|${String(ts.date).slice(0, 10)}`, ts);
        }
        return map;
    }, [records]);

    /**
     * Only employees with something IN VIEW — an empty grid of names is noise.
     *
     * This used to test membership in `records` as a whole, which is the list
     * the page already has for every date. Land on a week with no timesheets and
     * you got a full grid of names and dots instead of the empty state, looking
     * exactly like a week where everyone was rostered off.
     */
    const employeeTotal = React.useCallback(
        (employeeId: string) =>
            dates.reduce((sum, d) => sum + (byCell.get(`${employeeId}|${d}`)?.actual_hours ?? 0), 0),
        [dates, byCell]
    );

    const visibleEmployees = React.useMemo(() => {
        const inRange = new Set<string>();
        for (const d of dates) {
            for (const e of employees) {
                if (byCell.has(`${e.employee_id}|${d}`)) inRange.add(e.employee_id);
            }
        }

        const term = norm(search);
        const rows = employees.filter(e => {
            if (!inRange.has(e.employee_id)) return false;
            if (!term) return true;
            // Role title too, so "chef" finds the kitchen without knowing names.
            return norm(`${e.first_name} ${e.last_name} ${e.role_title ?? ""}`).includes(term);
        });

        // Sorted copy — never sort the `employees` prop in place.
        return [...rows].sort((a, b) => {
            if (sortKey === "name") {
                return fullName(a).localeCompare(fullName(b));
            }
            const diff = employeeTotal(a.employee_id) - employeeTotal(b.employee_id);
            return sortKey === "hours-desc" ? -diff : diff;
        });
    }, [employees, byCell, dates, search, sortKey, employeeTotal]);

    /** How many rows the search hid, so a short grid is never a silent filter. */
    const hiddenBySearch = React.useMemo(() => {
        if (!search.trim()) return 0;
        const inRange = new Set<string>();
        for (const d of dates) {
            for (const e of employees) {
                if (byCell.has(`${e.employee_id}|${d}`)) inRange.add(e.employee_id);
            }
        }
        return inRange.size - visibleEmployees.length;
    }, [search, employees, byCell, dates, visibleEmployees.length]);

    /**
     * More than a week across and the cells lose their second line. Decided
     * from the dates rather than the period name so a 5-day custom range gets
     * the roomy cells and a 20-day one does not.
     */
    const compact = dates.length > 7;
    const rangeLabel = getRangeLabel(dates);
    const periodNoun = period === "custom" ? "range" : period;

    /** Selection is on only when the page handed us everything it needs. */
    const selectable = !!selectedIds && !!onToggleSelect && !!canSelect;

    /**
     * The selectable records for one employee IN THE VISIBLE RANGE.
     *
     * Range-scoped on purpose: the row checkbox is drawn at the head of a row of
     * this fortnight's cells, so it must mean "this fortnight" and not "every
     * timesheet this person has ever had that happens to be in `records`".
     */
    const rowSelectableIds = React.useCallback(
        (employeeId: string) => {
            if (!canSelect) return [];
            const ids: string[] = [];
            for (const d of dates) {
                const ts = byCell.get(`${employeeId}|${d}`);
                if (ts && canSelect(ts)) ids.push(ts.timesheet_id);
            }
            return ids;
        },
        [dates, byCell, canSelect]
    );

    /**
     * Every selectable record ON SCREEN — visible employees crossed with the
     * visible days.
     *
     * Scoped to `visibleEmployees` rather than to every employee, so a search
     * that narrows the grid to one person narrows what the header checkbox
     * claims too. A control that says "select all" while three quarters of the
     * rows are hidden by a search is describing something nobody can see.
     */
    const allSelectableIds = React.useMemo(
        () => visibleEmployees.flatMap(e => rowSelectableIds(e.employee_id)),
        [visibleEmployees, rowSelectableIds]
    );

    const pickedCount = selectedIds
        ? allSelectableIds.filter(id => selectedIds.has(id)).length
        : 0;
    const allPicked = allSelectableIds.length > 0 && pickedCount === allSelectableIds.length;

    return (
        <div className="space-y-4">
            {/* The page's range picker, when it wants it drawn here rather than
                above both views. */}
            {rangeControls}

            {/* Toolbar — search, sort and the page's filters, all icon-first.
                The search collapses to an icon and expands over the row on tap,
                the same interaction the list view uses, so the two views behave
                identically. Sort is a menu rather than a select so the trigger
                can be an icon while the options keep full labels. */}
            <div className="flex items-center gap-2">
                {showSearch ? (
                    <div className="flex w-full items-center gap-2">
                        <div className="relative flex-1">
                            <Search
                                size={16}
                                aria-hidden="true"
                                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[hsl(var(--muted-foreground))]"
                            />
                            <input
                                type="text"
                                value={search}
                                onChange={e => setSearch(e.target.value)}
                                placeholder="Search employee or role…"
                                aria-label="Search employees in this calendar"
                                autoFocus
                                className="flex h-11 w-full rounded-lg border border-[hsl(var(--input))] bg-transparent py-2 pl-9 pr-3 text-sm transition-all placeholder:text-[hsl(var(--muted-foreground))] focus:border-[hsl(var(--brand))] focus:outline-none focus:ring-2 focus:ring-[hsl(var(--ring))]/20"
                            />
                        </div>
                        <button
                            onClick={() => { setShowSearch(false); setSearch(""); }}
                            aria-label="Close search"
                            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-[hsl(var(--border))] text-[hsl(var(--muted-foreground))] transition-colors hover:text-[hsl(var(--foreground))]"
                        >
                            <X size={18} aria-hidden="true" />
                        </button>
                    </div>
                ) : (
                    <>
                        <button
                            onClick={() => setShowSearch(true)}
                            aria-label="Search employees"
                            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-[hsl(var(--border))] bg-transparent text-[hsl(var(--muted-foreground))] transition-colors hover:text-[hsl(var(--foreground))]"
                        >
                            <Search size={18} aria-hidden="true" />
                        </button>

                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <button
                                    aria-label={`Sort employees: ${SORT_OPTIONS.find(o => o.key === sortKey)!.label}`}
                                    className={cn(
                                        "flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border transition-colors",
                                        // Non-default sort is marked, so a reordered
                                        // grid is never unexplained.
                                        sortKey === "name"
                                            ? "border-[hsl(var(--border))] text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                                            : "border-[hsl(var(--brand))]/40 bg-[hsl(var(--brand-light))]/40 text-[hsl(var(--brand))]"
                                    )}
                                >
                                    <ArrowUpDown size={18} aria-hidden="true" />
                                </button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="start" className="w-48 rounded-xl shadow-xl">
                                {SORT_OPTIONS.map(opt => (
                                    <DropdownMenuItem
                                        key={opt.key}
                                        onClick={() => setSortKey(opt.key)}
                                        className={cn(
                                            "flex cursor-pointer items-center justify-between rounded-lg py-2 transition-all",
                                            sortKey === opt.key && "bg-[hsl(var(--brand-light))]/50 text-[hsl(var(--brand))]"
                                        )}
                                    >
                                        <span className="font-medium">{opt.label}</span>
                                        {sortKey === opt.key && <Check size={14} aria-hidden="true" />}
                                    </DropdownMenuItem>
                                ))}
                            </DropdownMenuContent>
                        </DropdownMenu>

                        {filters && <div className="flex items-center gap-1.5">{filters}</div>}
                    </>
                )}
            </div>

            {/* Truncation is never silent — say what the search removed. */}
            {hiddenBySearch > 0 && (
                <span role="status" className="block text-xs text-[hsl(var(--muted-foreground))]">
                    {visibleEmployees.length} shown · {hiddenBySearch} hidden by search
                </span>
            )}

            {/* Only when the real controls are not here — otherwise the status
                button already shows what it is set to and chips just repeat it. */}
            {!filters && activeFilters && activeFilters.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs text-[hsl(var(--muted-foreground))]">Filtered by</span>
                    {activeFilters.map(f => (
                        <button
                            key={f.label}
                            onClick={f.onClear}
                            aria-label={`Clear filter: ${f.label}`}
                            className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[hsl(var(--brand))]/40 bg-[hsl(var(--brand-light))]/50 px-3 text-xs font-semibold text-[hsl(var(--brand))] transition-colors hover:bg-[hsl(var(--brand-light))]"
                        >
                            {f.label}
                            <X size={12} aria-hidden="true" />
                        </button>
                    ))}
                </div>
            )}

            {/* Grid */}
            <div className="relative overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] shadow-sm">
                {loading && (
                    <div className="absolute inset-0 z-20 flex items-center justify-center bg-[hsl(var(--card))]/60 backdrop-blur-[1px]">
                        <RefreshCcw className="h-8 w-8 animate-spin text-[hsl(var(--brand))]" aria-hidden="true" />
                    </div>
                )}

                {visibleEmployees.length === 0 && !loading ? (
                    <div className="p-12 text-center">
                        <CalendarDays size={40} className="mx-auto mb-3 text-[hsl(var(--muted-foreground))]" aria-hidden="true" />
                        {/* Names the period rather than saying "this period": the
                            operator has just paged somewhere, and which week they
                            landed on is the thing they need told back. */}
                        <p className="font-medium text-[hsl(var(--foreground))]">
                            {activeFilters && activeFilters.length > 0
                                ? `No timesheets match your filters for ${rangeLabel}`
                                : `No timesheets for ${rangeLabel}`}
                        </p>
                        <p className="mt-1 text-sm text-[hsl(var(--muted-foreground))]">
                            {activeFilters && activeFilters.length > 0
                                ? "Clear a filter above, or look at another period."
                                : period === "custom"
                                    ? "Change the dates above to look at another range."
                                    : `Use the arrows to look at another ${periodNoun}, or Today to come back.`}
                        </p>
                    </div>
                ) : (
                    // Horizontal scroll rather than a squeezed grid — a month is 31
                    // columns and will never fit a phone.
                    <div className="overflow-x-auto">
                        {/* Selection widens every day column by a checkbox. A month
                            is 31 of them, so without the extra minimum the box and
                            the hours fight over ~28px and the hours lose. */}
                        <table
                            className={cn(
                                "w-full border-collapse",
                                compact
                                    ? (selectable ? "min-w-350" : "min-w-275")
                                    : (selectable ? "min-w-190" : "min-w-160")
                            )}
                        >
                            <thead>
                                <tr className="border-b border-[hsl(var(--border))] bg-[hsl(var(--muted))]/30">
                                    {/* Constrained so the slack goes to the day cells.
                                        Left to size themselves, Employee and Total took
                                        746px of a 1318px week — 57% of the grid for two
                                        labels, with the actual data squeezed into what
                                        was left. */}
                                    <th
                                        scope="col"
                                        className={cn(
                                            "sticky left-0 z-10 bg-[hsl(var(--muted))]/30 px-2 py-2 text-left text-[10px] font-black uppercase tracking-wider text-[hsl(var(--muted-foreground))] backdrop-blur sm:px-3",
                                            // Phone shows the avatar alone in 48px; a row
                                            // checkbox needs its own 24px beside it, or the
                                            // two overlap in the one column that cannot
                                            // scroll out of the way.
                                            selectable
                                                ? "w-18 min-w-18 sm:w-44 sm:min-w-44"
                                                : "w-12 min-w-12 sm:w-40 sm:min-w-40"
                                        )}
                                    >
                                        {/*
                                          Select-all lives in the corner cell, at the head of
                                          the column of per-employee checkboxes it summarises.

                                          Without it the grid had no way to take everything:
                                          the bulk bar's `Select all` only exists once a first
                                          cell has been ticked, so selecting the period meant
                                          hunting for any one cell to make the bar appear. That
                                          is the list view's habit, where a long single column
                                          makes the first row easy to find — a grid has no
                                          obvious first cell.
                                        */}
                                        <span className="flex items-center gap-1.5 sm:gap-2">
                                            {selectable && (
                                                <label
                                                    className={cn(
                                                        "-my-2 flex h-11 w-6 shrink-0 items-center justify-center",
                                                        allSelectableIds.length === 0
                                                            ? "cursor-not-allowed opacity-25"
                                                            : "cursor-pointer"
                                                    )}
                                                    title={
                                                        allSelectableIds.length === 0
                                                            ? "Nothing selectable in this period"
                                                            : `Select all ${allSelectableIds.length} timesheet${allSelectableIds.length === 1 ? "" : "s"} in ${rangeLabel}`
                                                    }
                                                >
                                                    <input
                                                        type="checkbox"
                                                        checked={allPicked}
                                                        disabled={allSelectableIds.length === 0}
                                                        ref={el => { if (el) el.indeterminate = pickedCount > 0 && !allPicked; }}
                                                        onChange={() => onSelectMany?.(allSelectableIds, !allPicked)}
                                                        aria-label={`Select all timesheets in ${rangeLabel}`}
                                                        className="h-3.5 w-3.5 cursor-pointer rounded border-[hsl(var(--border))] accent-[hsl(var(--brand))] disabled:cursor-not-allowed"
                                                    />
                                                </label>
                                            )}
                                            <span className="sr-only sm:not-sr-only">Employee</span>
                                        </span>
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
                                                    "px-1 py-2 text-center text-[10px] font-bold",
                                                    isWeekend(d) && "bg-[hsl(var(--muted))]/50",
                                                    isToday(d) && "text-[hsl(var(--brand))]"
                                                )}
                                            >
                                                <span className="block text-[hsl(var(--muted-foreground))]">{dow}</span>
                                                <span className={cn("block", isToday(d) && "font-black")}>{Number(dd)}</span>
                                            </th>
                                        );
                                    })}
                                    <th scope="col" className="w-16 min-w-16 px-2 py-2 text-right text-[10px] font-black uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                                        Total
                                    </th>
                                </tr>
                            </thead>

                            <tbody>
                                {visibleEmployees.map(emp => (
                                    <tr key={emp.employee_id} className="border-b border-[hsl(var(--border))] last:border-0">
                                        {/* Phone: the avatar IS the row label. A month is
                                            31 columns, and 160px of name left the day cells
                                            fighting over what was left. The full name stays
                                            in the accessibility tree and in the tooltip, so
                                            nothing is lost — only the pixels. */}
                                        <th
                                            scope="row"
                                            title={`${emp.first_name} ${emp.last_name}${emp.role_title ? ` · ${emp.role_title}` : ""}`}
                                            className={cn(
                                                "sticky left-0 z-10 bg-[hsl(var(--card))] px-2 py-2 text-left text-xs font-semibold sm:px-3",
                                                selectable
                                                    ? "w-18 max-w-18 sm:w-44 sm:max-w-44"
                                                    : "w-12 max-w-12 sm:w-40 sm:max-w-40"
                                            )}
                                        >
                                            <span className="flex items-center gap-1.5 sm:gap-2">
                                                {selectable && (() => {
                                                    // "Everything of this person's, this period" —
                                                    // the row the box sits at the head of, and
                                                    // nothing outside it.
                                                    const ids = rowSelectableIds(emp.employee_id);
                                                    const picked = ids.filter(id => selectedIds!.has(id)).length;
                                                    const all = ids.length > 0 && picked === ids.length;

                                                    return (
                                                        <label
                                                            className={cn(
                                                                "-my-2 flex h-11 w-6 shrink-0 items-center justify-center",
                                                                ids.length === 0
                                                                    ? "cursor-not-allowed opacity-25"
                                                                    : "cursor-pointer"
                                                            )}
                                                            title={
                                                                ids.length === 0
                                                                    ? "Nothing selectable for this person in this period"
                                                                    : `Select ${emp.first_name}'s ${ids.length} timesheet${ids.length === 1 ? "" : "s"} in view`
                                                            }
                                                        >
                                                            <input
                                                                type="checkbox"
                                                                checked={all}
                                                                disabled={ids.length === 0}
                                                                // Partly-picked rows say so, rather than
                                                                // showing empty and un-ticking on click.
                                                                ref={el => { if (el) el.indeterminate = picked > 0 && !all; }}
                                                                onChange={() => onSelectMany?.(ids, !all)}
                                                                aria-label={`Select all timesheets for ${emp.first_name} ${emp.last_name} in ${rangeLabel}`}
                                                                className="h-3.5 w-3.5 cursor-pointer rounded border-[hsl(var(--border))] accent-[hsl(var(--brand))] disabled:cursor-not-allowed"
                                                            />
                                                        </label>
                                                    );
                                                })()}
                                                <span
                                                    aria-hidden="true"
                                                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[hsl(var(--brand-light))] text-[10px] font-bold text-[hsl(var(--brand))]"
                                                >
                                                    {`${emp.first_name?.[0] ?? ""}${emp.last_name?.[0] ?? ""}`.toUpperCase() || "??"}
                                                </span>
                                                <span className="sr-only truncate sm:not-sr-only">
                                                    {emp.first_name} {emp.last_name}
                                                </span>
                                            </span>
                                        </th>

                                        {dates.map(d => {
                                            const ts = byCell.get(`${emp.employee_id}|${d}`);

                                            if (!ts) {
                                                return (
                                                    <td
                                                        key={d}
                                                        className={cn("px-1 py-1.5", isWeekend(d) && "bg-[hsl(var(--muted))]/30")}
                                                    >
                                                        <span className="block text-center text-[10px] text-[hsl(var(--muted-foreground))]/40">·</span>
                                                    </td>
                                                );
                                            }

                                            const warn = hasWarning(ts.flags);
                                            const allowed = selectable && canSelect!(ts);
                                            const picked = allowed && selectedIds!.has(ts.timesheet_id);

                                            /**
                                             * The cell used to say only the hours. A manager
                                             * approving a week wants the comparison that
                                             * decides it — worked against rostered — without
                                             * opening every cell. The arrow carries the
                                             * direction in every density; the times need the
                                             * room a week view has.
                                             */
                                            const worked = Number(ts.actual_hours ?? 0);
                                            const rostered = Number(ts.rostered_hours ?? 0);
                                            const variance = rostered > 0 ? worked - rostered : 0;
                                            const over = variance > 1 / 60;
                                            const under = variance < -1 / 60;
                                            const span = ts.actual_start && ts.actual_end
                                                ? `${formatStoredTime(ts.actual_start)}–${formatStoredTime(ts.actual_end)}`
                                                : null;
                                            const tooltipParts: string[] = [
                                                `${emp.first_name} ${emp.last_name}${emp.role_title ? ` (${emp.role_title})` : ""}`,
                                                `Rostered: ${rostered > 0 ? formatDecimalHours(rostered) : "0m"}${ts.rostered_start && ts.rostered_end ? ` (${formatStoredTime(ts.rostered_start)}–${formatStoredTime(ts.rostered_end)})` : ""}`,
                                                `Worked: ${formatDecimalHours(worked)}${span ? ` (${span})` : ""}`,
                                            ];
                                            if (Number(ts.break_hours ?? 0) > 0) {
                                                tooltipParts.push(`Break: ${formatDecimalHours(ts.break_hours)}`);
                                            }
                                            if (over) {
                                                tooltipParts.push(`Vs Roster: +${formatDecimalHours(variance)} over roster`);
                                            } else if (under) {
                                                tooltipParts.push(`Vs Roster: −${formatDecimalHours(-variance)} under roster`);
                                            } else if (rostered > 0) {
                                                tooltipParts.push("Vs Roster: Matched with roster");
                                            }
                                            tooltipParts.push(`Status: ${ts.status ?? "pending"}`);
                                            if (ts.flags) tooltipParts.push(`Flags: ${ts.flags}`);
                                            if (ts.notes) tooltipParts.push(`Notes: ${ts.notes}`);
                                            const tooltip = tooltipParts.join("\n");

                                            return (
                                                <td
                                                    key={d}
                                                    className={cn("px-1 py-1.5", isWeekend(d) && "bg-[hsl(var(--muted))]/30")}
                                                >
                                                    {/* Checkbox BESIDE the chip, not on top of it.
                                                        Overlaying it in a 28px cell would have covered
                                                        the hours, which is the one thing every cell
                                                        exists to show. */}
                                                    <div className="flex items-center gap-0.5">
                                                        {allowed && (
                                                             <input
                                                                type="checkbox"
                                                                checked={picked}
                                                                onChange={() => onToggleSelect!(ts.timesheet_id)}
                                                                aria-label={`Select timesheet for ${emp.first_name} ${emp.last_name} on ${d}`}
                                                                className="h-3 w-3 shrink-0 cursor-pointer rounded border-[hsl(var(--border))] accent-[hsl(var(--brand))]"
                                                            />
                                                        )}
                                                        <button
                                                            onClick={() => onCellClick?.(ts)}
                                                            title={tooltip}
                                                            aria-label={tooltipParts.join(" · ")}
                                                            className={cn(
                                                                "min-w-0 flex-1 rounded-md border px-1 py-1 text-center text-[10px] font-bold tabular-nums transition-transform active:scale-95 group",
                                                                STATUS_CELL[ts.status ?? "pending"] ?? STATUS_CELL.pending,
                                                                warn && "ring-1 ring-inset ring-[hsl(var(--warning))]"
                                                            )}
                                                        >
                                                            <div className="flex flex-col items-center gap-0.5">
                                                                <span className="font-bold tabular-nums flex items-center gap-0.5 w-full justify-center text-[10px] leading-tight">
                                                                    <span className="text-[8px] font-bold opacity-60 shrink-0">WR:</span>
                                                                    <span>{formatDecimalHours(worked)}</span>
                                                                    {(over || under) && (
                                                                        <span className="font-black text-[8px]" aria-hidden="true">
                                                                            {over ? "▲" : "▼"}
                                                                        </span>
                                                                    )}
                                                                    {warn && <span className="text-[9px] text-[hsl(var(--warning-fg))]" aria-hidden="true">!</span>}
                                                                </span>

                                                                <span className={cn(
                                                                    "font-bold tabular-nums flex items-center gap-0.5 w-full justify-center text-[10px] leading-tight",
                                                                    rostered > 0 ? "opacity-75" : "text-amber-600 opacity-80"
                                                                )}>
                                                                    <span className="text-[8px] font-bold opacity-60 shrink-0">RH:</span>
                                                                    <span>{rostered > 0 ? formatDecimalHours(rostered) : "0m"}</span>
                                                                </span>

                                                                {!compact && span && (
                                                                    <span className="hidden sm:block text-[9px] font-medium leading-tight opacity-70 truncate max-w-full">
                                                                        {span}
                                                                    </span>
                                                                )}
                                                            </div>
                                                        </button>
                                                    </div>
                                                </td>
                                            );
                                        })}

                                        <td className="px-2 py-2 text-right text-xs font-black tabular-nums text-[hsl(var(--brand))]">
                                            {formatDecimalHours(employeeTotal(emp.employee_id))}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>

            {/* Colour is not the only carrier of meaning, so the key is stated. */}
            <div className="flex flex-wrap items-center gap-3 text-[10px] text-[hsl(var(--muted-foreground))]">
                {(["approved", "pending", "rejected"] as const).map(s => (
                    <span key={s} className="flex items-center gap-1.5">
                        <span className={cn("h-3 w-3 rounded border", STATUS_CELL[s])} aria-hidden="true" />
                        <span className="capitalize">{s}</span>
                    </span>
                ))}
                <span className="flex items-center gap-1.5">
                    <span className="h-3 w-3 rounded border ring-1 ring-inset ring-[hsl(var(--warning))]" aria-hidden="true" />
                    <span>! has a warning</span>
                </span>
                <span className="flex items-center gap-1.5">
                    <span aria-hidden="true" className="font-black">▲</span>
                    <span>over roster</span>
                </span>
                <span className="flex items-center gap-1.5">
                    <span aria-hidden="true" className="font-black">▼</span>
                    <span>under roster</span>
                </span>
            </div>
        </div>
    );
}
