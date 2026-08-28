"use client";

import React, { useState, useMemo, useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { DashboardLayout } from "@/components/layout";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { StatusBadge } from "@/components/ui/badge";
import {
    Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription
} from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { apiGet, apiPut } from "@/lib/api-client";
import { toast } from "sonner";
import { CheckCircle, XCircle, Clock, Palmtree, ArrowLeftRight, Edit3, ArrowUpRight } from "lucide-react";
import Link from "next/link";
import { useAuth } from "@/hooks/use-auth";
import { cn } from "@/lib/utils";
import { useRealtimeInvalidator } from "@/hooks/use-realtime-invalidator";
import { useBusinessTimezone } from "@/lib/timezone-context";

type ApprovalStatus = "all" | "pending" | "approved" | "rejected";

interface ApprovalsHubProps {
    role: "owner" | "manager";
}

/** The tabs this hub owns. Timesheets are deliberately absent — see `activeTab`. */
const APPROVAL_TABS = ["leave", "swaps", "attendance_edits"];

export function ApprovalsHub({ role }: ApprovalsHubProps) {
    const queryClient = useQueryClient();
    const { user } = useAuth();
    const { businessTimezone } = useBusinessTimezone();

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
    const [activeTab, setActiveTab] = useState(() => {
        const requested = searchParams.get("tab");
        return requested && APPROVAL_TABS.includes(requested) ? requested : "leave";
    });
    const [statusFilter, setStatusFilter] = useState<ApprovalStatus>("pending");

    // Memoized configs for real-time invalidator
    const realtimeConfigs = useMemo(() => [
        { table: 'LeaveRequest', queryKeys: [['leave-requests']] },
        { table: 'ShiftSwapRequest', queryKeys: [['shift-swaps']] },
        { table: 'AttendanceEditRequest', queryKeys: [['attendance-edit-requests']] }
    ], []);

    // Real-time invalidation
    useRealtimeInvalidator(realtimeConfigs);

    // Sync tab with URL
    useEffect(() => {
        const tab = searchParams.get("tab");
        if (tab && APPROVAL_TABS.includes(tab)) {
            setActiveTab(tab);
        }
    }, [searchParams]);

    // Rejection dialog
    const [rejectTarget, setRejectTarget] = useState<{ id: string; type: "leave" | "swap" | "attendance_edit" } | null>(null);
    const [rejectionReason, setRejectionReason] = useState("");

    // Queries - Fetch all to allow quick filtering
    const { data: leaveRequests = [], isLoading: loadingLeave } = useQuery({
        queryKey: ["leave-requests", "all"],
        queryFn: () => apiGet<any[]>("/leave"),
    });

    const { data: shiftSwaps = [], isLoading: loadingSwaps } = useQuery({
        queryKey: ["shift-swaps", "all"],
        queryFn: () => apiGet<any[]>("/shifts/swaps"),
    });

    const { data: attendanceEdits = [], isLoading: loadingEdits } = useQuery({
        queryKey: ["attendance-edit-requests", "all"],
        queryFn: () => apiGet<any[]>("/attendance/requests?status=all"),
    });

    // Mutations
    const leaveMutation = useMutation({
        mutationFn: ({ id, status, rejection_reason }: { id: string; status: string; rejection_reason?: string }) =>
            apiPut(`/leave/${id}`, { status, rejection_reason }),
        onSuccess: () => {
            toast.success("Leave updated");
            queryClient.invalidateQueries({ queryKey: ["leave-requests"] });
            setRejectTarget(null);
            setRejectionReason("");
        },
        onError: (err: Error) => toast.error(err.message),
    });

    const swapMutation = useMutation({
        mutationFn: ({ id, action, note }: { id: string; action: "approve" | "reject"; note?: string }) =>
            apiPut(`/shifts/swaps/${id}`, { action, manager_note: note }),
        onSuccess: () => {
            toast.success("Shift swap updated");
            queryClient.invalidateQueries({ queryKey: ["shift-swaps"] });
            setRejectTarget(null);
            setRejectionReason("");
        },
        onError: (err: Error) => toast.error(err.message),
    });

    const editMutation = useMutation({
        mutationFn: ({ id, status, note }: { id: string; status: "approved" | "rejected"; note?: string }) =>
            apiPut(`/attendance/requests/${id}`, { status, manager_note: note }),
        onSuccess: (data: any, variables: any) => {
            toast.success(`Request ${variables.status}`);
            queryClient.invalidateQueries({ queryKey: ["attendance-edit-requests"] });
            queryClient.invalidateQueries({ queryKey: ["attendance-raw"] });
            setRejectTarget(null);
            setRejectionReason("");
        },
        onError: (err: Error) => toast.error(err.message),
    });

    // Filtering Logic
    const filterByStatus = (items: any[]) => {
        if (statusFilter === "all") return items;
        return items.filter(item => {
            const status = item.status?.toLowerCase();
            if (statusFilter === "pending") return status === "pending" || status === "pending_approval";
            return status === statusFilter;
        });
    };

    const filteredLeave = filterByStatus(leaveRequests);
    const filteredSwaps = filterByStatus(shiftSwaps);
    const filteredEdits = filterByStatus(attendanceEdits);

    const pendingLeave = leaveRequests.filter((l: any) => l.status === "pending").length;
    const pendingSwaps = shiftSwaps.filter((s: any) => s.status === "pending_approval").length;
    const pendingEdits = attendanceEdits.filter((e: any) => e.status === "pending").length;

    const pendingCount = pendingLeave + pendingSwaps + pendingEdits;

    function handleRejectTrigger(id: string, type: "leave" | "swap" | "attendance_edit") {
        setRejectTarget({ id, type });
    }

    function confirmReject() {
        if (!rejectTarget) return;

        if (rejectTarget.type === "leave") {
            leaveMutation.mutate({
                id: rejectTarget.id,
                status: "rejected",
                rejection_reason: rejectionReason || undefined,
            });
        } else if (rejectTarget.type === "swap") {
            swapMutation.mutate({
                id: rejectTarget.id,
                action: "reject",
                note: rejectionReason || undefined
            });
        } else if (rejectTarget.type === "attendance_edit") {
            editMutation.mutate({
                id: rejectTarget.id,
                status: "rejected",
                note: rejectionReason || undefined
            });
        }
    }

    const StatusFilterButtons = () => (
        <div className="flex gap-2 mb-6 overflow-x-auto pb-2">
            {(["all", "pending", "approved", "rejected"] as ApprovalStatus[]).map((status) => (
                <Button
                    key={status}
                    variant={statusFilter === status ? "default" : "outline"}
                    size="sm"
                    onClick={() => setStatusFilter(status)}
                    className="capitalize text-xs rounded-full px-4"
                >
                    {status}
                </Button>
            ))}
        </div>
    );

    return (
        <DashboardLayout
            role={role}
            pageTitle="Approvals Hub"
            pageDescription={`${pendingCount} items awaiting review`}
        >
            <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
                <TabsList className="grid w-full grid-cols-3 mb-4">
                    <TabsTrigger value="leave" className="flex items-center gap-2 relative">
                        <Palmtree size={16} /> Leave
                        {pendingLeave > 0 && (
                            <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-red-500 px-1.5 text-[10px] font-bold text-white">
                                {pendingLeave}
                            </span>
                        )}
                    </TabsTrigger>
                    <TabsTrigger value="swaps" className="flex items-center gap-2 relative">
                        <ArrowLeftRight size={16} /> Shift Requests
                        {pendingSwaps > 0 && (
                            <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-red-500 px-1.5 text-[10px] font-bold text-white">
                                {pendingSwaps}
                            </span>
                        )}
                    </TabsTrigger>
                    <TabsTrigger value="attendance_edits" className="flex items-center gap-2 relative">
                        <Edit3 size={16} /> Attendance Edits
                        {pendingEdits > 0 && (
                            <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-red-500 px-1.5 text-[10px] font-bold text-white">
                                {pendingEdits}
                            </span>
                        )}
                    </TabsTrigger>
                </TabsList>

                {/*
                  Where the fourth tab went.

                  Removing a tab silently leaves anyone who used it looking for
                  something that is no longer there, and the answer — the
                  Timesheet module — is a different page rather than a different
                  tab. One muted line, above the filters, naming the destination
                  and linking straight to it.
                */}
                <p className="mb-4 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    <Clock size={13} aria-hidden="true" />
                    Timesheets are approved in the Timesheet module, where the hours and flags are.
                    <Link
                        href={`/${role}/timesheets`}
                        className="inline-flex items-center gap-0.5 font-semibold text-[hsl(var(--brand))] underline-offset-2 hover:underline"
                    >
                        Open Timesheets
                        <ArrowUpRight size={13} aria-hidden="true" />
                    </Link>
                </p>

                <StatusFilterButtons />

                {/* Leave Content */}
                <TabsContent value="leave" className="space-y-4 animate-in fade-in slide-in-from-bottom-2">
                    {loadingLeave ? (
                        <div className="space-y-3">{[1, 2, 3].map(i => <Card key={i} className="h-20 skeleton" />)}</div>
                    ) : filteredLeave.length === 0 ? (
                        <Card><CardContent className="p-12 text-center text-muted-foreground">No leave requests found ✓</CardContent></Card>
                    ) : (
                        filteredLeave.map((lr: any) => (
                            <Card key={lr.request_id}>
                                <CardContent className="p-4 flex items-center justify-between flex-wrap gap-4">
                                    <div className="flex items-center gap-4">
                                        <div className="h-10 w-10 rounded-full bg-info-light flex items-center justify-center text-info">
                                            <Palmtree size={20} />
                                        </div>
                                        <div>
                                            <p className="font-semibold">{lr.Employee ? `${lr.Employee.first_name} ${lr.Employee.last_name}` : "Unknown"}</p>
                                            <p className="text-sm text-muted-foreground">
                                                {lr.LeaveType?.name || "Leave"} · {new Date(lr.start_date).toLocaleDateString("en-AU")} - {new Date(lr.end_date).toLocaleDateString("en-AU")} ({lr.total_hours}h)
                                            </p>
                                            {lr.reason && <p className="text-xs italic text-muted-foreground mt-1">"{lr.reason}"</p>}
                                        </div>
                                    </div>
                                    <div className="flex items-center gap-2">
                                        <StatusBadge status={lr.status} />
                                        {lr.status === "pending" && (
                                            <>
                                                <Button variant="ghost" size="sm" className="text-danger" onClick={() => handleRejectTrigger(lr.request_id, "leave")}>
                                                    <XCircle size={16} className="mr-1" /> Reject
                                                </Button>
                                                <Button size="sm" variant="success" onClick={() => leaveMutation.mutate({ id: lr.request_id, status: "approved" })}>
                                                    <CheckCircle size={16} className="mr-1" /> Approve
                                                </Button>
                                            </>
                                        )}
                                    </div>
                                </CardContent>
                            </Card>
                        ))
                    )}
                </TabsContent>

                {/* Swaps Content */}
                <TabsContent value="swaps" className="space-y-4 animate-in fade-in slide-in-from-bottom-2">
                    {loadingSwaps ? (
                        <div className="space-y-3">{[1, 2, 3].map(i => <Card key={i} className="h-20 skeleton" />)}</div>
                    ) : filteredSwaps.length === 0 ? (
                        <Card><CardContent className="p-12 text-center text-muted-foreground">No shift requests found ✓</CardContent></Card>
                    ) : (
                        filteredSwaps.map((swap: any) => (
                            <Card key={swap.request_id} className={cn(swap.status === "pending_approval" && "border-warning bg-warning-light")}>
                                <CardContent className="p-4 flex items-center justify-between flex-wrap gap-4">
                                    <div className="flex items-center gap-4">
                                        <div className="h-10 w-10 rounded-full bg-warning-light flex items-center justify-center text-warning">
                                            <ArrowLeftRight size={20} />
                                        </div>
                                        <div>
                                            <p className="font-semibold">
                                                {swap.Requester?.first_name} {swap.Requester?.last_name} {swap.target_shift_id ? "↔️" : "→"} {swap.TargetEmployee?.first_name} {swap.TargetEmployee?.last_name || "Pool"}
                                                <span className="ml-2 text-[10px] font-black uppercase tracking-widest px-2 py-0.5 rounded bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))] border border-[hsl(var(--border))]">
                                                    {swap.target_shift_id ? "Swap" : "Transfer"}
                                                </span>
                                            </p>
                                            <p className="text-sm text-muted-foreground">
                                                {new Date(swap.Shift?.start_time).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" })} ·
                                                {new Date(swap.Shift?.start_time).toLocaleTimeString("en-AU", { hour: "2-digit", minute: "2-digit", hour12: false })} -
                                                {new Date(swap.Shift?.end_time).toLocaleTimeString("en-AU", { hour: "2-digit", minute: "2-digit", hour12: false })}
                                            </p>
                                        </div>
                                    </div>
                                    <div className="flex items-center gap-2">
                                        <StatusBadge status={swap.status} />
                                        {swap.status === "pending_approval" && (
                                            <>
                                                <Button variant="outline" size="sm" className="bg-white text-danger" onClick={() => handleRejectTrigger(swap.request_id, "swap")}>
                                                    <XCircle size={16} className="mr-1" /> Reject
                                                </Button>
                                                <Button size="sm" variant="success" onClick={() => swapMutation.mutate({ id: swap.request_id, action: "approve" })}>
                                                    <CheckCircle size={16} className="mr-1" /> Approve
                                                </Button>
                                            </>
                                        )}
                                    </div>
                                </CardContent>
                            </Card>
                        ))
                    )}
                </TabsContent>

                {/* Attendance Edits Content */}
                <TabsContent value="attendance_edits" className="space-y-4 animate-in fade-in slide-in-from-bottom-2">
                    {loadingEdits ? (
                        <div className="space-y-3">{[1, 2, 3].map(i => <Card key={i} className="h-20 skeleton" />)}</div>
                    ) : filteredEdits.length === 0 ? (
                        <Card><CardContent className="p-12 text-center text-muted-foreground">No attendance edit requests found ✓</CardContent></Card>
                    ) : (
                        filteredEdits.map((edit: any) => (
                            <Card key={edit.request_id}>
                                <CardContent className="p-4 flex flex-col gap-4">
                                    <div className="flex items-center justify-between flex-wrap gap-4">
                                        <div className="flex items-center gap-4">
                                            <div className="h-10 w-10 rounded-full bg-brand-light flex items-center justify-center text-brand">
                                                <Clock size={20} />
                                            </div>
                                            <div>
                                                <p className="font-semibold">{edit.Employee ? `${edit.Employee.first_name} ${edit.Employee.last_name}` : "Unknown"}</p>
                                                <p className="text-sm text-muted-foreground">
                                                    Request for: {new Date(edit.requested_actual_start || edit.created_at).toLocaleDateString("en-AU")}
                                                </p>
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-2">
                                            <StatusBadge status={edit.status} />
                                            {edit.status === "pending" && (
                                                <>
                                                    <Button variant="ghost" size="sm" className="text-danger" onClick={() => handleRejectTrigger(edit.request_id, "attendance_edit")}>
                                                        <XCircle size={16} className="mr-1" /> Reject
                                                    </Button>
                                                    <Button size="sm" variant="success" onClick={() => editMutation.mutate({ id: edit.request_id, status: "approved" })}>
                                                        <CheckCircle size={16} className="mr-1" /> Approve
                                                    </Button>
                                                </>
                                            )}
                                        </div>
                                    </div>
                                    
                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 p-3 bg-muted/30 rounded-lg text-sm">
                                        <div>
                                            <p className="text-[10px] font-bold uppercase text-muted-foreground tracking-widest mb-1">Requested Changes</p>
                                            {edit.requested_actual_start && (
                                                <p>Clock In: <span className="font-mono font-bold">{new Date(edit.requested_actual_start).toLocaleTimeString("en-AU", { hour12: false, timeZone: businessTimezone })}</span></p>
                                            )}
                                            {edit.requested_actual_end && (
                                                <p>Clock Out: <span className="font-mono font-bold">{new Date(edit.requested_actual_end).toLocaleTimeString("en-AU", { hour12: false, timeZone: businessTimezone })}</span></p>
                                            )}
                                            {edit.requested_break_hours !== null && (
                                                <p>Breaks: <span className="font-mono font-bold">{edit.requested_break_hours}h</span></p>
                                            )}
                                        </div>
                                        <div>
                                            <p className="text-[10px] font-bold uppercase text-muted-foreground tracking-widest mb-1">Reason</p>
                                            <p className="italic">"{edit.reason}"</p>
                                        </div>
                                    </div>
                                </CardContent>
                            </Card>
                        ))
                    )}
                </TabsContent>
            </Tabs>

            {/* Rejection Dialog */}
            <Dialog open={!!rejectTarget} onOpenChange={() => { setRejectTarget(null); setRejectionReason(""); }}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>Reject Request</DialogTitle>
                        <DialogDescription>
                            Are you sure you want to reject this {rejectTarget?.type} request? Please provide a reason if necessary.
                        </DialogDescription>
                    </DialogHeader>
                    <div className="py-4">
                        <Input
                            placeholder="Reason for rejection (optional)"
                            value={rejectionReason}
                            onChange={(e) => setRejectionReason(e.target.value)}
                        />
                    </div>
                    <DialogFooter>
                        <Button variant="outline" onClick={() => { setRejectTarget(null); setRejectionReason(""); }}>Cancel</Button>
                        <Button
                            variant="danger"
                            onClick={confirmReject}
                            loading={leaveMutation.isPending || swapMutation.isPending || editMutation.isPending}
                        >
                            Confirm Rejection
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </DashboardLayout>
    );
}
