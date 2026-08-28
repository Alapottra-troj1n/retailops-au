"use client";

import React, { useState, useMemo, useEffect, useCallback } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { DashboardLayout } from "@/components/layout";
import { MetricCard } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
    DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
    Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter
} from "@/components/ui/dialog";
import { apiGet, apiPut, apiPost, apiPatch } from "@/lib/api-client";
import { useAuth } from "@/hooks/use-auth";
import { toast } from "sonner";
import {
    CheckCircle, Clock, DollarSign, FileText, ChevronDown, Hourglass, Zap, Filter, X,
    List as ListIcon, CalendarRange, CalendarCheck,
} from "lucide-react";
import { cn, formatDecimalHours } from "@/lib/utils";
import {
    TimesheetTable, type TimesheetRecord, formatCalendarDate, formatStoredTime, isSelectable,
} from "@/components/timesheet/timesheet-table";
import { TimesheetBulkBar } from "@/components/timesheet/timesheet-bulk-bar";
import { TimesheetConfirm, type PendingAction } from "@/components/timesheet/timesheet-confirm";
import { TimesheetCalendar } from "@/components/timesheet/timesheet-calendar";
import { generateDateRange, type CalendarPeriod } from "@/lib/calendar-period";
import { TimesheetDetailDialog } from "@/components/timesheet/timesheet-detail-dialog";
import type { TimesheetStatus } from "@/types/database";

/* ── Types ─────────────────────────────────────────────── */

interface EmployeeOption {
    employee_id: string;
    first_name: string;
    last_name: string;
    role_title: string;
}

type StatusKey = "all" | "pending" | "approved" | "rejected";

/** What PATCH /api/timesheets/bulk answers with — see that route for the rules. */
interface BulkResult {
    updated: number;
    skipped: Array<{ timesheet_id: string; reason: string }>;
}

const STATUS_OPTIONS: { key: StatusKey; label: string }[] = [
    { key: "all", label: "All" },
    { key: "pending", label: "Pending" },
    { key: "approved", label: "Approved" },
    { key: "rejected", label: "Rejected" },
];

const ROLE = "manager" as const;

/* ── Page Component ────────────────────────────────────── */

export default function ManagerTimesheetsPage() {
    const queryClient = useQueryClient();
    const { user } = useAuth();

    const [statusFilter, setStatusFilter] = useState<StatusKey>("all");
    const [employeeFilter, setEmployeeFilter] = useState<string>("all");
    const [detailTs, setDetailTs] = useState<TimesheetRecord | null>(null);

    // Calendar state lives here so the chosen period and week survive switching
    // back and forth between the two views.
    const [viewMode, setViewMode] = useState<"list" | "calendar">("list");
    const [calendarPeriod, setCalendarPeriod] = useState<CalendarPeriod>("week");
    const [calendarAnchor, setCalendarAnchor] = useState<Date>(() => new Date());
    const viewerEmployeeId = user?.employee_id;
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());


    // Every approve / reject / reopen / bulk action funnels through this one
    // piece of state and one dialog, rather than each firing its mutation the
    // moment it is pressed.
    const [confirmAction, setConfirmAction] = useState<PendingAction | null>(null);

    const [generateOpen, setGenerateOpen] = useState(false);
    const [genStartDate, setGenStartDate] = useState("");
    const [genEndDate, setGenEndDate] = useState("");
    const [genEmployeeId, setGenEmployeeId] = useState("");
    /** Second step inside the Generate dialog — see the footer below. */
    const [genConfirming, setGenConfirming] = useState(false);

    const [editOpen, setEditOpen] = useState(false);
    const [editingTs, setEditingTs] = useState<TimesheetRecord | null>(null);
    const [editHours, setEditHours] = useState("");
    const [editNotes, setEditNotes] = useState("");
    const [editStatus, setEditStatus] = useState<TimesheetStatus>("pending");
    /**
     * Were the hours in the field put there by "Match roster"?
     *
     * It decides what SAVE sends, not just what the box says. Matching the
     * roster means the worked window becomes the rostered one and the break is
     * cleared — the same write the bulk action makes — so the two paths cannot
     * mean two different things by the same words. Typing in the field clears
     * this: once the number is the operator's own, the rostered window behind it
     * is no longer what it describes.
     */
    const [editFromRoster, setEditFromRoster] = useState(false);

    useEffect(() => {
        if (!generateOpen) {
            setGenStartDate("");
            setGenEndDate("");
            setGenEmployeeId("");
            setGenConfirming(false);
        }
    }, [generateOpen]);

    useEffect(() => {
        if (!editOpen) {
            setEditingTs(null);
            setEditHours("");
            setEditNotes("");
            setEditStatus("pending");
            setEditFromRoster(false);
        }
    }, [editOpen]);

    /* ── Queries ────────────────────────────────────────── */

    const { data: timesheets = [], isLoading } = useQuery({
        queryKey: ["timesheets"],
        queryFn: () => apiGet<TimesheetRecord[]>("/timesheets"),
    });

    const { data: employees = [] } = useQuery({
        queryKey: ["employees"],
        queryFn: () => apiGet<EmployeeOption[]>("/employees"),
    });

    /* ── Mutations ──────────────────────────────────────── */

    const statusMutation = useMutation({
        mutationFn: ({ id, status }: { id: string; status: TimesheetStatus }) =>
            apiPut(`/timesheets/${id}`, { status }),
        onSuccess: () => {
            toast.success("Timesheet updated");
            queryClient.invalidateQueries({ queryKey: ["timesheets"] });
        },
        onError: (err: Error) => toast.error(err.message),
    });

    const generateMutation = useMutation({
        mutationFn: (data: { start_date: string; end_date: string; employee_id?: string }) =>
            apiPost("/timesheets/generate", data),
        onSuccess: (data: unknown) => {
            const count = Array.isArray(data) ? data.length : 0;
            if (count > 0) {
                toast.success(`Generated or updated ${count} timesheet${count === 1 ? "" : "s"}`);
            } else {
                toast.info("No attendance logs or rostered shifts found for that period");
            }
            queryClient.invalidateQueries({ queryKey: ["timesheets"] });
            setGenerateOpen(false);
        },
        onError: (err: Error) => toast.error(err.message),
    });

    const editMutation = useMutation({
        mutationFn: ({ id, ...body }: {
            id: string;
            actual_hours?: number;
            notes?: string;
            status?: TimesheetStatus;
            // Sent only by "Match roster" — see handleSaveEdit.
            actual_start?: string;
            actual_end?: string;
            break_hours?: number;
        }) => apiPut(`/timesheets/${id}`, body),
        onSuccess: () => {
            toast.success("Timesheet adjusted");
            queryClient.invalidateQueries({ queryKey: ["timesheets"] });
            setEditOpen(false);
        },
        onError: (err: Error) => toast.error(err.message),
    });

    /* ── Derived state ──────────────────────────────────── */

    // Search and sorting live inside DataTable; only the tab and employee
    // filters are the page's concern.
    const filtered = useMemo(() => {
        let list = timesheets;
        if (statusFilter !== "all") list = list.filter(t => t.status === statusFilter);
        if (employeeFilter !== "all") list = list.filter(t => t.employee_id === employeeFilter);
        return list;
    }, [timesheets, statusFilter, employeeFilter]);

    const counts: Record<StatusKey, number> = {
        all: timesheets.length,
        pending: timesheets.filter(t => t.status === "pending").length,
        approved: timesheets.filter(t => t.status === "approved").length,
        rejected: timesheets.filter(t => t.status === "rejected").length,
    };

    const totalHours = timesheets.reduce((s, t) => s + (t.actual_hours || 0), 0);
    const totalGrossPay = timesheets
        .filter(t => t.status === "approved")
        .reduce((s, t) => s + (t.gross_pay || 0), 0);

    const uniqueEmployees = useMemo(() => {
        const map = new Map<string, string>();
        timesheets.forEach(t => {
            if (t.Employee && t.employee_id) {
                map.set(t.employee_id, `${t.Employee.first_name} ${t.Employee.last_name}`);
            }
        });
        return Array.from(map, ([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
    }, [timesheets]);


    /* ── Bulk selection ─────────────────────────────────── */

    const canSelect = useCallback(
        (t: TimesheetRecord) => isSelectable(t, ROLE, viewerEmployeeId),
        [viewerEmployeeId]
    );

    /**
     * The days the calendar is currently showing.
     *
     * Computed here rather than read back out of the calendar, because the page
     * already owns the anchor and the period that produce it — and `Select all`
     * has to mean the same span the operator is looking at.
     */
    const calendarDates = useMemo(
        () => generateDateRange(calendarAnchor, calendarPeriod),
        [calendarAnchor, calendarPeriod]
    );

    /**
     * Only rows a bulk action could actually change — approved records are
     * locked, and a manager cannot decide on their own.
     *
     * Scoped to the VISIBLE period in calendar mode. `filtered` spans everything
     * fetched, so without this `Select all 240` was offered while a single week
     * was on screen, and Approve would then have acted on ten weeks the operator
     * never saw.
     */
    const selectableIds = useMemo(() => {
        const inView =
            viewMode === "calendar"
                ? (() => {
                    const days = new Set(calendarDates);
                    return filtered.filter(t => days.has(String(t.date).slice(0, 10)));
                })()
                : filtered;
        return inView.filter(canSelect).map(t => t.timesheet_id);
    }, [filtered, canSelect, viewMode, calendarDates]);

    /**
     * What a bulk action will actually touch.
     *
     * Derived rather than pruned in an effect: filters change, the period is
     * paged, a record gets approved and stops being selectable — and in every
     * one of those cases a record the operator can no longer see must not be
     * acted on by a button they can. Intersecting at render makes that true at
     * all times, with no window where the count says one thing and the write
     * does another. The raw `selectedIds` keeps the ticks, so paging back
     * restores them rather than silently discarding the work.
     */
    const effectiveSelected = useMemo(() => {
        const allowed = new Set(selectableIds);
        return new Set([...selectedIds].filter(id => allowed.has(id)));
    }, [selectedIds, selectableIds]);

    const toggleSelect = (id: string) => {
        setSelectedIds(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id); else next.add(id);
            return next;
        });
    };

    /** Set or unset a whole batch — the calendar's per-employee row checkbox. */
    const selectMany = (ids: string[], selected: boolean) => {
        setSelectedIds(prev => {
            const next = new Set(prev);
            for (const id of ids) {
                if (selected) next.add(id); else next.delete(id);
            }
            return next;
        });
    };

    const bulkMutation = useMutation({
        mutationFn: (status: TimesheetStatus) =>
            apiPatch<BulkResult>("/timesheets/bulk", { timesheet_ids: [...effectiveSelected], status }),
        onSuccess: (data: BulkResult) => {
            // The route reports partial success rather than hiding it, so the
            // operator is never told "45 approved" when three were locked.
            const updated = data?.updated ?? 0;
            const skipped = data?.skipped?.length ?? 0;

            if (updated === 0) {
                toast.info("Nothing changed — every selected timesheet is already in that state or is locked.");
            } else if (skipped > 0) {
                toast.success(`${updated} updated. ${skipped} skipped (locked, or your own).`);
            } else {
                toast.success(`${updated} timesheet${updated === 1 ? "" : "s"} updated`);
            }

            queryClient.invalidateQueries({ queryKey: ["timesheets"] });
            setSelectedIds(new Set());
        },
        onError: (err: Error) => toast.error(err.message),
    });

    /**
     * Match the selection to the roster.
     *
     * Shares the bulk mutation's reporting shape, because the operator's question
     * is the same one — "did all of them go through?" — and a partial result is
     * the normal case here: a fortnight almost always contains a day with no
     * rostered shift behind it.
     */
    const matchRosterMutation = useMutation({
        mutationFn: () =>
            apiPost<BulkResult>("/timesheets/bulk/match-roster", {
                timesheet_ids: [...effectiveSelected],
            }),
        onSuccess: (data: BulkResult) => {
            const updated = data?.updated ?? 0;
            const skipped = data?.skipped?.length ?? 0;

            if (updated === 0) {
                toast.info("Nothing changed — none of the selected timesheets has a roster to match, or they are locked.");
            } else if (skipped > 0) {
                toast.success(`${updated} matched to the roster. ${skipped} skipped (locked, or no rostered shift).`);
            } else {
                toast.success(`${updated} timesheet${updated === 1 ? "" : "s"} matched to the roster`);
            }

            queryClient.invalidateQueries({ queryKey: ["timesheets"] });
            setSelectedIds(new Set());
        },
        onError: (err: Error) => toast.error(err.message),
    });

    /* ── Handlers ───────────────────────────────────────── */

    const openEditDialog = (ts: TimesheetRecord) => {
        setEditingTs(ts);
        setEditHours(ts.actual_hours?.toString() ?? "");
        setEditNotes(ts.notes ?? "");
        setEditStatus(ts.status || "pending");
        setEditFromRoster(false);
        setEditOpen(true);
    };

    /** Fill the hours field from the rostered shift, and remember that it was. */
    const applyRosteredHours = () => {
        if (!editingTs?.rostered_hours) return;
        setEditHours(String(editingTs.rostered_hours));
        setEditFromRoster(true);
    };

    /**
     * Step one: validate, then show the summary. Generate rewrites every
     * pending timesheet in the span, so the operator gets to see the span it
     * read from the two date fields before it runs.
     */
    const handleGenerateClick = () => {
        if (!genStartDate || !genEndDate) return toast.error("Please select start and end dates");
        if (genStartDate > genEndDate) return toast.error("Start date must be before end date");
        setGenConfirming(true);
    };

    const handleGenerate = () => {
        generateMutation.mutate({
            start_date: genStartDate,
            end_date: genEndDate,
            ...(genEmployeeId ? { employee_id: genEmployeeId } : {}),
        });
    };

    /** Inclusive day count across the chosen span, for the summary line. */
    const genDayCount = useMemo(() => {
        if (!genStartDate || !genEndDate) return 0;
        const [ys, ms, ds] = genStartDate.split("-").map(Number);
        const [ye, me, de] = genEndDate.split("-").map(Number);
        if (!ys || !ye) return 0;
        const diff = Date.UTC(ye, me - 1, de) - Date.UTC(ys, ms - 1, ds);
        return Math.floor(diff / 86_400_000) + 1;
    }, [genStartDate, genEndDate]);

    const genEmployeeLabel = genEmployeeId
        ? employees.find(e => e.employee_id === genEmployeeId)
            ? `${employees.find(e => e.employee_id === genEmployeeId)!.first_name} ${employees.find(e => e.employee_id === genEmployeeId)!.last_name}`
            : "the selected employee"
        : "all employees";

    /**
     * The single point where a confirmed decision becomes a write. Everything
     * upstream only ever sets `confirmAction`, so there is no path from a
     * button press straight to a mutation.
     */
    const runConfirmed = (action: PendingAction) => {
        switch (action.kind) {
            case "approve":
                statusMutation.mutate({ id: action.ts.timesheet_id, status: "approved" });
                break;
            case "reject":
                statusMutation.mutate({ id: action.ts.timesheet_id, status: "rejected" });
                break;
            case "reopen":
                statusMutation.mutate({ id: action.ts.timesheet_id, status: "pending" });
                break;
            case "bulk-approve":
                bulkMutation.mutate("approved");
                break;
            case "bulk-reject":
                bulkMutation.mutate("rejected");
                break;
            case "bulk-match-roster":
                matchRosterMutation.mutate();
                break;
        }
        setConfirmAction(null);
    };

    const handleSaveEdit = () => {
        if (!editingTs) return;
        editMutation.mutate({
            id: editingTs.timesheet_id,
            actual_hours: editHours ? parseFloat(editHours) : undefined,
            notes: editNotes || undefined,
            status: editStatus,
            /**
             * Matching the roster moves the WINDOW too, not only the total.
             *
             * Sending hours alone would leave the record priced from whatever
             * the clock captured — and on an Absent day, which is the case this
             * button exists for, there is no captured window at all, so the API
             * has nothing to price against and the pay would stay at zero while
             * the hours read eight. The break goes with it because
             * `rostered_hours` is a raw span; see the bulk route's note.
             */
            ...(editFromRoster
                ? {
                    actual_start: editingTs.rostered_start ?? undefined,
                    actual_end: editingTs.rostered_end ?? undefined,
                    break_hours: 0,
                }
                : {}),
        });
    };

    /* ── Render ──────────────────────────────────────────── */

    /**
     * One set of filter controls, handed to whichever view is on screen.
     *
     * The list gets them through DataTable's toolbar and the calendar through
     * its own — same nodes, same state, so the two views cannot drift apart and
     * the filters stay changeable in calendar mode rather than only clearable.
     * Only one view is mounted at a time, so the ids inside are never duplicated.
     */
    const filterControls = (
        <>
                        {/* Status lives in the table's filter bar, matching
                            app/owner/employees. Tabs cost a whole row of vertical
                            space on a phone and pushed the records below the fold;
                            the counts they carried are preserved on each option. */}
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                {/* The label was hidden below `sm`, so on a phone an
                                    active Pending filter looked identical to All —
                                    the chip showed a count, which is not the state.
                                    Once filtered, the state is always named. */}
                                <Button
                                    variant="outline"
                                    aria-label={`Status filter: ${STATUS_OPTIONS.find(o => o.key === statusFilter)?.label}`}
                                    className={cn(
                                        "h-9 gap-2 rounded-lg border-[hsl(var(--border))] px-3 shadow-sm shrink-0",
                                        statusFilter !== "all" && "border-[hsl(var(--brand))]/40 bg-[hsl(var(--brand-light))]/40"
                                    )}
                                >
                                    <Filter size={14} className="text-[hsl(var(--muted-foreground))]" aria-hidden="true" />
                                    <span className={cn(
                                        "font-semibold",
                                        statusFilter === "all" && "hidden sm:inline-block"
                                    )}>
                                        <span className="hidden sm:inline">Status: </span>
                                        {STATUS_OPTIONS.find(o => o.key === statusFilter)?.label}
                                    </span>
                                    <span className="ml-1 px-1.5 py-0.5 rounded-full bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))] text-[9px] font-black">
                                        {counts[statusFilter]}
                                    </span>
                                </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-48 rounded-xl shadow-xl">
                                {STATUS_OPTIONS.map(opt => (
                                    <DropdownMenuItem
                                        key={opt.key}
                                        onClick={() => setStatusFilter(opt.key)}
                                        className={cn(
                                            "flex items-center justify-between cursor-pointer rounded-lg py-2 transition-all",
                                            statusFilter === opt.key && "bg-[hsl(var(--brand-light))]/50 text-[hsl(var(--brand))]"
                                        )}
                                    >
                                        <span className="font-medium">{opt.label}</span>
                                        <span className="text-xs text-[hsl(var(--muted-foreground))]">{counts[opt.key]}</span>
                                    </DropdownMenuItem>
                                ))}
                            </DropdownMenuContent>
                        </DropdownMenu>

                        {statusFilter !== "all" && (
                            <Button
                                variant="ghost"
                                size="icon"
                                onClick={() => setStatusFilter("all")}
                                aria-label="Clear status filter"
                                className="h-9 w-9 -ml-2 shrink-0 text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                            >
                                <X size={14} aria-hidden="true" />
                            </Button>
                        )}

                        <div className="hidden lg:block h-5 w-px bg-[hsl(var(--border))] mx-1 opacity-50 shrink-0" />
                    {/* Shrinks instead of overflowing. The filter row has no
                        horizontal scroll, so on a 390px phone a fixed-width select
                        is simply cut off the end of the bar and unreachable. */}
                    <div className="relative min-w-0 flex-1 sm:flex-initial">
                        <Filter size={14} aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[hsl(var(--muted-foreground))]" />
                        <select
                            id="employee-filter"
                            aria-label="Filter by employee"
                            value={employeeFilter}
                            onChange={e => setEmployeeFilter(e.target.value)}
                            className="h-11 w-full cursor-pointer appearance-none rounded-lg border border-[hsl(var(--input))] bg-[hsl(var(--card))] pl-8 pr-8 text-sm transition-all focus:border-[hsl(var(--brand))] focus:outline-none focus:ring-2 focus:ring-[hsl(var(--ring))]/20 sm:w-auto"
                        >
                            <option value="all">All Employees</option>
                            {uniqueEmployees.map(e => (
                                <option key={e.id} value={e.id}>{e.name}</option>
                            ))}
                        </select>
                        <ChevronDown size={14} aria-hidden="true" className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[hsl(var(--muted-foreground))]" />
                    </div>
        </>
    );

    return (
        <DashboardLayout
            role="manager"
            pageTitle="Timesheets"
            pageDescription="Review, generate, and manage employee timesheets"
            actions={
                // Desktop only — the phone gets the icon button in the toolbar
                // row below, next to the view toggle.
                <Button id="generate-timesheets-btn" onClick={() => setGenerateOpen(true)} className="hidden lg:inline-flex">
                    <Zap size={16} aria-hidden="true" /> Generate Timesheets
                </Button>
            }
        >
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-4 mb-4 sm:mb-5">
                {/* On a phone these cards are icon-only, so the glyph is the whole
                    label — it has to name the measure, not just decorate it.
                    Pending was a clock (which reads as elapsed time) and Total
                    Hours was a calendar (which reads as dates): an hourglass for
                    waiting and a clock for hours put each one on the right idea,
                    and the four shapes stay distinct from each other. */}
                <MetricCard compact title="Total Timesheets" value={timesheets.length} icon={<FileText size={24} />} />
                <MetricCard compact title="Pending Approval" value={counts.pending} icon={<Hourglass size={24} />} />
                <MetricCard compact title="Total Hours" value={formatDecimalHours(totalHours)} icon={<Clock size={24} />} />
                <MetricCard compact title="Approved Gross" value={`$${totalGrossPay.toLocaleString("en-AU", { minimumFractionDigits: 2 })}`} icon={<DollarSign size={24} />} />
            </div>

            {/* Toolbar: view toggle left, Generate right.
                On a phone both are icon-only and share this row — the labelled
                Generate button used to take a full line of its own above the
                metrics, which is a lot of vertical space for one action on the
                screen where you are trying to see records. */}
            <div className="mb-4 flex items-center justify-between gap-2">
                <div className="flex items-center rounded-lg bg-[hsl(var(--muted))] p-0.5 w-fit">
                    {([["list", "List", ListIcon], ["calendar", "Calendar", CalendarRange]] as const).map(([mode, label, Icon]) => (
                        <button
                            key={mode}
                            onClick={() => setViewMode(mode)}
                            aria-pressed={viewMode === mode}
                            // The label is the accessible name once the text is
                            // hidden, and aria-pressed still carries which one
                            // is active.
                            aria-label={`${label} view`}
                            className={cn(
                                "flex h-11 w-11 items-center justify-center gap-1.5 rounded-md text-xs font-semibold transition-all",
                                "lg:h-auto lg:w-auto lg:px-3 lg:py-1.5",
                                viewMode === mode
                                    ? "bg-[hsl(var(--card))] text-[hsl(var(--foreground))] shadow-sm"
                                    : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                            )}
                        >
                            <Icon size={16} aria-hidden="true" />
                            <span className="hidden lg:inline">{label}</span>
                        </button>
                    ))}
                </div>

                <Button
                    onClick={() => setGenerateOpen(true)}
                    aria-label="Generate timesheets"
                    className="h-11 w-11 shrink-0 p-0 lg:hidden"
                >
                    <Zap size={18} aria-hidden="true" />
                </Button>
            </div>

            {viewMode === "calendar" ? (
                <TimesheetCalendar
                    records={filtered}
                    employees={employees}
                    loading={isLoading}
                    onCellClick={setDetailTs}
                    // The same selection the list has, so a fortnight can be
                    // approved from the view that shows it as a fortnight.
                    selectedIds={effectiveSelected}
                    onToggleSelect={toggleSelect}
                    onSelectMany={selectMany}
                    canSelect={canSelect}
                    period={calendarPeriod}
                    onPeriodChange={setCalendarPeriod}
                    anchor={calendarAnchor}
                    onAnchorChange={setCalendarAnchor}
                    // The same controls the list toolbar gets, so the filters can
                    // be changed here rather than only seen and cleared.
                    filters={filterControls}
                    activeFilters={[
                        ...(statusFilter !== "all" ? [{
                            label: STATUS_OPTIONS.find(o => o.key === statusFilter)!.label,
                            onClear: () => setStatusFilter("all"),
                        }] : []),
                        ...(employeeFilter !== "all" ? [{
                            label: uniqueEmployees.find(e => e.id === employeeFilter)?.name ?? "Employee",
                            onClear: () => setEmployeeFilter("all"),
                        }] : []),
                    ]}
                />
            ) : (
            <TimesheetTable
                records={filtered}
                role="manager"
                loading={isLoading}
                viewerEmployeeId={viewerEmployeeId}
                selectedIds={effectiveSelected}
                onToggleSelect={toggleSelect}
                onRowClick={setDetailTs}
                onEdit={openEditDialog}
                onApprove={ts => setConfirmAction({ kind: "approve", ts })}
                onReject={ts => setConfirmAction({ kind: "reject", ts })}
                emptyMessage={
                    statusFilter === "all"
                        ? "No timesheets yet — use Generate Timesheets to build them from attendance."
                        : `No ${statusFilter} timesheets`
                }
                filters={filterControls}
            />
            )}

            {/* Outside the view switch, because both views select now — and out
                of the flow entirely, so appearing does not move the rows it is
                describing. See the note in timesheet-bulk-bar.tsx. */}
            <TimesheetBulkBar
                selectedCount={effectiveSelected.size}
                selectableCount={selectableIds.length}
                pending={bulkMutation.isPending || matchRosterMutation.isPending}
                onApprove={() => setConfirmAction({ kind: "bulk-approve", count: effectiveSelected.size })}
                onReject={() => setConfirmAction({ kind: "bulk-reject", count: effectiveSelected.size })}
                onMatchRoster={() => setConfirmAction({ kind: "bulk-match-roster", count: effectiveSelected.size })}
                onSelectAll={() => setSelectedIds(new Set(selectableIds))}
                onClear={() => setSelectedIds(new Set())}
            />

            {/* A manager cannot decide on their own timesheet — the route 403s —
                so those handlers are withheld exactly as the row actions withhold
                the buttons. Adjusting their own hours is still allowed. */}
            <TimesheetDetailDialog
                timesheet={detailTs}
                onClose={() => setDetailTs(null)}
                onEdit={openEditDialog}
                {...(detailTs && viewerEmployeeId && detailTs.employee_id === viewerEmployeeId ? {} : {
                    onApprove: (ts: TimesheetRecord) => setConfirmAction({ kind: "approve", ts }),
                    onReject: (ts: TimesheetRecord) => setConfirmAction({ kind: "reject", ts }),
                })}
            />

            <TimesheetConfirm
                action={confirmAction}
                onCancel={() => setConfirmAction(null)}
                onConfirm={runConfirmed}
                pending={statusMutation.isPending || bulkMutation.isPending || matchRosterMutation.isPending}
            />

            {/* ── Generate Timesheets ───────────────────────── */}
            <Dialog open={generateOpen} onOpenChange={setGenerateOpen}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>Generate Timesheets</DialogTitle>
                        <DialogDescription>
                            Builds timesheets from attendance logs and the roster. Pending timesheets are
                            refreshed; approved ones are left untouched.
                        </DialogDescription>
                    </DialogHeader>

                    <div className="space-y-4 py-2">
                        <Input id="gen-start-date" label="Start Date" type="date"
                            value={genStartDate} onChange={e => setGenStartDate(e.target.value)} />
                        <Input id="gen-end-date" label="End Date" type="date"
                            value={genEndDate} onChange={e => setGenEndDate(e.target.value)}
                            hint="Up to 92 days at a time." />
                        <div className="space-y-1.5">
                            <label htmlFor="gen-employee" className="text-sm font-medium text-[hsl(var(--foreground))]">
                                Employee <span className="font-normal text-[hsl(var(--muted-foreground))]">(optional)</span>
                            </label>
                            <div className="relative">
                                <select
                                    id="gen-employee"
                                    value={genEmployeeId}
                                    onChange={e => setGenEmployeeId(e.target.value)}
                                    className="h-11 w-full cursor-pointer appearance-none rounded-lg border border-[hsl(var(--input))] bg-transparent px-3 text-sm transition-all focus:border-[hsl(var(--brand))] focus:outline-none focus:ring-2 focus:ring-[hsl(var(--ring))]/20"
                                >
                                    <option value="">All Employees</option>
                                    {employees.map(e => (
                                        <option key={e.employee_id} value={e.employee_id}>
                                            {e.first_name} {e.last_name}
                                        </option>
                                    ))}
                                </select>
                                <ChevronDown size={14} aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[hsl(var(--muted-foreground))]" />
                            </div>
                        </div>
                    </div>

                    {/* Second step inline rather than a modal on top of a modal:
                        this dialog is already a Dialog, and stacking Radix
                        dialogs here would reintroduce the focus-trap and
                        click-bubbling problems documented in RowActions. */}
                    {genConfirming && (
                        <p
                            role="status"
                            className="rounded-xl border border-[hsl(var(--warning))]/40 bg-[hsl(var(--warning-light))] p-3 text-sm text-[hsl(var(--foreground))]"
                        >
                            Rebuild <strong>{genDayCount} day{genDayCount === 1 ? "" : "s"}</strong> of
                            timesheets for <strong>{genEmployeeLabel}</strong>, from{" "}
                            {formatCalendarDate(genStartDate, { day: "numeric", month: "short", year: "numeric" })} to{" "}
                            {formatCalendarDate(genEndDate, { day: "numeric", month: "short", year: "numeric" })}?
                            Pending timesheets in that span are overwritten from attendance. Approved ones are left alone.
                        </p>
                    )}

                    <DialogFooter>
                        {genConfirming ? (
                            <>
                                <Button variant="outline" onClick={() => setGenConfirming(false)}>Back</Button>
                                <Button onClick={handleGenerate} loading={generateMutation.isPending}>
                                    <Zap size={16} aria-hidden="true" /> Yes, generate
                                </Button>
                            </>
                        ) : (
                            <>
                                <Button variant="outline" onClick={() => setGenerateOpen(false)}>Cancel</Button>
                                <Button onClick={handleGenerateClick}>
                                    <Zap size={16} aria-hidden="true" /> Generate
                                </Button>
                            </>
                        )}
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* ── Edit / Adjust ─────────────────────────────── */}
            <Dialog open={editOpen} onOpenChange={setEditOpen}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>Adjust Timesheet</DialogTitle>
                        <DialogDescription>
                            {editingTs && (
                                <>
                                    <strong>
                                        {editingTs.Employee
                                            ? `${editingTs.Employee.first_name} ${editingTs.Employee.last_name}`
                                            : editingTs.employee_id}
                                    </strong>{" "}
                                    on{" "}
                                    <strong>
                                        {formatCalendarDate(editingTs.date, {
                                            weekday: "short", day: "numeric", month: "short", year: "numeric",
                                        })}
                                    </strong>
                                </>
                            )}
                        </DialogDescription>
                    </DialogHeader>

                    <div className="space-y-4 py-2">
                        <Input
                            id="edit-hours"
                            label="Actual Hours"
                            type="number"
                            inputMode="decimal"
                            step="0.25"
                            min="0"
                            value={editHours}
                            onChange={e => {
                                setEditHours(e.target.value);
                                // Typed over: the number is the operator's now,
                                // so the rostered window must stop riding along.
                                setEditFromRoster(false);
                            }}
                            hint="Decimal hours, e.g. 7.5. Gross pay is recalculated from this."
                        />

                        {/*
                          The second way to fill that field.

                          Typing the figure is the general case, but the common
                          one is "pay it as rostered" — a missed clock-out, a
                          tablet that was offline — and the number needed is
                          already on the record, one column away. Reading it off
                          the row and retyping it is a transcription step with
                          nothing to gain and a digit to lose.

                          It fills the input rather than saving, so the roster is
                          a starting point that can still be edited before it is
                          committed, and the operator sees what they are about to
                          write.
                        */}
                        {editingTs && (
                            <div className="-mt-1 flex flex-wrap items-center gap-2">
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    onClick={applyRosteredHours}
                                    disabled={!editingTs.rostered_hours}
                                    className="h-9 shrink-0 gap-1.5"
                                >
                                    <CalendarCheck size={14} aria-hidden="true" />
                                    {editingTs.rostered_hours
                                        ? `Match roster (${formatDecimalHours(editingTs.rostered_hours)})`
                                        : "Match roster"}
                                </Button>
                                <span className="text-xs text-[hsl(var(--muted-foreground))]">
                                    {!editingTs.rostered_hours
                                        ? "No rostered shift on this day."
                                        : editFromRoster
                                            ? `Saving sets the worked time to ${formatStoredTime(editingTs.rostered_start)}–${formatStoredTime(editingTs.rostered_end)} and clears the break.`
                                            : "Fills the hours above from the rostered shift."}
                                </span>
                            </div>
                        )}

                        {/* Gross Pay and Flags used to be editable here. Both are
                            now rejected by the API: flags are engine diagnostics
                            ("Absent", "No Pay Rate Set") and hand-editing them
                            destroys the signal, while pay is derived from hours ×
                            rate and any manual figure would be lost on the next
                            regeneration. Correct the hours instead. */}

                        <div className="space-y-1.5">
                            <span className="text-sm font-medium text-[hsl(var(--foreground))]">Status</span>
                            {editingTs?.employee_id === user?.employee_id ? (
                                // The API rejects this with a 403, so it is stated
                                // rather than offered and refused.
                                <p className="text-sm text-[hsl(var(--muted-foreground))]">
                                    You cannot change the status of your own timesheet. An owner must review it.
                                </p>
                            ) : (
                            <div className="flex flex-wrap gap-2">
                                {(["pending", "approved", "rejected"] as TimesheetStatus[]).map(s => (
                                    <button
                                        key={s}
                                        type="button"
                                        onClick={() => setEditStatus(s)}
                                        aria-pressed={editStatus === s}
                                        // Selected text uses the -fg tokens. The raw
                                        // accent on a 10% tint of ITSELF is near-white
                                        // on near-white — pending measured 2.0:1 — so
                                        // the chosen status was the one you could not
                                        // read. Weight carries the selection too, not
                                        // colour alone.
                                        className={cn(
                                            "h-11 rounded-lg border px-4 text-sm font-medium capitalize transition-all",
                                            editStatus === s
                                                ? s === "approved"
                                                    ? "border-[hsl(var(--success))] bg-[hsl(var(--success))]/10 font-semibold text-[hsl(var(--success-fg))]"
                                                    : s === "rejected"
                                                        ? "border-[hsl(var(--danger))] bg-[hsl(var(--danger))]/10 font-semibold text-[hsl(var(--danger-fg))]"
                                                        : "border-[hsl(var(--warning))] bg-[hsl(var(--warning))]/10 font-semibold text-[hsl(var(--warning-fg))]"
                                                : "border-[hsl(var(--border))] text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--muted))]"
                                        )}
                                    >
                                        {s}
                                    </button>
                                ))}
                            </div>
                            )}
                        </div>

                        <Input
                            id="edit-notes"
                            label="Notes"
                            value={editNotes}
                            onChange={e => setEditNotes(e.target.value)}
                            hint="Why this was adjusted."
                        />
                    </div>

                    <DialogFooter>
                        <Button variant="outline" onClick={() => setEditOpen(false)}>Cancel</Button>
                        <Button onClick={handleSaveEdit} loading={editMutation.isPending}>
                            <CheckCircle size={16} aria-hidden="true" /> Save Changes
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </DashboardLayout>
    );
}
