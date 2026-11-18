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
    Dialog, DialogContent, DialogBody, DialogHeader, DialogTitle, DialogDescription, DialogFooter
} from "@/components/ui/dialog";
import { apiGet, apiPut, apiPost, apiPatch } from "@/lib/api-client";
import { useAuth } from "@/hooks/use-auth";
import { toast } from "sonner";
import {
    CheckCircle, Clock, DollarSign, FileText, ChevronDown, Hourglass, Zap, Filter, X,
    List as ListIcon, CalendarRange, CalendarCheck, Scale, Search,
} from "lucide-react";
import { cn, formatDecimalHours } from "@/lib/utils";
import {
    TimesheetTable, type TimesheetRecord, formatCalendarDate, formatStoredTime, isSelectable, matchesTimesheetSearch,
} from "@/components/timesheet/timesheet-table";
import { useIsMobile } from "@/hooks/use-mobile";
import { TimesheetBulkBar } from "@/components/timesheet/timesheet-bulk-bar";
import { TimesheetConfirm, type PendingAction } from "@/components/timesheet/timesheet-confirm";
import { TimesheetCalendar } from "@/components/timesheet/timesheet-calendar";
import {
    generateDateRange, datesBetween, payPeriodRange, getRangeLabel, toWeekStartDay, WEEKDAY_NAMES,
    type CalendarPeriod,
} from "@/lib/calendar-period";
import { TimesheetDetailDialog } from "@/components/timesheet/timesheet-detail-dialog";
import {
    TimesheetRangePicker, relativePeriodLabel, type TimesheetPeriod,
} from "@/components/timesheet/timesheet-range-picker";
import { calculateSuper, type TimesheetSettings } from "@/lib/timesheet-settings";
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
    const { user, fullName } = useAuth();
    const currentUser = useMemo(() => {
        const role = user?.role ? user.role.toLowerCase() : "manager";
        const name = fullName || [user?.first_name, user?.last_name].filter(Boolean).join(" ") || user?.email || "Manager";
        return {
            role,
            name,
            attribution: `Manually matched with the roster by ${role}: ${name}`,
        };
    }, [user, fullName]);

    const [statusFilter, setStatusFilter] = useState<StatusKey>("all");
    const [employeeFilter, setEmployeeFilter] = useState<string>("all");
    /** The list's search box, lifted so the cards and select-all follow it. */
    const [search, setSearch] = useState("");
    const isMobile = useIsMobile();
    const [detailTs, setDetailTs] = useState<TimesheetRecord | null>(null);

    const [viewMode, setViewMode] = useState<"list" | "calendar">("list");
    /**
     * The date range, shared by the list, the calendar and the overview cards.
     *
     * Owned here rather than by the calendar so the list has the same
     * date-to-date filter, the cards sum what is on screen, and switching
     * views never changes what is being looked at.
     */
    const [period, setPeriod] = useState<TimesheetPeriod>("week");
    const [anchor, setAnchor] = useState<Date>(() => new Date());
    const [customFrom, setCustomFrom] = useState("");
    const [customTo, setCustomTo] = useState("");
    const viewerEmployeeId = user?.employee_id;
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());


    // Every approve / reject / reopen / bulk action funnels through this one
    // piece of state and one dialog, rather than each firing its mutation the
    // moment it is pressed.
    const [confirmAction, setConfirmAction] = useState<PendingAction | null>(null);

    const [generateOpen, setGenerateOpen] = useState(false);
    const [genStartDate, setGenStartDate] = useState("");
    const [genEndDate, setGenEndDate] = useState("");
    /**
     * Who to generate for. Empty means everyone — the common case — so the
     * picker starts unticked rather than fully ticked. A bulk selection is the
     * other common case: "the three casuals whose kiosk was offline".
     */
    const [genEmployeeIds, setGenEmployeeIds] = useState<string[]>([]);
    const [genEmployeeSearch, setGenEmployeeSearch] = useState("");
    /** Second step inside the Generate dialog — see the footer below. */
    const [genConfirming, setGenConfirming] = useState(false);
    /** Weekly / Fortnightly / Monthly resolve the dates; Advanced takes them typed. */
    const [genMode, setGenMode] = useState<CalendarPeriod | "advanced">("week");
    /** 0 = the period containing today, -1 = the one before it. */
    const [genOffset, setGenOffset] = useState<0 | -1>(-1);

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
            setGenEmployeeIds([]);
            setGenEmployeeSearch("");
            setGenConfirming(false);
            setGenMode("week");
            setGenOffset(-1);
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

    /**
     * The business's timesheet rules. The pay-week start decides where "this
     * week" begins; the super rate labels gross with the on-cost that rides on
     * it. Defaults apply until it loads, so nothing below waits on it.
     */
    const { data: tsSettings } = useQuery({
        queryKey: ["timesheet-settings"],
        queryFn: () => apiGet<TimesheetSettings>("/business/timesheet-settings"),
        staleTime: 5 * 60_000,
    });
    const weekStartsOn = toWeekStartDay(tsSettings?.pay_week_start_day);
    const superRate = tsSettings?.super_rate ?? null;

    /** The days in view — what every query, card and grid below is scoped to. */
    const dates = useMemo(
        () => period === "custom"
            ? datesBetween(customFrom, customTo)
            : generateDateRange(anchor, period, weekStartsOn),
        [period, anchor, customFrom, customTo, weekStartsOn]
    );
    const rangeFrom = dates[0] ?? "";
    const rangeTo = dates[dates.length - 1] ?? "";

    // Fetched for the range only. This asked for `/timesheets` with no dates,
    // which the API quietly capped at 90 days — so the list was a three-month
    // window nobody chose, and the cards summed it whatever week the calendar
    // was showing.
    const { data: timesheets = [], isLoading } = useQuery({
        queryKey: ["timesheets", rangeFrom, rangeTo],
        queryFn: () => apiGet<TimesheetRecord[]>("/timesheets", { from: rangeFrom, to: rangeTo }),
        enabled: !!rangeFrom && !!rangeTo,
    });

    // Weekly / Fortnightly / Monthly fill the Generate dates from the pay
    // week; Advanced leaves them to the operator.
    useEffect(() => {
        if (!generateOpen || genMode === "advanced") return;
        const { from, to } = payPeriodRange(genMode, new Date(), weekStartsOn, genOffset);
        setGenStartDate(from);
        setGenEndDate(to);
    }, [generateOpen, genMode, genOffset, weekStartsOn]);

    const { data: employees = [] } = useQuery({
        queryKey: ["employees"],
        queryFn: () => apiGet<EmployeeOption[]>("/employees"),
    });

    /* ── Mutations ──────────────────────────────────────── */

    const statusMutation = useMutation({
        mutationFn: ({
            id,
            status,
            notes,
            actual_hours,
            actual_start,
            actual_end,
            break_hours,
        }: {
            id: string;
            status?: TimesheetStatus;
            notes?: string;
            actual_hours?: number;
            actual_start?: string;
            actual_end?: string;
            break_hours?: number;
        }) =>
            apiPut(`/timesheets/${id}`, {
                ...(status ? { status } : {}),
                ...(notes !== undefined ? { notes } : {}),
                ...(actual_hours !== undefined ? { actual_hours } : {}),
                ...(actual_start !== undefined ? { actual_start } : {}),
                ...(actual_end !== undefined ? { actual_end } : {}),
                ...(break_hours !== undefined ? { break_hours } : {}),
            }),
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

    /**
     * What is actually on screen in the list: the filters above, then the
     * search box. The cards and the header's select-all both read this, so
     * searching "Sam" makes every card Sam's figures for the dates in view.
     * The calendar has no search box, so the term is cleared on the way there.
     */
    const searched = useMemo(
        () => (search.trim() ? filtered.filter(t => matchesTimesheetSearch(t, search)) : filtered),
        [filtered, search]
    );

    const counts: Record<StatusKey, number> = {
        all: timesheets.length,
        pending: timesheets.filter(t => t.status === "pending").length,
        approved: timesheets.filter(t => t.status === "approved").length,
        rejected: timesheets.filter(t => t.status === "rejected").length,
    };

    /**
     * The overview, computed from what is on screen.
     *
     * These summed every fetched timesheet, so filtering to one employee or
     * paging to last week changed the rows and left the cards describing
     * something else. Now a name in the employee filter makes "Hours Worked"
     * that person's hours for the period in view.
     */
    const overview = useMemo(() => {
        const approved = searched.filter(t => t.status === "approved");
        const worked = searched.reduce((s, t) => s + (t.actual_hours || 0), 0);
        const rostered = searched.reduce((s, t) => s + (t.rostered_hours || 0), 0);
        const gross = approved.reduce((s, t) => s + (t.gross_pay || 0), 0);
        const variance = worked - rostered;
        // `formatDecimalHours` renders anything <= 0 as "0m", so the sign is
        // added back by hand; within half a minute either way reads as level.
        // Past ten hours the minutes are dropped: "−75h10m" no longer fits the
        // card at laptop width, and at that size the minutes are not the point.
        const magnitude = Math.abs(variance);
        const varianceText = magnitude < 1 / 120
            ? "On roster"
            : `${variance > 0 ? "+" : "−"}${magnitude >= 10 ? `${Math.round(magnitude)}h` : formatDecimalHours(magnitude)}`;
        return {
            count: searched.length,
            pending: searched.filter(t => t.status === "pending").length,
            worked,
            rostered,
            variance,
            varianceText,
            gross,
            superAmount: superRate != null ? calculateSuper(gross, superRate) : null,
        };
    }, [searched, superRate]);

    const uniqueEmployees = useMemo(() => {
        const map = new Map<string, string>();
        timesheets.forEach(t => {
            if (t.Employee && t.employee_id) {
                map.set(t.employee_id, `${t.Employee.first_name} ${t.Employee.last_name}`);
            }
        });
        return Array.from(map, ([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
    }, [timesheets]);

    /** "Last week · 1 – 7 Sep 2026 · Jane Smith · Pending only" — what the cards cover. */
    const scopeLabel = useMemo(() => [
        relativePeriodLabel(period, dates, weekStartsOn),
        getRangeLabel(dates) || "no dates chosen",
        employeeFilter !== "all"
            ? (uniqueEmployees.find(e => e.id === employeeFilter)?.name ?? "one employee")
            : "all employees",
        statusFilter !== "all" ? `${STATUS_OPTIONS.find(o => o.key === statusFilter)?.label} only` : null,
        search.trim() ? `matching “${search.trim()}”` : null,
    ].filter(Boolean).join(" · "), [period, dates, weekStartsOn, employeeFilter, uniqueEmployees, statusFilter, search]);


    /* ── Bulk selection ─────────────────────────────────── */

    const canSelect = useCallback(
        (t: TimesheetRecord) => isSelectable(t, ROLE, viewerEmployeeId),
        [viewerEmployeeId]
    );

    /**
     * Only rows a bulk action could actually change — approved records are
     * locked, and a manager cannot decide on their own.
     *
     * Scoped to the dates in view in BOTH modes. The fetch is range-bound now,
     * but a record the query cached for a wider span must still never be swept
     * up by `Select all` while the operator is looking at one week.
     */
    const selectableIds = useMemo(() => {
        const days = new Set(dates);
        return searched
            .filter(t => days.has(String(t.date).slice(0, 10)))
            .filter(canSelect)
            .map(t => t.timesheet_id);
    }, [searched, canSelect, dates]);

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
        mutationFn: (ids?: string[] | void) =>
            apiPost<BulkResult>("/timesheets/bulk/match-roster", {
                timesheet_ids: (ids && ids.length > 0) ? ids : [...effectiveSelected],
            }),
        onSuccess: (data: BulkResult, variables) => {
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
            // Keep detail drawer open and immediately update its displayed hours and match status
            setDetailTs(prev => {
                if (!prev) return null;
                const wasMatched = !variables || variables.length === 0 || variables.includes(prev.timesheet_id);
                if (!wasMatched) return prev;
                const matchAttribution = currentUser.attribution;
                const nextNotes = prev.notes
                    ? (prev.notes.includes("Manually matched") ? prev.notes : `${prev.notes} · ${matchAttribution}`)
                    : matchAttribution;
                return {
                    ...prev,
                    actual_hours: prev.rostered_hours ?? prev.actual_hours,
                    actual_start: prev.rostered_start ?? prev.actual_start,
                    actual_end: prev.rostered_end ?? prev.actual_end,
                    break_hours: 0,
                    notes: nextNotes,
                };
            });
        },
        onError: (err: Error) => toast.error(err.message),
    });

    // Keep detailTs in sync with fresh data from queries (e.g. after match or repricing)
    useEffect(() => {
        if (!detailTs) return;
        const fresh = timesheets.find(t => t.timesheet_id === detailTs.timesheet_id);
        if (fresh) {
            setDetailTs(fresh);
        }
    }, [timesheets]);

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
            ...(genEmployeeIds.length > 0 ? { employee_ids: genEmployeeIds } : {}),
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

    const genEmployeeLabel = (() => {
        if (genEmployeeIds.length === 0) return "all employees";
        if (genEmployeeIds.length === 1) {
            const e = employees.find(x => x.employee_id === genEmployeeIds[0]);
            return e ? `${e.first_name} ${e.last_name}` : "the selected employee";
        }
        return `${genEmployeeIds.length} selected employees`;
    })();

    /** The picker's rows, narrowed by its search box. */
    const genEmployeeRows = useMemo(() => {
        const term = genEmployeeSearch.trim().toLowerCase();
        const rows = employees.filter(e =>
            !term || `${e.first_name} ${e.last_name} ${e.role_title ?? ""}`.toLowerCase().includes(term)
        );
        return [...rows].sort((a, b) =>
            `${a.first_name} ${a.last_name}`.localeCompare(`${b.first_name} ${b.last_name}`)
        );
    }, [employees, genEmployeeSearch]);

    const toggleGenEmployee = (id: string) =>
        setGenEmployeeIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);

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
            case "match-roster":
                matchRosterMutation.mutate([action.ts.timesheet_id]);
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

    /**
     * The List / Calendar toggle. One node, drawn in two places: inside the
     * range bar from lg up, where the whole "lens" is a single row, and in its
     * own row below that, beside the phone-only Generate button.
     */
    const viewToggle = (
        <div className="flex items-center rounded-lg bg-[hsl(var(--muted))] p-0.5 w-fit">
            {([["list", "List", ListIcon], ["calendar", "Calendar", CalendarRange]] as const).map(([mode, label, Icon]) => (
                <button
                    key={mode}
                    onClick={() => {
                        setViewMode(mode);
                        if (mode === "calendar") setSearch("");
                    }}
                    aria-pressed={viewMode === mode}
                    // The label is the accessible name once the text is
                    // hidden, and aria-pressed still carries which one
                    // is active.
                    aria-label={`${label} view`}
                    className={cn(
                        "flex h-11 w-11 items-center justify-center gap-1.5 rounded-md text-xs font-semibold transition-all",
                        "lg:h-9 lg:w-auto lg:px-3",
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
            {/* Only when a filter narrows the cards. The bar below already
                names the dates; repeating them here was noise, but "Pending
                only" or a single name is something a card cannot say. */}
            {(employeeFilter !== "all" || statusFilter !== "all" || search.trim() !== "") && (
                <p className="mb-2 text-xs text-[hsl(var(--muted-foreground))]" aria-live="polite">
                    Overview for <span className="font-semibold text-[hsl(var(--foreground))]">{scopeLabel}</span>
                </p>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2 sm:gap-4 mb-4">
                {/* On a phone these cards are icon-only, so the glyph is the whole
                    label — it has to name the measure, not just decorate it.
                    Pending was a clock (which reads as elapsed time) and Total
                    Hours was a calendar (which reads as dates): an hourglass for
                    waiting, a clock for hours, and scales for the roster
                    comparison keep the five shapes distinct from each other. */}
                <MetricCard compact title="Timesheets" value={overview.count} icon={<FileText size={24} />} />
                <MetricCard compact title="Pending Approval" value={overview.pending} icon={<Hourglass size={24} />} />
                <MetricCard
                    compact
                    title="Hours Worked"
                    value={formatDecimalHours(overview.worked)}
                    description={overview.rostered > 0 ? `${formatDecimalHours(overview.rostered)} rostered` : undefined}
                    icon={<Clock size={24} />}
                />
                <MetricCard
                    compact
                    title="Roster Variance"
                    value={overview.varianceText}
                    description={
                        overview.variance > 1 / 120 ? "Over roster"
                            : overview.variance < -1 / 120 ? "Under roster"
                                : undefined
                    }
                    icon={<Scale size={24} />}
                />
                <MetricCard
                    compact
                    title="Approved Gross"
                    value={`$${overview.gross.toLocaleString("en-AU", { minimumFractionDigits: 2 })}`}
                    // The on-cost beside the wage, labelled with its rate so it is
                    // never read as a deduction.
                    description={
                        overview.superAmount != null
                            ? `+ $${overview.superAmount.toLocaleString("en-AU", { minimumFractionDigits: 2 })} super (${superRate}%)`
                            : undefined
                    }
                    icon={<DollarSign size={24} />}
                    className="col-span-2 sm:col-span-1"
                />
            </div>

            {/* One range for the cards above and the records below. Sits under
                the cards so the numbers lead and the controls read as the
                bridge between summary and detail. */}
            <TimesheetRangePicker
                period={period}
                onPeriodChange={p => {
                    // Custom starts from the span on screen, not two empty fields.
                    if (p === "custom" && (!customFrom || !customTo)) {
                        setCustomFrom(rangeFrom);
                        setCustomTo(rangeTo);
                    }
                    setPeriod(p);
                }}
                anchor={anchor}
                onAnchorChange={setAnchor}
                customFrom={customFrom}
                customTo={customTo}
                onCustomChange={(from, to) => { setCustomFrom(from); setCustomTo(to); }}
                weekStartsOn={weekStartsOn}
                dates={dates}
                trailing={viewToggle}
                className="mb-4"
            />

            {/* Phone and tablet only: the view toggle sits in the range bar
                from lg up. Here it shares a row with the icon-only Generate
                button, so neither costs a full line above the records. */}
            <div className="mb-4 flex items-center justify-between gap-2 lg:hidden">
                {viewToggle}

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
                    dates={dates}
                    period={period}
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
                selectableCount={selectableIds.length}
                onToggleAll={select => setSelectedIds(select ? new Set(selectableIds) : new Set())}
                onSearchChange={setSearch}
                onMatchRoster={ts => setConfirmAction({ kind: "match-roster", ts })}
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
                // The desktop list has its select-all in the table header; the
                // calendar and the phone cards have no header, so it lives here.
                onSelectAll={viewMode === "calendar" || isMobile ? () => setSelectedIds(new Set(selectableIds)) : undefined}
                onClear={() => setSelectedIds(new Set())}
            />

            {/* ── Slide-Over Timesheet Detail Drawer ─────────── */}
            <TimesheetDetailDialog
                timesheet={detailTs}
                currentUser={currentUser}
                superRate={superRate}
                onClose={() => setDetailTs(null)}
                onMatchRoster={ts => matchRosterMutation.mutate([ts.timesheet_id])}
                onSaveNotes={async (ts, notes) => {
                    await statusMutation.mutateAsync({ id: ts.timesheet_id, notes });
                }}
                onSaveHours={async (ts, hours, notes) => {
                    const isMatchingRoster =
                        ts.rostered_hours != null &&
                        Number(ts.rostered_hours) > 0 &&
                        Math.abs(hours - Number(ts.rostered_hours)) < 0.01;

                    const matchAttribution = currentUser.attribution;

                    let finalNotes = notes !== undefined ? notes : (ts.notes ?? undefined);
                    if (isMatchingRoster) {
                        if (!finalNotes || !finalNotes.trim()) {
                            finalNotes = matchAttribution;
                        } else if (!finalNotes.includes("Manually matched")) {
                            finalNotes = `${finalNotes} · ${matchAttribution}`;
                        }
                    }

                    await statusMutation.mutateAsync({
                        id: ts.timesheet_id,
                        actual_hours: hours,
                        ...(finalNotes !== undefined ? { notes: finalNotes } : {}),
                        ...(isMatchingRoster ? {
                            actual_start: ts.rostered_start ?? undefined,
                            actual_end: ts.rostered_end ?? undefined,
                            break_hours: 0,
                        } : {}),
                    });

                    setDetailTs(prev => {
                        if (!prev || prev.timesheet_id !== ts.timesheet_id) return prev;
                        return {
                            ...prev,
                            actual_hours: hours,
                            notes: finalNotes ?? prev.notes,
                            ...(isMatchingRoster ? {
                                actual_start: ts.rostered_start ?? prev.actual_start,
                                actual_end: ts.rostered_end ?? prev.actual_end,
                                break_hours: 0,
                            } : {}),
                        };
                    });
                }}
                {...(detailTs && viewerEmployeeId && detailTs.employee_id === viewerEmployeeId ? {} : {
                    onApprove: (ts: TimesheetRecord, notes?: string, actualHours?: number) => {
                        const isMatchingRoster =
                            actualHours !== undefined &&
                            ts.rostered_hours != null &&
                            Number(ts.rostered_hours) > 0 &&
                            Math.abs(actualHours - Number(ts.rostered_hours)) < 0.01;

                        const matchAttribution = currentUser.attribution;

                        let finalNotes = notes !== undefined ? notes : (ts.notes ?? undefined);
                        if (isMatchingRoster) {
                            if (!finalNotes || !finalNotes.trim()) {
                                finalNotes = matchAttribution;
                            } else if (!finalNotes.includes("Manually matched")) {
                                finalNotes = `${finalNotes} · ${matchAttribution}`;
                            }
                        }

                        statusMutation.mutate({
                            id: ts.timesheet_id,
                            status: "approved",
                            notes: finalNotes,
                            actual_hours: actualHours,
                            ...(isMatchingRoster ? {
                                actual_start: ts.rostered_start ?? undefined,
                                actual_end: ts.rostered_end ?? undefined,
                                break_hours: 0,
                            } : {}),
                        });
                        setDetailTs(null);
                    },
                    onReject: (ts: TimesheetRecord, notes?: string) => {
                        statusMutation.mutate({
                            id: ts.timesheet_id,
                            status: "rejected",
                            notes: notes !== undefined ? notes : (ts.notes ?? undefined),
                        });
                        setDetailTs(null);
                    },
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
                {/* A sheet on a phone and a scrolling body everywhere: with the
                    employee picker the form is taller than a laptop viewport,
                    and the footer with Generate on it must stay reachable. */}
                <DialogContent variant="sheet" className="sm:max-w-lg">
                    <DialogHeader className="border-b border-[hsl(var(--border))]/40">
                        <DialogTitle>Generate Timesheets</DialogTitle>
                        <DialogDescription>
                            Builds timesheets from attendance logs and the roster. Pending timesheets are
                            refreshed; approved ones are left untouched.
                        </DialogDescription>
                    </DialogHeader>

                    <DialogBody className="space-y-4">
                        {/* Period first: most runs are "last week" or "last
                            fortnight", and typing those two dates by hand is where
                            the off-by-one days came from. Advanced keeps the
                            free-form span for everything else. */}
                        <div className="space-y-1.5">
                            <span className="text-sm font-medium text-[hsl(var(--foreground))]">Period</span>
                            <div
                                role="group"
                                aria-label="Generate period"
                                className="grid grid-cols-4 gap-1 rounded-lg bg-[hsl(var(--muted))] p-0.5"
                            >
                                {([
                                    ["week", "Weekly"], ["fortnight", "Fortnightly"], ["month", "Monthly"], ["advanced", "Advanced"],
                                ] as const).map(([mode, label]) => (
                                    <button
                                        key={mode}
                                        type="button"
                                        onClick={() => setGenMode(mode)}
                                        aria-pressed={genMode === mode}
                                        className={cn(
                                            "h-10 rounded-md text-xs font-semibold transition-all",
                                            genMode === mode
                                                ? "bg-[hsl(var(--card))] text-[hsl(var(--foreground))] shadow-sm"
                                                : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                                        )}
                                    >
                                        {label}
                                    </button>
                                ))}
                            </div>
                        </div>

                        {genMode === "advanced" ? (
                            <>
                                <Input id="gen-start-date" label="Start Date" type="date"
                                    value={genStartDate} onChange={e => setGenStartDate(e.target.value)} />
                                <Input id="gen-end-date" label="End Date" type="date"
                                    value={genEndDate} onChange={e => setGenEndDate(e.target.value)}
                                    hint="Up to 92 days at a time." />
                            </>
                        ) : (
                            <div className="space-y-2">
                                <div className="flex gap-2">
                                    {([[-1, "Previous"], [0, "Current"]] as const).map(([offset, label]) => (
                                        <button
                                            key={offset}
                                            type="button"
                                            onClick={() => setGenOffset(offset)}
                                            aria-pressed={genOffset === offset}
                                            className={cn(
                                                "h-11 flex-1 rounded-lg border px-3 text-sm font-medium capitalize transition-all",
                                                genOffset === offset
                                                    ? "border-[hsl(var(--brand))] bg-[hsl(var(--brand-light))] font-semibold text-[hsl(var(--brand))]"
                                                    : "border-[hsl(var(--border))] text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--muted))]"
                                            )}
                                        >
                                            {label} {genMode}
                                        </button>
                                    ))}
                                </div>
                                {/* The resolved span, read back so a wrong pay-week
                                    start is caught here rather than in the result. */}
                                <p className="text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                                    {genStartDate && genEndDate
                                        ? <>
                                            <span className="font-semibold text-[hsl(var(--foreground))]">
                                                {formatCalendarDate(genStartDate, { weekday: "short", day: "numeric", month: "short" })}
                                                {" – "}
                                                {formatCalendarDate(genEndDate, { weekday: "short", day: "numeric", month: "short", year: "numeric" })}
                                            </span>
                                            {" · "}{genDayCount} days
                                            {genMode !== "month" && ` · pay week starts ${WEEKDAY_NAMES[weekStartsOn]}`}
                                        </>
                                        : "Working out the dates…"}
                                </p>
                            </div>
                        )}
                        {/* Who. A ticked list rather than a select: the job is
                            usually "these few people", and a select can only say
                            one name or everyone. Unticked means everyone, said
                            in words at the top so the empty state is never read
                            as "nobody". */}
                        <fieldset className="space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                                <legend className="text-sm font-medium text-[hsl(var(--foreground))]">
                                    Employees <span className="font-normal text-[hsl(var(--muted-foreground))]">(optional)</span>
                                </legend>
                                <span
                                    role="status"
                                    className={cn(
                                        "text-xs font-semibold tabular-nums",
                                        genEmployeeIds.length > 0 ? "text-[hsl(var(--brand))]" : "text-[hsl(var(--muted-foreground))]"
                                    )}
                                >
                                    {genEmployeeIds.length === 0
                                        ? "All employees"
                                        : `${genEmployeeIds.length} of ${employees.length} selected`}
                                </span>
                            </div>

                            <div className="rounded-lg border border-[hsl(var(--input))] bg-[hsl(var(--card))]">
                                <div className="flex items-center gap-2 border-b border-[hsl(var(--border))] px-2.5">
                                    <Search size={14} aria-hidden="true" className="shrink-0 text-[hsl(var(--muted-foreground))]" />
                                    <input
                                        type="search"
                                        value={genEmployeeSearch}
                                        onChange={e => setGenEmployeeSearch(e.target.value)}
                                        placeholder="Search employees…"
                                        aria-label="Search employees to generate for"
                                        className="h-10 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-[hsl(var(--muted-foreground))]"
                                    />
                                    {/* Bulk pick of what the search shows — "everyone in
                                        the kitchen" is one search plus one tap. */}
                                    <button
                                        type="button"
                                        onClick={() => setGenEmployeeIds(prev => [...new Set([...prev, ...genEmployeeRows.map(e => e.employee_id)])])}
                                        disabled={genEmployeeRows.length === 0}
                                        className="h-8 shrink-0 rounded-md px-2 text-xs font-semibold text-[hsl(var(--brand))] transition-colors hover:bg-[hsl(var(--brand-light))] disabled:opacity-40"
                                    >
                                        {genEmployeeSearch.trim() ? "Select shown" : "Select all"}
                                    </button>
                                    {genEmployeeIds.length > 0 && (
                                        <button
                                            type="button"
                                            onClick={() => setGenEmployeeIds([])}
                                            className="h-8 shrink-0 rounded-md px-2 text-xs font-semibold text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--muted))] hover:text-[hsl(var(--foreground))]"
                                        >
                                            Clear
                                        </button>
                                    )}
                                </div>

                                <ul className="max-h-48 overflow-y-auto p-1" aria-label="Employees">
                                    {genEmployeeRows.length === 0 ? (
                                        <li className="px-2 py-3 text-center text-xs text-[hsl(var(--muted-foreground))]">
                                            No one matches &ldquo;{genEmployeeSearch}&rdquo;.
                                        </li>
                                    ) : genEmployeeRows.map(e => {
                                        const checked = genEmployeeIds.includes(e.employee_id);
                                        return (
                                            <li key={e.employee_id}>
                                                <label
                                                    className={cn(
                                                        "flex h-11 cursor-pointer items-center gap-2.5 rounded-md px-2 text-sm transition-colors sm:h-10",
                                                        checked
                                                            ? "bg-[hsl(var(--brand-light))]/60 text-[hsl(var(--foreground))]"
                                                            : "hover:bg-[hsl(var(--muted))]"
                                                    )}
                                                >
                                                    <input
                                                        type="checkbox"
                                                        checked={checked}
                                                        onChange={() => toggleGenEmployee(e.employee_id)}
                                                        className="h-4 w-4 shrink-0 cursor-pointer rounded border-[hsl(var(--border))] accent-[hsl(var(--brand))]"
                                                    />
                                                    <span className="min-w-0 flex-1 truncate font-medium">{e.first_name} {e.last_name}</span>
                                                    {e.role_title && (
                                                        <span className="shrink-0 text-xs text-[hsl(var(--muted-foreground))]">{e.role_title}</span>
                                                    )}
                                                </label>
                                            </li>
                                        );
                                    })}
                                </ul>
                            </div>
                            <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                Leave everyone unticked to generate for the whole team.
                            </p>
                        </fieldset>
                    </DialogBody>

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
