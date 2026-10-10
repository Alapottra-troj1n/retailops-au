"use client";

import React, { useState, useMemo } from "react";
import { useSearchParams } from "next/navigation";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { DashboardLayout } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { StatusBadge } from "@/components/ui/badge";
import {
    Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription
} from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
    Select, SelectContent, SelectItem, SelectTrigger, SelectValue
} from "@/components/ui/select";
import { apiGet, apiPut } from "@/lib/api-client";
import { toast } from "sonner";
import {
    CheckCircle, XCircle,
    List as ListIcon, CalendarRange, Inbox, Paperclip,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useRealtimeInvalidator } from "@/hooks/use-realtime-invalidator";
import type { CalendarPeriod } from "@/lib/calendar-period";
import {
    TYPE_META, toEditItem, toLeaveItem, toSwapItem,
    type ApprovalItem, type ApprovalType, type EditRow, type LeaveRow, type SwapRow,
} from "./approval-item";
import { ApprovalsCalendar } from "./approvals-calendar";
import { ApprovalDetailDialog } from "./approval-detail-dialog";
import { ApproveOverShiftsDialog } from "@/components/leave/shift-conflicts";
import { useAuth } from "@/hooks/use-auth";
import { useModulePermissions } from "@/hooks/use-permissions";

type ApprovalStatus = "all" | "pending" | "approved" | "rejected";

interface ApprovalsHubProps {
    role: "owner" | "manager";
}

/** The tabs this hub owns. Timesheets are deliberately absent — see `activeTab`. */
const APPROVAL_TABS: ApprovalType[] = ["leave", "swap", "attendance_edit"];

/**
 * The tab ids in the URL are the historical ones and cannot change without
 * breaking existing links; the internal type keys are the normalised ones. This
 * is the only place the two spellings meet.
 */
const TYPE_FOR_PARAM: Record<string, ApprovalType> = {
    leave: "leave",
    swaps: "swap",
    attendance_edits: "attendance_edit",
};

const STATUSES: ApprovalStatus[] = ["all", "pending", "approved", "rejected"];

const STATUS_OPTIONS: { value: ApprovalStatus; label: string }[] = [
    { value: "all", label: "All Status" },
    { value: "pending", label: "Pending" },
    { value: "approved", label: "Approved" },
    { value: "rejected", label: "Rejected" },
];

export function ApprovalsHub({ role }: ApprovalsHubProps) {
    const queryClient = useQueryClient();

    /*
      Who may decide each kind of request follows the role's level on the
      module it changes: leave -> Leave, attendance edits -> Attendance, swaps
      -> Roster (approving moves shifts). View only sees the queue; Add & edit
      and above approve and reject. Built-in roles are unaffected — the hook is
      blanket-true for them. A custom role never decides its own request.
    */
    const { user } = useAuth();
    const leavePerms = useModulePermissions("leave");
    const attendancePerms = useModulePermissions("attendance");
    const rosterPerms = useModulePermissions("roster");
    const canDecide = (item: ApprovalItem): boolean => {
        const perms =
            item.type === "leave" ? leavePerms : item.type === "swap" ? rosterPerms : attendancePerms;
        if (!perms.canWrite) return false;
        if (perms.isCustomRole && user?.employee_id && item.employeeId === user.employee_id) return false;
        return true;
    };

    const searchParams = useSearchParams();
    /**
     * Timesheets are NOT a tab here — they are decided in the Timesheet module,
     * which is the only surface that shows the hours, the flags and the roster
     * they are being judged against. This hub used to carry a fourth tab that
     * approved them from a one-line card, so the same record had two approval
     * paths and the thinner one was the default landing tab.
     *
     * `?tab=timesheets` still exists in bookmarks and in old notifications, so
     * it resolves to the first real tab rather than to an empty view.
     */
    const [activeType, setActiveType] = useState<ApprovalType>(() => {
        const requested = searchParams.get("tab");
        return (requested && TYPE_FOR_PARAM[requested]) || "leave";
    });
    const [statusFilter, setStatusFilter] = useState<ApprovalStatus>("pending");

    /**
     * List or calendar, with the calendar's position held here so paging to next
     * fortnight and flipping back to the list does not lose your place — the
     * same arrangement app/{role}/timesheets uses.
     */
    const [viewMode, setViewMode] = useState<"list" | "calendar">("list");
    const [calendarPeriod, setCalendarPeriod] = useState<CalendarPeriod>("fortnight");
    const [calendarAnchor, setCalendarAnchor] = useState<Date>(() => new Date());
    const [detailItem, setDetailItem] = useState<ApprovalItem | null>(null);

    const realtimeConfigs = useMemo(() => [
        { table: 'LeaveRequest', queryKeys: [['leave-requests']] },
        { table: 'ShiftSwapRequest', queryKeys: [['shift-swaps']] },
        { table: 'AttendanceEditRequest', queryKeys: [['attendance-edit-requests']] }
    ], []);

    useRealtimeInvalidator(realtimeConfigs);

    /**
     * Follow the URL when it changes — a notification deep-link lands on this
     * page while it is already mounted.
     *
     * Adjusted during render rather than in an effect, which is React's
     * documented way to react to a changed prop and the pattern
     * components/layout/sidebar.tsx already uses. An effect renders the wrong
     * tab once first, and the tab it renders is a queue of decisions.
     */
    const paramType = TYPE_FOR_PARAM[searchParams.get("tab") ?? ""] ?? null;
    const [lastParamType, setLastParamType] = useState(paramType);
    if (paramType !== lastParamType) {
        setLastParamType(paramType);
        if (paramType) setActiveType(paramType);
    }

    /** The request being rejected, held while its reason is typed. */
    const [rejectTarget, setRejectTarget] = useState<ApprovalItem | null>(null);
    const [rejectionReason, setRejectionReason] = useState("");
    // Leave over rostered shifts: the API refuses without an acknowledgement,
    // so this hub asks the same question the Leave pages ask — one dialog,
    // not a raw 409 toast with no way through.
    const [approveTarget, setApproveTarget] = useState<ApprovalItem | null>(null);

    /* ── Queries ────────────────────────────────────────── */

    const { data: leaveRequests = [], isLoading: loadingLeave } = useQuery({
        queryKey: ["leave-requests", "all"],
        queryFn: () => apiGet<LeaveRow[]>("/leave"),
    });

    const { data: shiftSwaps = [], isLoading: loadingSwaps } = useQuery({
        queryKey: ["shift-swaps", "all"],
        queryFn: () => apiGet<SwapRow[]>("/shifts/swaps?scope=approvals"),
    });

    const { data: attendanceEdits = [], isLoading: loadingEdits } = useQuery({
        queryKey: ["attendance-edit-requests", "all"],
        queryFn: () => apiGet<EditRow[]>("/attendance/requests?status=all"),
    });

    /* ── Mutations ──────────────────────────────────────── */

    const leaveMutation = useMutation({
        mutationFn: ({ id, status, rejection_reason, acknowledge_shift_conflicts }: {
            id: string; status: string; rejection_reason?: string; acknowledge_shift_conflicts?: boolean;
        }) => apiPut<{ released_shift_ids?: string[] }>(`/leave/${id}`, { status, rejection_reason, acknowledge_shift_conflicts }),
        onSuccess: (res) => {
            const released = res?.released_shift_ids?.length ?? 0;
            toast.success(released > 0
                ? `Leave approved — ${released} shift${released === 1 ? "" : "s"} released from the roster`
                : "Leave updated");
            queryClient.invalidateQueries({ queryKey: ["leave-requests"] });
            queryClient.invalidateQueries({ queryKey: ["shifts"] });
            closeReject();
            setApproveTarget(null);
        },
        onError: (err: Error, vars) => {
            // Stale list: a shift appeared since it loaded and the API refused
            // with the shifts attached. Ask, don't just fail.
            if (err.message.startsWith("Approving will leave")) {
                queryClient.invalidateQueries({ queryKey: ["leave-requests"] });
                const fresh = leaveRequests.find(r => r.request_id === vars.id);
                if (fresh) setApproveTarget(toLeaveItem(fresh));
                toast.warning(err.message);
                return;
            }
            toast.error(err.message);
        },
    });

    const swapMutation = useMutation({
        mutationFn: ({ id, action, note }: { id: string; action: "approve" | "reject"; note?: string }) =>
            apiPut(`/shifts/swaps/${id}`, { action, manager_note: note }),
        onSuccess: () => {
            toast.success("Shift request updated");
            queryClient.invalidateQueries({ queryKey: ["shift-swaps"] });
            closeReject();
        },
        onError: (err: Error) => toast.error(err.message),
    });

    const editMutation = useMutation({
        mutationFn: ({ id, status, note }: { id: string; status: "approved" | "rejected"; note?: string }) =>
            apiPut(`/attendance/requests/${id}`, { status, manager_note: note }),
        onSuccess: (_data, variables) => {
            toast.success(`Request ${variables.status}`);
            queryClient.invalidateQueries({ queryKey: ["attendance-edit-requests"] });
            queryClient.invalidateQueries({ queryKey: ["attendance-raw"] });
            closeReject();
        },
        onError: (err: Error) => toast.error(err.message),
    });

    const pending =
        leaveMutation.isPending || swapMutation.isPending || editMutation.isPending;

    /* ── Normalised items ───────────────────────────────── */

    const itemsByType: Record<ApprovalType, ApprovalItem[]> = useMemo(() => ({
        leave: leaveRequests.map(toLeaveItem),
        swap: shiftSwaps.map(toSwapItem),
        attendance_edit: attendanceEdits.map(toEditItem),
    }), [leaveRequests, shiftSwaps, attendanceEdits]);

    const pendingCounts = useMemo(() => ({
        leave: itemsByType.leave.filter(i => i.isPending).length,
        swap: itemsByType.swap.filter(i => i.isPending).length,
        attendance_edit: itemsByType.attendance_edit.filter(i => i.isPending).length,
    }), [itemsByType]);

    const totalPending = pendingCounts.leave + pendingCounts.swap + pendingCounts.attendance_edit;

    const activeItems = itemsByType[activeType];
    const loading =
        activeType === "leave" ? loadingLeave
            : activeType === "swap" ? loadingSwaps
                : loadingEdits;

    /** Counts per status for the CURRENT tab, so each chip states its own size. */
    const statusCounts = useMemo(() => ({
        all: activeItems.length,
        pending: activeItems.filter(i => i.isPending).length,
        approved: activeItems.filter(i => i.status.toLowerCase() === "approved").length,
        rejected: activeItems.filter(i => i.status.toLowerCase() === "rejected").length,
    }), [activeItems]);

    const visibleItems = useMemo(() => {
        if (statusFilter === "all") return activeItems;
        if (statusFilter === "pending") return activeItems.filter(i => i.isPending);
        return activeItems.filter(i => i.status.toLowerCase() === statusFilter);
    }, [activeItems, statusFilter]);

    /* ── Decisions ──────────────────────────────────────── */

    function closeReject() {
        setRejectTarget(null);
        setRejectionReason("");
    }

    /**
     * One entry point per decision, dispatching on the item's type.
     *
     * The list and the calendar both call these, which is what "the same
     * functionality in both views" actually requires: not two copies of the
     * approve logic that agree today, but one that neither view can diverge from.
     */
    const approveItem = (item: ApprovalItem) => {
        if (item.type === "leave") {
            const shifts = (item.raw as LeaveRow).conflicting_shifts;
            if (shifts && shifts.length > 0) {
                setDetailItem(null);
                setApproveTarget(item);
                return;
            }
            leaveMutation.mutate({ id: item.id, status: "approved" });
        }
        else if (item.type === "swap") swapMutation.mutate({ id: item.id, action: "approve" });
        else editMutation.mutate({ id: item.id, status: "approved" });
    };

    const confirmApproveOverShifts = () => {
        if (!approveTarget) return;
        leaveMutation.mutate({ id: approveTarget.id, status: "approved", acknowledge_shift_conflicts: true });
    };

    const confirmReject = () => {
        const item = rejectTarget;
        if (!item) return;
        const note = rejectionReason || undefined;

        if (item.type === "leave") {
            leaveMutation.mutate({ id: item.id, status: "rejected", rejection_reason: note });
        } else if (item.type === "swap") {
            swapMutation.mutate({ id: item.id, action: "reject", note });
        } else {
            editMutation.mutate({ id: item.id, status: "rejected", note });
        }
    };

    /* ── Render ─────────────────────────────────────────── */

    /**
     * Status filter chips.
     *
     * These were `Button variant="outline"`, which put the four options at the
     * same visual weight as every other outline button on the page and left the
     * selected one distinguishable only by fill. They are filters, so they read
     * as chips: the chosen one is filled in the brand at full contrast, the rest
     * carry their own count so you can see there is nothing under "Rejected"
     * before clicking it.
     */
    const statusChips = (
        <div
            role="group"
            aria-label="Filter by status"
            className="no-scrollbar -mx-4 flex items-center gap-1.5 overflow-x-auto px-4 py-0.5 sm:mx-0 sm:px-0 sm:flex-wrap"
        >
            {STATUSES.map(status => {
                const selected = statusFilter === status;
                return (
                    <button
                        key={status}
                        onClick={() => setStatusFilter(status)}
                        aria-pressed={selected}
                        className={cn(
                            "flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold capitalize transition-all",
                            selected
                                ? "border-[hsl(var(--brand))] bg-[hsl(var(--brand))] text-white shadow-sm font-bold"
                                // Foreground, not --muted-foreground: on the card
                                // surface these are the labels you scan, and a grey
                                // chip beside a filled one reads as disabled.
                                : "border-[hsl(var(--border))] bg-[hsl(var(--card))] text-[hsl(var(--foreground))] hover:bg-[hsl(var(--muted))] active:scale-95"
                        )}
                    >
                        {status}
                        <span
                            className={cn(
                                "rounded-full px-1.5 py-0.5 text-[10px] font-black tabular-nums",
                                selected
                                    ? "bg-white/25 text-white"
                                    : "bg-[hsl(var(--muted))] text-[hsl(215_20%_40%)]"
                            )}
                        >
                            {statusCounts[status]}
                        </span>
                    </button>
                );
            })}
        </div>
    );

    return (
        <DashboardLayout
            role={role}
            pageTitle="Approvals"
            pageDescription={
                totalPending === 0
                    ? "Nothing awaiting review"
                    : `${totalPending} request${totalPending === 1 ? "" : "s"} awaiting review`
            }
        >
            {/*
              One status region for the whole queue rather than a live region per
              badge. Three competing ones announce three bare numbers over the top
              of each other; this says the whole thing once, and only when it
              changes.
            */}
            <span role="status" aria-atomic="true" className="sr-only">
                {totalPending} request{totalPending === 1 ? "" : "s"} awaiting review:
                {" "}{pendingCounts.leave} leave,
                {" "}{pendingCounts.swap} shift,
                {" "}{pendingCounts.attendance_edit} attendance.
            </span>

            <Tabs
                value={activeType}
                onValueChange={value => setActiveType(value as ApprovalType)}
                className="w-full"
            >
                {/* Sticky Header on Mobile: holds page name, module tabs, and right-aligned actions (static on desktop) */}
                <div className="sticky -top-3 -mt-3 z-30 -mx-4 px-4 pt-3 pb-2.5 bg-[hsl(var(--background))]/95 backdrop-blur-md border-b border-[hsl(var(--border))]/40 mb-3 sm:static sm:top-auto sm:mt-0 sm:z-auto sm:mx-0 sm:px-0 sm:pt-0 sm:pb-0 sm:bg-transparent sm:backdrop-blur-none sm:border-0 sm:mb-4 transition-all">
                    {/* Mobile Header: provides natural gap and title context on mobile screens (hidden on lg where DashboardLayout renders title) */}
                    <div className="lg:hidden pb-2.5">
                        <div className="flex items-center justify-between gap-3">
                            <div>
                                <h1 className="text-xl font-bold tracking-tight text-[hsl(var(--foreground))]">
                                    Approvals
                                </h1>
                                <p className="text-xs text-[hsl(var(--muted-foreground))] mt-0.5">
                                    {totalPending === 0
                                        ? "Nothing awaiting review"
                                        : `${totalPending} request${totalPending === 1 ? "" : "s"} awaiting review`}
                                </p>
                            </div>
                            {totalPending > 0 && (
                                <span className="flex items-center gap-1.5 rounded-full bg-[hsl(var(--warning))]/15 border border-[hsl(var(--warning))]/30 px-2.5 py-1 text-xs font-semibold text-[hsl(var(--warning-fg))] shadow-xs">
                                    <span className="relative flex h-2 w-2">
                                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[hsl(var(--warning))] opacity-75" />
                                        <span className="relative inline-flex rounded-full h-2 w-2 bg-[hsl(var(--warning))]" />
                                    </span>
                                    {totalPending} Pending
                                </span>
                            )}
                        </div>
                    </div>

                    {/*
                      h-auto and p-1: the shared TabsList is a 36px pill built for
                      short text labels, and these carry an icon, a two-word name and
                      a count. At 36px the row clipped its own contents.
                    */}
                    <TabsList className="grid h-auto w-full grid-cols-3 gap-1 rounded-xl p-1 bg-[hsl(var(--muted))] border border-[hsl(var(--border))]/50">
                        {APPROVAL_TABS.map(type => {
                            const { label, icon: Icon } = TYPE_META[type];
                            const count = pendingCounts[type];
                            return (
                                <TabsTrigger
                                    key={type}
                                    value={type}
                                    // The whole phrase, because "Leave 4" read aloud
                                    // does not say what the 4 is.
                                    aria-label={count > 0 ? `${label}, ${count} pending` : `${label}, none pending`}
                                    className={cn(
                                        "h-10 sm:h-12 min-w-0 gap-1 sm:gap-1.5 rounded-lg px-1.5 sm:px-2 text-xs font-semibold sm:text-sm transition-all",
                                        // Inactive labels sat at --muted-foreground on
                                        // --muted: grey on grey, and 4.3:1 — under the
                                        // 4.5:1 floor for body text. hsl(215 20% 40%) is
                                        // the value the secondary badge already uses to
                                        // stay legible on this exact surface.
                                        "text-[hsl(215_20%_40%)]",
                                        "data-[state=active]:bg-[hsl(var(--card))] data-[state=active]:font-bold data-[state=active]:text-[hsl(var(--foreground))] data-[state=active]:shadow-sm data-[state=active]:border-[hsl(var(--border))]/30"
                                    )}
                                >
                                    <Icon size={15} aria-hidden="true" className="shrink-0" />
                                    {/* Never wraps to a second line, and never
                                        disappears entirely — "Attendance Edits" loses
                                        its second word below `sm` rather than its
                                        first, which is the half that identifies it. */}
                                    <span className="truncate">
                                        <span className="sm:hidden">{label.split(" ")[0]}</span>
                                        <span className="hidden sm:inline">{label}</span>
                                    </span>
                                    {count > 0 && (
                                        <span
                                            aria-hidden="true"
                                            // --danger-fg, not --danger: white on
                                            // --danger (0 84% 60%) is about 3.7:1, under
                                            // the floor for 10px text. The darker
                                            // foreground token clears 7:1 and still
                                            // reads as "needs attention".
                                            className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-[hsl(var(--danger-fg))] px-1.5 text-[10px] font-black tabular-nums text-white shadow-xs"
                                        >
                                            {count}
                                        </span>
                                    )}
                                </TabsTrigger>
                            );
                        })}
                    </TabsList>

                    {/* Toolbar:
                        - Big screens (sm+): View mode on the left, status chips on the right (untouched big screen UI).
                        - Mobile: View mode and Status dropdown aligned together on the RIGHT side.
                    */}
                    <div className="mt-2.5 sm:mt-4 flex items-center justify-end sm:justify-between gap-2.5 sm:gap-3">
                        {/* Big Screen: View Mode (left) */}
                        <div className="hidden sm:flex items-center rounded-lg bg-[hsl(var(--muted))] p-0.5 border border-[hsl(var(--border))]/40">
                            {([["list", "List", ListIcon], ["calendar", "Calendar", CalendarRange]] as const).map(([mode, label, Icon]) => (
                                <button
                                    key={mode}
                                    onClick={() => setViewMode(mode)}
                                    aria-pressed={viewMode === mode}
                                    aria-label={`${label} view`}
                                    className={cn(
                                        "flex h-9 items-center gap-1.5 rounded-md px-3 text-xs font-semibold transition-colors",
                                        viewMode === mode
                                            ? "bg-[hsl(var(--card))] text-[hsl(var(--foreground))] shadow-xs font-bold"
                                            : "text-[hsl(215_20%_40%)] hover:text-[hsl(var(--foreground))]"
                                    )}
                                >
                                    <Icon size={14} aria-hidden="true" className="sm:w-3.75 sm:h-3.75" />
                                    <span>{label}</span>
                                </button>
                            ))}
                        </div>

                        {/* Big Screen: Status Chips (right) */}
                        <div className="hidden sm:block">
                            {statusChips}
                        </div>

                        {/* Mobile App UI: Both View Mode and Status Dropdown aligned on the RIGHT side */}
                        <div className="flex sm:hidden items-center justify-end gap-2 w-full">
                            {/* View Mode Switcher */}
                            <div className="flex items-center rounded-lg bg-[hsl(var(--muted))] p-0.5 border border-[hsl(var(--border))]/40 shrink-0">
                                {([["list", "List", ListIcon], ["calendar", "Calendar", CalendarRange]] as const).map(([mode, label, Icon]) => (
                                    <button
                                        key={mode}
                                        onClick={() => setViewMode(mode)}
                                        aria-pressed={viewMode === mode}
                                        aria-label={`${label} view`}
                                        className={cn(
                                            "flex h-8 items-center gap-1.5 rounded-md px-2 text-xs font-semibold transition-colors",
                                            viewMode === mode
                                                ? "bg-[hsl(var(--card))] text-[hsl(var(--foreground))] shadow-xs font-bold"
                                                : "text-[hsl(215_20%_40%)] hover:text-[hsl(var(--foreground))]"
                                        )}
                                    >
                                        <Icon size={14} aria-hidden="true" />
                                        <span>{label}</span>
                                    </button>
                                ))}
                            </div>

                            {/* Status Dropdown */}
                            <div className="shrink-0">
                                <Select
                                    value={statusFilter}
                                    onValueChange={(val) => setStatusFilter(val as ApprovalStatus)}
                                >
                                    <SelectTrigger className="h-8 w-auto min-w-28 max-w-44 bg-[hsl(var(--card))] border-[hsl(var(--border))] rounded-lg text-xs font-semibold px-2.5 gap-1.5 shadow-xs">
                                        <div className="flex items-center gap-1.5 truncate">
                                            <span className="capitalize text-[hsl(var(--foreground))] truncate">
                                                {statusFilter === "all" ? "All" : statusFilter}
                                            </span>
                                            <span className="rounded-full bg-[hsl(var(--muted))] px-1.5 py-0.5 text-[10px] font-black text-[hsl(215_20%_40%)] tabular-nums shrink-0">
                                                {statusCounts[statusFilter]}
                                            </span>
                                        </div>
                                    </SelectTrigger>
                                    <SelectContent align="end" className="w-44">
                                        {STATUS_OPTIONS.map(opt => (
                                            <SelectItem key={opt.value} value={opt.value} className="text-xs font-medium cursor-pointer">
                                                <div className="flex items-center justify-between w-full gap-2">
                                                    <span className="capitalize">{opt.label}</span>
                                                    <span className="rounded-full bg-[hsl(var(--muted))] px-1.5 py-0.5 text-[10px] font-black text-[hsl(215_20%_40%)] tabular-nums">
                                                        {statusCounts[opt.value]}
                                                    </span>
                                                </div>
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            </div>
                        </div>
                    </div>
                </div>

                {/* One content panel per tab, all rendering the same two views —
                    the tab chooses the queue, the toggle chooses the shape. */}
                {APPROVAL_TABS.map(type => (
                    <TabsContent
                        key={type}
                        value={type}
                        className="mt-0 animate-in fade-in slide-in-from-bottom-2"
                    >
                        {viewMode === "calendar" ? (
                            <ApprovalsCalendar
                                items={visibleItems}
                                loading={loading}
                                onSelect={setDetailItem}
                                period={calendarPeriod}
                                onPeriodChange={setCalendarPeriod}
                                anchor={calendarAnchor}
                                onAnchorChange={setCalendarAnchor}
                                emptyHint={
                                    statusFilter === "all"
                                        ? `Use the arrows to look at another ${calendarPeriod}, or Today to come back.`
                                        : `Nothing ${statusFilter} here — try another status, or another ${calendarPeriod}.`
                                }
                            />
                        ) : (
                            <RequestList
                                items={visibleItems}
                                loading={loading}
                                statusFilter={statusFilter}
                                typeLabel={TYPE_META[type].label}
                                pending={pending}
                                onApprove={approveItem}
                                onReject={setRejectTarget}
                                onSelect={setDetailItem}
                                canDecide={canDecide}
                            />
                        )}
                    </TabsContent>
                ))}
            </Tabs>

            {/* The detail modal for deep inspection — works for both Calendar clicks and List card clicks */}
            <ApprovalDetailDialog
                item={detailItem}
                onClose={() => setDetailItem(null)}
                onApprove={approveItem}
                onReject={setRejectTarget}
                canDecide={canDecide}
            />

            <ApproveOverShiftsDialog
                request={approveTarget ? (() => {
                    const raw = approveTarget.raw as LeaveRow;
                    return {
                        start_date: String(raw.start_date ?? ""),
                        end_date: String(raw.end_date ?? ""),
                        conflicting_shifts: raw.conflicting_shifts,
                        LeaveType: raw.LeaveType?.name ? { name: raw.LeaveType.name } : null,
                    };
                })() : null}
                personName={approveTarget?.employeeName ?? ""}
                onClose={() => setApproveTarget(null)}
                onConfirm={confirmApproveOverShifts}
                isPending={leaveMutation.isPending}
            />

            <Dialog open={!!rejectTarget} onOpenChange={open => { if (!open) closeReject(); }}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>Reject this request?</DialogTitle>
                        <DialogDescription>
                            {rejectTarget
                                ? `${rejectTarget.employeeName} — ${rejectTarget.title}. ${rejectTarget.detail}`
                                : ""}
                        </DialogDescription>
                    </DialogHeader>
                    <div className="py-4">
                        <Input
                            id="rejection-reason"
                            label="Reason"
                            placeholder="Why this was rejected"
                            value={rejectionReason}
                            onChange={e => setRejectionReason(e.target.value)}
                            // Optional, and said so — an unlabelled empty box on a
                            // confirm dialog reads as something you have to fill in.
                            hint="Optional. The requester sees this."
                        />
                    </div>
                    <DialogFooter>
                        <Button variant="outline" onClick={closeReject}>Cancel</Button>
                        <Button variant="danger" onClick={confirmReject} loading={pending}>
                            Reject request
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </DashboardLayout>
    );
}

/* ── List view ──────────────────────────────────────────── */

/**
 * The cards, once, for all three types.
 *
 * This was three near-identical blocks of JSX — one per tab — each with its own
 * avatar colour, its own way of building the subtitle and its own copy of the
 * approve/reject pair. Three copies of a card is three places for the contrast
 * fix to be applied in two of them.
 */
function RequestList({
    items,
    loading,
    statusFilter,
    typeLabel,
    pending,
    onApprove,
    onReject,
    onSelect,
    canDecide = () => true,
}: {
    items: ApprovalItem[];
    loading?: boolean;
    statusFilter: ApprovalStatus;
    typeLabel: string;
    pending?: boolean;
    onApprove: (item: ApprovalItem) => void;
    onReject: (item: ApprovalItem) => void;
    onSelect?: (item: ApprovalItem) => void;
    /** Whether the viewer may approve or reject this item. Defaults to yes. */
    canDecide?: (item: ApprovalItem) => boolean;
}) {
    if (loading) {
        return (
            <div className="space-y-3">
                {[1, 2, 3].map(i => <div key={i} className="skeleton h-24 rounded-2xl" />)}
            </div>
        );
    }

    if (items.length === 0) {
        return (
            <div className="rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-8 sm:p-12 text-center">
                <Inbox size={40} className="mx-auto mb-3 text-[hsl(var(--muted-foreground))]" aria-hidden="true" />
                {/* Names the filter that produced the emptiness. "No requests
                    found" under a Rejected filter reads as "there are none at
                    all", which is a different and much more alarming claim. */}
                <p className="font-semibold text-[hsl(var(--foreground))]">
                    {statusFilter === "all"
                        ? `No ${typeLabel.toLowerCase()} requests`
                        : `No ${statusFilter} ${typeLabel.toLowerCase()} requests`}
                </p>
                <p className="mt-1 text-sm text-[hsl(215_20%_40%)]">
                    {statusFilter === "all"
                        ? "Nothing has been raised yet."
                        : "Try another status filter."}
                </p>
            </div>
        );
    }

    return (
        <div className="space-y-2.5">
            {items.map(item => {
                const Icon = TYPE_META[item.type].icon;
                return (
                    <article
                        key={`${item.type}-${item.id}`}
                        className={cn(
                            "rounded-2xl border bg-[hsl(var(--card))] p-3.5 sm:p-4 transition-all duration-150",
                            // Pending rows carry a warning edge, so the queue can
                            // be read down the left margin without parsing each
                            // badge. Decided rows stay quiet.
                            item.isPending
                                ? "border-[hsl(var(--warning))]/50 shadow-xs hover:border-[hsl(var(--warning))]/70"
                                : "border-[hsl(var(--border))] hover:border-[hsl(var(--border))]/80"
                        )}
                    >
                        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                            <div 
                                className="flex min-w-0 flex-1 items-start gap-3 cursor-pointer group"
                                onClick={() => onSelect?.(item)}
                            >
                                <span
                                    aria-hidden="true"
                                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))] border border-[hsl(var(--brand))]/15 shadow-xs group-hover:scale-105 transition-transform"
                                >
                                    <Icon size={19} />
                                </span>

                                <div className="min-w-0 flex-1">
                                    <div className="flex items-center justify-between gap-2 sm:block">
                                        <p className="truncate font-bold text-sm sm:text-base text-[hsl(var(--foreground))] group-hover:text-[hsl(var(--brand))] transition-colors">
                                            {item.employeeName}
                                        </p>
                                        {/* Status Badge in header for mobile */}
                                        <div className="sm:hidden shrink-0">
                                            <StatusBadge status={item.status} />
                                        </div>
                                    </div>
                                    {/* Foreground, not muted: the request itself is
                                        the thing being decided, and it was rendering
                                        in the same grey as the secondary metadata. */}
                                    <p className="mt-0.5 text-xs sm:text-sm font-semibold text-[hsl(var(--foreground))]">
                                        {item.title}
                                    </p>
                                    <p className="mt-0.5 text-xs text-[hsl(215_20%_40%)]">
                                        {item.detail}
                                        {item.type === "leave" && !!item.raw.document_url && (
                                            <span className="ml-2 inline-flex items-center gap-1 font-semibold text-[hsl(var(--brand))]">
                                                <Paperclip size={11} aria-hidden="true" /> Document
                                            </span>
                                        )}
                                        {item.type === "leave" && !item.raw.document_url && !!(item.raw.LeaveType as { requires_doc?: boolean } | null)?.requires_doc && (
                                            <span className="ml-2 inline-flex items-center gap-1 font-semibold text-[hsl(var(--warning))]">
                                                <Paperclip size={11} aria-hidden="true" /> Certificate missing
                                            </span>
                                        )}
                                    </p>
                                    {item.reason && (
                                        <p className="mt-1.5 rounded-md bg-[hsl(var(--muted))]/40 border-l-2 border-[hsl(var(--border))] px-2.5 py-1 text-xs italic text-[hsl(215_20%_40%)]">
                                            &ldquo;{item.reason}&rdquo;
                                        </p>
                                    )}
                                </div>
                            </div>

                            {/* Desktop status badge + action buttons (hidden sm:flex keeps desktop identical) */}
                            <div className="hidden sm:flex shrink-0 items-center gap-2">
                                <StatusBadge status={item.status} />
                                {item.isPending && canDecide(item) && (
                                    <>
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            disabled={pending}
                                            onClick={() => onReject(item)}
                                            className="h-11 gap-1.5 border-[hsl(var(--danger))]/40 text-[hsl(var(--danger-fg))]"
                                        >
                                            <XCircle size={15} aria-hidden="true" /> Reject
                                        </Button>
                                        <Button
                                            variant="success"
                                            size="sm"
                                            disabled={pending}
                                            onClick={() => onApprove(item)}
                                            className="h-11 gap-1.5"
                                        >
                                            <CheckCircle size={15} aria-hidden="true" /> Approve
                                        </Button>
                                    </>
                                )}
                            </div>

                            {/* Mobile Action Buttons: full width touch targets at bottom of card */}
                            {item.isPending && canDecide(item) && (
                                <div className="grid grid-cols-2 gap-2 pt-2.5 mt-1 border-t border-[hsl(var(--border))]/40 sm:hidden">
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        disabled={pending}
                                        onClick={() => onReject(item)}
                                        className="h-10 w-full justify-center gap-1.5 border-[hsl(var(--danger))]/40 text-[hsl(var(--danger-fg))] active:scale-[0.98] font-semibold text-xs"
                                    >
                                        <XCircle size={14} aria-hidden="true" /> Reject
                                    </Button>
                                    <Button
                                        variant="success"
                                        size="sm"
                                        disabled={pending}
                                        onClick={() => onApprove(item)}
                                        className="h-10 w-full justify-center gap-1.5 active:scale-[0.98] font-semibold text-xs shadow-xs"
                                    >
                                        <CheckCircle size={14} aria-hidden="true" /> Approve
                                    </Button>
                                </div>
                            )}
                        </div>
                    </article>
                );
            })}
        </div>
    );
}
