"use client";

import React, { useState, useMemo } from "react";
import Link from "next/link";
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
import { apiGet, apiPut } from "@/lib/api-client";
import { toast } from "sonner";
import {
    CheckCircle, XCircle, Clock, ArrowUpRight,
    List as ListIcon, CalendarRange, Inbox,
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

export function ApprovalsHub({ role }: ApprovalsHubProps) {
    const queryClient = useQueryClient();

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

    /* ── Queries ────────────────────────────────────────── */

    const { data: leaveRequests = [], isLoading: loadingLeave } = useQuery({
        queryKey: ["leave-requests", "all"],
        queryFn: () => apiGet<LeaveRow[]>("/leave"),
    });

    const { data: shiftSwaps = [], isLoading: loadingSwaps } = useQuery({
        queryKey: ["shift-swaps", "all"],
        queryFn: () => apiGet<SwapRow[]>("/shifts/swaps"),
    });

    const { data: attendanceEdits = [], isLoading: loadingEdits } = useQuery({
        queryKey: ["attendance-edit-requests", "all"],
        queryFn: () => apiGet<EditRow[]>("/attendance/requests?status=all"),
    });

    /* ── Mutations ──────────────────────────────────────── */

    const leaveMutation = useMutation({
        mutationFn: ({ id, status, rejection_reason }: { id: string; status: string; rejection_reason?: string }) =>
            apiPut(`/leave/${id}`, { status, rejection_reason }),
        onSuccess: () => {
            toast.success("Leave updated");
            queryClient.invalidateQueries({ queryKey: ["leave-requests"] });
            closeReject();
        },
        onError: (err: Error) => toast.error(err.message),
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
        if (item.type === "leave") leaveMutation.mutate({ id: item.id, status: "approved" });
        else if (item.type === "swap") swapMutation.mutate({ id: item.id, action: "approve" });
        else editMutation.mutate({ id: item.id, status: "approved" });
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
        <div role="group" aria-label="Filter by status" className="flex flex-wrap items-center gap-1.5">
            {STATUSES.map(status => {
                const selected = statusFilter === status;
                return (
                    <button
                        key={status}
                        onClick={() => setStatusFilter(status)}
                        aria-pressed={selected}
                        className={cn(
                            "flex h-9 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold capitalize transition-colors",
                            selected
                                ? "border-[hsl(var(--brand))] bg-[hsl(var(--brand))] text-white shadow-sm"
                                // Foreground, not --muted-foreground: on the card
                                // surface these are the labels you scan, and a grey
                                // chip beside a filled one reads as disabled.
                                : "border-[hsl(var(--border))] bg-[hsl(var(--card))] text-[hsl(var(--foreground))] hover:bg-[hsl(var(--muted))]"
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
                {/*
                  h-auto and p-1: the shared TabsList is a 36px pill built for
                  short text labels, and these carry an icon, a two-word name and
                  a count. At 36px the row clipped its own contents.
                */}
                <TabsList className="grid h-auto w-full grid-cols-3 gap-1 rounded-xl p-1">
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
                                    "h-11 min-w-0 gap-1.5 rounded-lg px-2 text-xs font-semibold sm:text-sm",
                                    // Inactive labels sat at --muted-foreground on
                                    // --muted: grey on grey, and 4.3:1 — under the
                                    // 4.5:1 floor for body text. hsl(215 20% 40%) is
                                    // the value the secondary badge already uses to
                                    // stay legible on this exact surface.
                                    "text-[hsl(215_20%_40%)]",
                                    "data-[state=active]:bg-[hsl(var(--card))] data-[state=active]:font-bold data-[state=active]:text-[hsl(var(--foreground))] data-[state=active]:shadow-sm"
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
                                        className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-[hsl(var(--danger-fg))] px-1.5 text-[10px] font-black tabular-nums text-white"
                                    >
                                        {count}
                                    </span>
                                )}
                            </TabsTrigger>
                        );
                    })}
                </TabsList>

                {/*
                  Where the fourth tab went.

                  Removing a tab silently leaves anyone who used it looking for
                  something that is no longer there, and the answer — the
                  Timesheet module — is a different page rather than a different
                  tab. One line, naming the destination and linking to it.
                */}
                <p className="mt-3 flex flex-wrap items-center gap-1.5 rounded-lg bg-[hsl(var(--muted))]/60 px-3 py-2 text-xs text-[hsl(215_20%_40%)]">
                    <Clock size={13} aria-hidden="true" className="shrink-0" />
                    Timesheets are approved in the Timesheet module, where the hours and flags are.
                    <Link
                        href={`/${role}/timesheets`}
                        className="inline-flex items-center gap-0.5 font-bold text-[hsl(var(--brand))] underline-offset-2 hover:underline"
                    >
                        Open Timesheets
                        <ArrowUpRight size={13} aria-hidden="true" />
                    </Link>
                </p>

                {/* Toolbar: how you are looking on the left, what you are looking
                    at on the right. Shared by both views so the filter cannot mean
                    one thing in the list and another in the grid. */}
                <div className="mt-4 mb-4 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center rounded-lg bg-[hsl(var(--muted))] p-0.5">
                        {([["list", "List", ListIcon], ["calendar", "Calendar", CalendarRange]] as const).map(([mode, label, Icon]) => (
                            <button
                                key={mode}
                                onClick={() => setViewMode(mode)}
                                aria-pressed={viewMode === mode}
                                aria-label={`${label} view`}
                                className={cn(
                                    "flex h-9 items-center gap-1.5 rounded-md px-3 text-xs font-semibold transition-colors",
                                    viewMode === mode
                                        ? "bg-[hsl(var(--card))] text-[hsl(var(--foreground))] shadow-sm"
                                        : "text-[hsl(215_20%_40%)] hover:text-[hsl(var(--foreground))]"
                                )}
                            >
                                <Icon size={15} aria-hidden="true" />
                                <span className="hidden sm:inline">{label}</span>
                            </button>
                        ))}
                    </div>

                    {statusChips}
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
                            />
                        )}
                    </TabsContent>
                ))}
            </Tabs>

            {/* The calendar's route to the same two decisions — a day cell has no
                room for a pair of buttons. */}
            <ApprovalDetailDialog
                item={detailItem}
                onClose={() => setDetailItem(null)}
                onApprove={approveItem}
                onReject={setRejectTarget}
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
}: {
    items: ApprovalItem[];
    loading?: boolean;
    statusFilter: ApprovalStatus;
    typeLabel: string;
    pending?: boolean;
    onApprove: (item: ApprovalItem) => void;
    onReject: (item: ApprovalItem) => void;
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
            <div className="rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-12 text-center">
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
                            "rounded-2xl border bg-[hsl(var(--card))] p-4 transition-colors",
                            // Pending rows carry a warning edge, so the queue can
                            // be read down the left margin without parsing each
                            // badge. Decided rows stay quiet.
                            item.isPending
                                ? "border-[hsl(var(--warning))]/50 shadow-xs"
                                : "border-[hsl(var(--border))]"
                        )}
                    >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="flex min-w-0 flex-1 items-start gap-3">
                                <span
                                    aria-hidden="true"
                                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))]"
                                >
                                    <Icon size={19} />
                                </span>

                                <div className="min-w-0 flex-1">
                                    <p className="truncate font-bold text-[hsl(var(--foreground))]">
                                        {item.employeeName}
                                    </p>
                                    {/* Foreground, not muted: the request itself is
                                        the thing being decided, and it was rendering
                                        in the same grey as the secondary metadata. */}
                                    <p className="mt-0.5 text-sm font-medium text-[hsl(var(--foreground))]">
                                        {item.title}
                                    </p>
                                    <p className="mt-0.5 text-xs text-[hsl(215_20%_40%)]">
                                        {item.detail}
                                    </p>
                                    {item.reason && (
                                        <p className="mt-1.5 border-l-2 border-[hsl(var(--border))] pl-2 text-xs italic text-[hsl(215_20%_40%)]">
                                            &ldquo;{item.reason}&rdquo;
                                        </p>
                                    )}
                                </div>
                            </div>

                            <div className="flex shrink-0 flex-wrap items-center gap-2">
                                <StatusBadge status={item.status} />
                                {item.isPending && (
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
                        </div>
                    </article>
                );
            })}
        </div>
    );
}
