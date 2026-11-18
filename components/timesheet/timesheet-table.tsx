"use client";

import * as React from "react";
import { DataTable, type Column } from "@/components/ui/data-table";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn, formatDecimalHours } from "@/lib/utils";
import { TimesheetFlags, TimesheetFlagsCompact, hasWarning } from "./timesheet-flags";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { CheckCircle, XCircle, Pencil, Lock, CalendarDays, CalendarCheck, MoreHorizontal, LockOpen } from "lucide-react";
import type { TimeSheet } from "@/types/database";

/* ============================================
   TimesheetTable — one view, three roles, mobile first

   Replaces a hand-rolled expanding accordion duplicated across the owner,
   manager and employee pages. That layout put Hours and Gross Pay behind
   `hidden sm:flex` and the flags behind a tap, so on a phone — where staff
   actually use this — the two numbers a timesheet exists to show were invisible
   and the warnings never appeared at all.
   ============================================ */

export interface TimesheetRecord extends TimeSheet {
    Employee?: {
        first_name: string;
        last_name: string;
        role_title: string;
    } | null;
}

export type TimesheetRole = "owner" | "manager" | "employee";

interface TimesheetTableProps {
    records: TimesheetRecord[];
    role: TimesheetRole;
    loading?: boolean;
    /** Employee_id of the viewer, so a manager's own rows are not treated as redacted. */
    viewerEmployeeId?: string | null;
    onRowClick?: (ts: TimesheetRecord) => void;
    onApprove?: (ts: TimesheetRecord) => void;
    onReject?: (ts: TimesheetRecord) => void;
    onEdit?: (ts: TimesheetRecord) => void;
    onUnapprove?: (ts: TimesheetRecord) => void;
    /** Replace this row's worked hours with its rostered shift (confirmed by the page). */
    onMatchRoster?: (ts: TimesheetRecord) => void;
    /** The search box's text, so the page's summary cards can follow it. */
    onSearchChange?: (search: string) => void;
    filters?: React.ReactNode;
    actions?: React.ReactNode;
    emptyMessage?: string;
    /**
     * Scrolls the table body instead of the page, so the metrics, tabs and
     * filters stay put. Matches `app/owner/attendance` and `app/owner/employees`.
     */
    maxHeight?: string;
    /**
     * Bulk selection. Omit both to hide the checkboxes entirely — the employee
     * view has nothing to select for.
     */
    selectedIds?: Set<string>;
    onToggleSelect?: (id: string) => void;
    /**
     * Header select-all. `selectableCount` is every row in view a bulk action
     * could touch (all pages, after filters and search); `onToggleAll(true)`
     * selects them, `false` clears.
     */
    selectableCount?: number;
    onToggleAll?: (select: boolean) => void;
}

/** The fields the search box looks in; the page's cards use the same test. */
export const TIMESHEET_SEARCH_KEYS = ["employee_name", "date", "flags", "notes"] as const;

/** Does this record match the search box text? Same rule as DataTable's search. */
export function matchesTimesheetSearch(ts: TimesheetRecord, search: string): boolean {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    const row: Record<string, unknown> = { ...ts, employee_name: employeeName(ts) };
    return TIMESHEET_SEARCH_KEYS.some(key => String(row[key] ?? "").toLowerCase().includes(q));
}

/**
 * Which rows a bulk action can actually touch.
 *
 * Approved rows are locked and a manager cannot decide on their own timesheet,
 * so offering a checkbox on those would let someone select twelve records, press
 * Approve and be told three were skipped. Better not to offer them.
 */
export function isSelectable(
    ts: TimesheetRecord,
    role: TimesheetRole,
    viewerEmployeeId?: string | null
): boolean {
    if (role === "employee") return false;
    if (ts.status === "approved") return false;
    if (role === "manager" && viewerEmployeeId && ts.employee_id === viewerEmployeeId) return false;
    return true;
}

/* ── Formatting ─────────────────────────────────────────── */

/**
 * `actual_start` / `rostered_start` are `time without time zone` columns holding
 * BUSINESS-LOCAL wall clock ("07:00:00") — the engine writes them through
 * `getTimeInTimezone`.
 *
 * The pages previously did `new Date(\`${date}T${time}\`)` and then reformatted
 * with `timeZone: businessTimezone`. That parses a local string in the BROWSER's
 * zone and converts it again, so anyone whose device zone differs from the venue
 * saw times shifted by the offset between them. The value is already local:
 * display it, do not convert it.
 */
export function formatStoredTime(time: string | null | undefined): string {
    if (!time) return "—";
    const match = /^(\d{2}):(\d{2})/.exec(String(time));
    return match ? `${match[1]}:${match[2]}` : "—";
}

/**
 * A start–end pair, collapsed when there is nothing to show.
 *
 * Rendering the two ends independently produced "— – —" on every absent row —
 * three dashes that read as data. A missing pair is one em dash; a half-recorded
 * pair still shows the end that exists, because "08:27 – —" is the actual
 * finding (they clocked in and never clocked out).
 */
export function formatTimeRange(
    start: string | null | undefined,
    end: string | null | undefined
): string {
    if (!start && !end) return "—";
    return `${formatStoredTime(start)} – ${formatStoredTime(end)}`;
}

/**
 * `date` is a plain `date` column ("2026-08-06"). `new Date("2026-08-06")`
 * parses as UTC midnight, so `toLocaleDateString` renders the PREVIOUS day for
 * anyone behind UTC. Split the parts instead — a calendar date has no instant.
 */
export function formatCalendarDate(
    date: string,
    opts: Intl.DateTimeFormatOptions = { weekday: "short", day: "numeric", month: "short" }
): string {
    const [y, m, d] = String(date).slice(0, 10).split("-").map(Number);
    if (!y || !m || !d) return String(date);
    return new Intl.DateTimeFormat("en-AU", opts).format(new Date(y, m - 1, d));
}

const employeeName = (ts: TimesheetRecord) =>
    ts.Employee ? `${ts.Employee.first_name} ${ts.Employee.last_name}` : `${ts.employee_id?.slice(0, 8)}…`;

const employeeInitials = (ts: TimesheetRecord) =>
    ts.Employee
        ? `${ts.Employee.first_name?.[0] ?? ""}${ts.Employee.last_name?.[0] ?? ""}`.toUpperCase()
        : "??";

/* ── Row actions ────────────────────────────────────────── */

type ActionHandlers = Pick<
    TimesheetTableProps,
    "role" | "viewerEmployeeId" | "onApprove" | "onReject" | "onEdit" | "onUnapprove" | "onMatchRoster"
>;

/**
 * LOAD-BEARING. `DataTable` puts its onClick on the row, so a click on any
 * control in a cell bubbles up and opens the detail dialog on top of whatever
 * the control did. That is the stacked-dialog bug from the visitor log — every
 * control in a row stops propagation.
 */
const stopRow = (e: React.SyntheticEvent) => e.stopPropagation();

/**
 * The Actions cell: Approve as the one always-visible button, everything else
 * in a "More actions" menu.
 *
 * It used to be Edit, Reject and Approve as three 44px buttons, plus a divider,
 * which with the notes chips pushed the table into a horizontal scroll. Approve
 * stays out because it is what this screen is for; Edit, Match roster hours and
 * Reject are one click further, with Reject last and in the danger tone so it
 * is never the item the pointer lands on by accident.
 */
function RowActions({
    ts, role, viewerEmployeeId, onApprove, onReject, onEdit, onUnapprove, onMatchRoster, compact,
}: ActionHandlers & {
    ts: TimesheetRecord;
    /**
     * Phone layout: render the single primary action only.
     *
     * Three 44px buttons on a 390px card left 72px for the employee name, so
     * every name in the list was clipped. Reject, Edit and Match roster live in
     * the detail sheet, which the card already opens.
     */
    compact?: boolean;
}) {
    const isApproved = ts.status === "approved";
    const who = `${employeeName(ts)} on ${formatCalendarDate(ts.date)}`;

    /**
     * A manager may correct their own hours but not approve or reject them —
     * the API enforces this with a 403, so those are not offered.
     */
    const isOwnRecord = !!viewerEmployeeId && ts.employee_id === viewerEmployeeId;
    const canDecide = !(role === "manager" && isOwnRecord);
    const hasRoster = ts.rostered_hours != null && Number(ts.rostered_hours) > 0;

    if (isApproved) {
        // The route returns 409 on editing an approved timesheet, so there is
        // nothing to offer but Reopen, and only to an owner.
        return (
            <div className="flex items-center justify-end">
                {role === "owner" && onUnapprove ? (
                    <Button
                        size="sm"
                        variant="ghost"
                        onClick={e => { stopRow(e); onUnapprove(ts); }}
                        className={cn(
                            "gap-1.5 text-xs text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
                            compact ? "h-11 w-11 p-0" : "h-9 w-9 p-0 xl:w-auto xl:px-2"
                        )}
                        aria-label={`Reopen timesheet for ${who}`}
                        title="Approved and locked. Reopen to edit."
                    >
                        <LockOpen size={compact ? 18 : 14} aria-hidden="true" />
                        {!compact && <span className="hidden xl:inline">Reopen</span>}
                    </Button>
                ) : (
                    <span
                        className="inline-flex h-9 items-center gap-1.5 px-2 text-xs text-[hsl(var(--muted-foreground))]"
                        title="Approved timesheets are locked. An owner can reopen it for editing."
                    >
                        <Lock size={14} aria-hidden="true" />
                        <span className={compact ? "sr-only" : "hidden xl:inline"}>Locked</span>
                    </span>
                )}
            </div>
        );
    }

    // Phone: approve is the one action worth a permanent slot.
    if (compact) {
        return canDecide && onApprove ? (
            <Button size="sm" variant="ghost" onClick={e => { stopRow(e); onApprove(ts); }}
                className="h-11 w-11 shrink-0 p-0 text-[hsl(var(--success))]"
                aria-label={`Approve timesheet for ${who}`}>
                <CheckCircle size={18} aria-hidden="true" />
            </Button>
        ) : null;
    }

    const showMenu = !!onEdit || !!onMatchRoster || (canDecide && !!onReject);

    return (
        <div className="flex items-center justify-end gap-1">
            {canDecide && onApprove ? (
                /* Keeps the bright accent: as an icon it only has to clear 3:1
                   (it measures 3.8), and the saturated green is what makes it
                   findable at a glance down a column. */
                <Button
                    size="sm"
                    variant="ghost"
                    onClick={e => { stopRow(e); onApprove(ts); }}
                    className="h-9 w-9 p-0 text-[hsl(var(--success))] hover:bg-[hsl(var(--success-light))]"
                    aria-label={`Approve timesheet for ${who}`}
                    title="Approve"
                >
                    <CheckCircle size={17} aria-hidden="true" />
                </Button>
            ) : !canDecide ? (
                <span
                    className="inline-flex h-9 items-center px-1.5 text-xs text-[hsl(var(--muted-foreground))]"
                    title="You cannot approve your own timesheet. An owner must review it."
                >
                    Owner review
                </span>
            ) : null}

            {showMenu && (
                <DropdownMenu modal={false}>
                    <DropdownMenuTrigger asChild>
                        <Button
                            size="sm"
                            variant="ghost"
                            onClick={stopRow}
                            className="h-9 w-9 p-0 text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] data-[state=open]:bg-[hsl(var(--muted))] data-[state=open]:text-[hsl(var(--foreground))]"
                            aria-label={`More actions for ${who}`}
                            title="More actions"
                        >
                            <MoreHorizontal size={17} aria-hidden="true" />
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-56" onClick={stopRow}>
                        {onEdit && (
                            <DropdownMenuItem onSelect={() => onEdit(ts)} className="h-9 cursor-pointer">
                                <Pencil size={15} aria-hidden="true" className="text-[hsl(var(--muted-foreground))]" />
                                Edit hours
                            </DropdownMenuItem>
                        )}
                        {onMatchRoster && (
                            <DropdownMenuItem
                                onSelect={() => onMatchRoster(ts)}
                                disabled={!hasRoster}
                                className="cursor-pointer items-start py-2"
                            >
                                <CalendarCheck size={15} aria-hidden="true" className="mt-0.5 text-[hsl(var(--muted-foreground))]" />
                                <span className="min-w-0">
                                    <span className="block">Match roster hours</span>
                                    <span className="block text-xs text-[hsl(var(--muted-foreground))]">
                                        {hasRoster
                                            ? `Use the rostered ${formatTimeRange(ts.rostered_start, ts.rostered_end)}`
                                            : "No rostered shift to match"}
                                    </span>
                                </span>
                            </DropdownMenuItem>
                        )}
                        {canDecide && onReject && (
                            <>
                                {(onEdit || onMatchRoster) && <DropdownMenuSeparator />}
                                <DropdownMenuItem
                                    onSelect={() => onReject(ts)}
                                    className="h-9 cursor-pointer text-[hsl(var(--danger-fg))] focus:bg-[hsl(var(--danger-light))] focus:text-[hsl(var(--danger-fg))]"
                                >
                                    <XCircle size={15} aria-hidden="true" />
                                    Reject
                                </DropdownMenuItem>
                            </>
                        )}
                    </DropdownMenuContent>
                </DropdownMenu>
            )}
        </div>
    );
}

/* ── Component ──────────────────────────────────────────── */

export function TimesheetTable({
    records,
    role,
    loading,
    viewerEmployeeId,
    onRowClick,
    onApprove,
    onReject,
    onEdit,
    onUnapprove,
    onMatchRoster,
    onSearchChange,
    filters,
    actions,
    emptyMessage = "No timesheets for this period",
    maxHeight = "calc(100vh - 430px)",
    selectedIds,
    onToggleSelect,
    selectableCount = 0,
    onToggleAll,
}: TimesheetTableProps) {
    const showEmployee = role !== "employee";
    const canAct = role === "owner" || role === "manager";
    const selectable = !!selectedIds && !!onToggleSelect;

    /**
     * The checkbox stops propagation for the same reason every row action does:
     * DataTable's onClick sits on the row, so without this, ticking a box would
     * also open the detail dialog over the top.
     */
    const SelectBox = ({ ts }: { ts: TimesheetRecord }) => {
        if (!selectable) return null;

        const allowed = isSelectable(ts, role, viewerEmployeeId);
        const checked = selectedIds!.has(ts.timesheet_id);

        return (
            <label
                onClick={e => e.stopPropagation()}
                className={cn(
                    "flex h-11 w-11 shrink-0 items-center justify-center",
                    allowed ? "cursor-pointer" : "cursor-not-allowed opacity-30"
                )}
                title={allowed ? undefined : "Approved timesheets are locked, and you cannot decide on your own."}
            >
                <input
                    type="checkbox"
                    checked={checked}
                    disabled={!allowed}
                    onChange={() => onToggleSelect!(ts.timesheet_id)}
                    aria-label={`Select timesheet for ${employeeName(ts)} on ${formatCalendarDate(ts.date)}`}
                    /* Small box, full-size target. The 44px `label` around it
                       is what a finger hits; the box itself only has to be
                       readable, and at h-4 it was the heaviest thing in a row
                       of 12px text. Shrinking the target instead would have
                       been the wrong half to cut. */
                    className="h-3.5 w-3.5 cursor-pointer rounded border-[hsl(var(--border))] accent-[hsl(var(--brand))] disabled:cursor-not-allowed"
                />
            </label>
        );
    };

    /**
     * Select-all in the header, where a table's select-all is expected, rather
     * than in the floating bar that only appears after the first tick. Covers
     * every selectable row in view (all pages, after filters and search), and
     * is part-ticked when only some are.
     */
    const selectedInView = selectedIds?.size ?? 0;
    const allChecked = selectableCount > 0 && selectedInView >= selectableCount;
    const someChecked = selectedInView > 0 && !allChecked;
    const headerBoxRef = React.useRef<HTMLInputElement>(null);
    React.useEffect(() => {
        if (headerBoxRef.current) headerBoxRef.current.indeterminate = someChecked;
    }, [someChecked]);

    const headerSelect = onToggleAll ? (
        <label
            className={cn(
                "-my-2 flex h-11 w-11 shrink-0 items-center justify-center",
                selectableCount === 0 ? "cursor-not-allowed opacity-30" : "cursor-pointer"
            )}
            title={selectableCount === 0 ? "Nothing here can be selected: approved timesheets are locked." : undefined}
        >
            <input
                ref={headerBoxRef}
                type="checkbox"
                checked={allChecked}
                disabled={selectableCount === 0}
                onChange={() => onToggleAll(!allChecked)}
                aria-label={allChecked ? "Clear selection" : `Select all ${selectableCount} timesheets`}
                className="h-3.5 w-3.5 cursor-pointer rounded border-[hsl(var(--border))] accent-[hsl(var(--brand))] disabled:cursor-not-allowed"
            />
        </label>
    ) : undefined;

    /**
     * The API nulls `gross_pay` for a manager viewing someone else's record.
     * Rendering that as "$0.00" is indistinguishable from a genuinely unpaid
     * shift, so redacted values show an em dash instead.
     */
    const payCell = (ts: TimesheetRecord) => {
        const redacted = ts.gross_pay === null || ts.gross_pay === undefined;
        if (redacted) {
            return <span className="text-[hsl(var(--muted-foreground))]" title="Not visible to your role">—</span>;
        }
        return <span className="tabular-nums">${Number(ts.gross_pay).toFixed(2)}</span>;
    };

    const columns: Column<TimesheetRecord>[] = [
        ...(selectable
            ? [{
                key: "select",
                label: "",
                header: headerSelect,
                className: "w-11 pr-0",
                render: (ts: TimesheetRecord) => <SelectBox ts={ts} />,
            } as Column<TimesheetRecord>]
            : []),
        ...(showEmployee
            ? [{
                // Sorts and searches on the flattened `employee_name` below —
                // DataTable reads row keys directly and cannot see into the
                // embedded Employee object.
                key: "employee_name",
                label: "Employee",
                sortable: true,
                className: "px-3 xl:px-4",
                render: (ts: TimesheetRecord) => (
                    <div className="flex items-center gap-2.5 min-w-0">
                        {/* The initials repeat the name; below xl their 42px is
                            what keeps the Actions column on screen beside the sidebar. */}
                        <span aria-hidden="true" className="hidden h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))] text-xs font-bold xl:flex">
                            {employeeInitials(ts)}
                        </span>
                        <span className="min-w-0">
                            <span className="block truncate font-medium">{employeeName(ts)}</span>
                            {ts.Employee?.role_title && (
                                <span className="block truncate text-xs text-[hsl(var(--muted-foreground))]">
                                    {ts.Employee.role_title}
                                </span>
                            )}
                        </span>
                    </div>
                ),
            } as Column<TimesheetRecord>]
            : []),
        {
            key: "date",
            label: "Date",
            sortable: true,
            className: "px-3 xl:px-4",
            render: ts => (
                <span className="whitespace-nowrap">
                    {formatCalendarDate(ts.date, { weekday: "short", day: "numeric", month: "short" })}
                </span>
            ),
        },
        {
            // Rostered and Actual were two columns; side by side they cost
            // ~260px of a row that already ran off the screen. Stacked, the
            // clock times lead and the roster sits under them as the reference,
            // which is also the order the comparison is read in.
            key: "actual",
            label: "Shift",
            className: "px-3 xl:px-4",
            render: ts => (
                <span className="block whitespace-nowrap leading-tight">
                    <span className="block tabular-nums">{formatTimeRange(ts.actual_start, ts.actual_end)}</span>
                    <span className="block text-xs tabular-nums text-[hsl(var(--muted-foreground))]">
                        {ts.rostered_start || ts.rostered_end
                            ? `Rostered ${formatTimeRange(ts.rostered_start, ts.rostered_end)}`
                            : "Not rostered"}
                    </span>
                </span>
            ),
        },
        {
            key: "actual_hours",
            label: "Hours",
            sortable: true,
            // Tabular figures so the column does not jitter between rows.
            className: "px-3 text-right xl:px-4",
            render: ts => (
                <span className="tabular-nums font-semibold">{formatDecimalHours(ts.actual_hours)}</span>
            ),
        },
        {
            key: "gross_pay",
            label: "Gross",
            sortable: true,
            className: "px-3 text-right xl:px-4",
            render: payCell,
        },
        {
            key: "status",
            label: "Status",
            sortable: true,
            className: "px-3 xl:px-4",
            render: ts => <StatusBadge status={ts.status || "pending"} />,
        },
        {
            key: "flags",
            label: "Notes",
            className: "px-3 xl:px-4",
            render: ts => <TimesheetFlagsCompact flags={ts.flags} />,
        },
        ...(canAct
            ? [{
                key: "actions",
                label: "Actions",
                header: <span className="sr-only">Actions</span>,
                className: "w-24 pl-2 pr-3 text-right xl:pr-4",
                render: (ts: TimesheetRecord) => (
                    <RowActions
                        ts={ts}
                        role={role}
                        viewerEmployeeId={viewerEmployeeId}
                        onApprove={onApprove}
                        onReject={onReject}
                        onEdit={onEdit}
                        onUnapprove={onUnapprove}
                        onMatchRoster={onMatchRoster}
                    />
                ),
            } as Column<TimesheetRecord>]
            : []),
    ];

    /**
     * The mobile card is the PRIMARY view — this is where the work actually gets
     * reviewed, so everything that matters is visible without a tap: who, when,
     * the times, the hours, the status and any warning.
     *
     * Deliberately COMPACT. The first version stacked four blocks with `gap-3`
     * and a bordered action row, which ran to roughly 180px a record — barely two
     * on screen at a time. This is one dense line plus a meta line, with a third
     * only when there is a warning to show, so a fortnight can be scanned by
     * scrolling rather than paging.
     */
    const mobileCard = (ts: TimesheetRecord) => {
        const warn = hasWarning(ts.flags);
        const showPay = ts.gross_pay !== null && ts.gross_pay !== undefined;

        return (
            <div className={cn(
                "flex flex-col gap-1 px-3 py-2 transition-colors active:bg-[hsl(var(--muted))]/30",
                warn && "border-l-4 border-l-[hsl(var(--warning))]"
            )}>
                {/* Line 1 — identity, the hours, and the primary action. */}
                <div className="flex items-center gap-2">
                    <SelectBox ts={ts} />

                    <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-bold leading-tight text-[hsl(var(--foreground))]">
                            {showEmployee
                                ? employeeName(ts)
                                : formatCalendarDate(ts.date, { weekday: "long", day: "numeric", month: "long" })}
                        </p>
                    </div>

                    <span className="shrink-0 text-sm font-black tabular-nums text-[hsl(var(--brand))]">
                        {formatDecimalHours(ts.actual_hours)}
                    </span>

                    {canAct && (
                        <RowActions
                            compact
                            ts={ts}
                            role={role}
                            viewerEmployeeId={viewerEmployeeId}
                            onApprove={onApprove}
                            onReject={onReject}
                            onEdit={onEdit}
                            onUnapprove={onUnapprove}
                        />
                    )}
                </div>

                {/* Line 2 — everything else on one line, separated by dots. */}
                <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-[hsl(var(--muted-foreground))]">
                    {showEmployee && (
                        <>
                            <span className="font-semibold uppercase tracking-wide">
                                {formatCalendarDate(ts.date, { weekday: "short", day: "numeric", month: "short" })}
                            </span>
                            <span aria-hidden="true">·</span>
                        </>
                    )}
                    <span className="tabular-nums">
                        {formatTimeRange(ts.actual_start, ts.actual_end)}
                    </span>
                    {showPay && (
                        <>
                            <span aria-hidden="true">·</span>
                            <span className="font-semibold tabular-nums">${Number(ts.gross_pay).toFixed(2)}</span>
                        </>
                    )}
                    <StatusBadge status={ts.status || "pending"} className="ml-auto px-2 py-0 text-[10px]" />
                </div>

                {/* Line 3 — only when the engine flagged something. */}
                <TimesheetFlags flags={ts.flags} max={2} />
            </div>
        );
    };

    // Flattened so DataTable can sort and search on the employee's name — it
    // reads row keys directly and cannot reach into the embedded Employee object.
    const rows = React.useMemo(
        () => records.map(ts => ({ ...ts, employee_name: employeeName(ts) })),
        [records]
    );

    return (
        <DataTable
            columns={columns}
            data={rows}
            loading={loading}
            searchable
            searchPlaceholder="Search by employee, date or note…"
            searchKeys={[...TIMESHEET_SEARCH_KEYS]}
            onSearchChange={onSearchChange}
            emptyMessage={emptyMessage}
            emptyIcon={<CalendarDays size={40} aria-hidden="true" />}
            onRowClick={onRowClick}
            mobileCardRender={mobileCard}
            filters={filters}
            actions={actions}
            // 10 per page and an internally-scrolling body, matching
            // app/owner/attendance and app/owner/employees.
            pageSize={10}
            maxHeight={maxHeight}
        />
    );
}
