"use client";

import React, { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { DashboardLayout } from "@/components/layout";
import { Card, CardContent, MetricCard } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge, StatusBadge } from "@/components/ui/badge";
import {
    Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription
} from "@/components/ui/dialog";
import { apiGet, apiPut, apiPost, apiDelete, apiUpload } from "@/lib/api-client";
import { useModulePermissions } from "@/hooks/use-permissions";
import { toast } from "sonner";
import {
    CheckCircle, XCircle, Umbrella, Calendar, Clock, Plus, Upload, Trash2
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { LeaveRequest, LeaveType, LeaveBalance } from "@/types/database";
import type { ShiftConflict } from "@/lib/leave-logic";
import { formatLeaveRange } from "@/lib/leave-dates";
import { useAuth } from "@/hooks/use-auth";
import { LeaveDocumentButton } from "@/components/leave/leave-document-dialog";
import { ShiftConflictNote, ApproveOverShiftsDialog } from "@/components/leave/shift-conflicts";

interface LeaveRecord extends LeaveRequest {
    Employee?: { first_name: string; last_name: string } | null;
    LeaveType?: { name: string; is_paid: boolean; requires_doc: boolean } | null;
    /** Pending requests only: the shifts this leave sits on top of (GET /api/leave). */
    conflicting_shifts?: ShiftConflict[];
    roster_checked?: boolean;
}

type StatusTab = "all" | "pending" | "approved" | "rejected";

const STATUS_TABS: { key: StatusTab; label: string }[] = [
    { key: "all", label: "All" },
    { key: "pending", label: "Pending" },
    { key: "approved", label: "Approved" },
    { key: "rejected", label: "Rejected" },
];

export default function ManagerLeavePage() {
    const queryClient = useQueryClient();
    const { user } = useAuth();
    const [statusTab, setStatusTab] = useState<StatusTab>("all");

    // Request Leave State
    const [requestOpen, setRequestOpen] = useState(false);
    const [startDate, setStartDate] = useState("");
    const [endDate, setEndDate] = useState("");
    const [leaveTypeId, setLeaveTypeId] = useState("");
    const [totalHours, setTotalHours] = useState("");
    const [reason, setReason] = useState("");
    const [file, setFile] = useState<File | null>(null);
    const [uploading, setUploading] = useState(false);
    /*
      Deciding OTHER people's leave is the module write. Cancelling your own
      pending request is deliberately NOT gated on it -- that is self-service,
      and /api/leave/[id] lets anyone withdraw their own pending request
      regardless of what their role can reach.
    */
    const { canWrite: canDecideLeave, canDelete: canDeleteLeave } = useModulePermissions("leave");

    const [cancelId, setCancelId] = useState<string | null>(null);

    // Reset form when dialog closes
    React.useEffect(() => {
        if (!requestOpen) {
            resetRequestForm();
        }
    }, [requestOpen]);

    // Rejection dialog
    const [rejectTarget, setRejectTarget] = useState<string | null>(null);
    const [rejectionReason, setRejectionReason] = useState("");

    // "Approve over rostered shifts?" — the request being decided, when it
    // has shifts in its range. Nothing is approved blind: the shifts are
    // listed and the approval carries an explicit acknowledgement.
    const [approveTarget, setApproveTarget] = useState<LeaveRecord | null>(null);

    // Data queries
    const { data: leaveRequests = [], isLoading } = useQuery({
        queryKey: ["leave-requests"],
        queryFn: () => apiGet<LeaveRecord[]>("/leave"),
    });

    const { data: leaveTypes = [] } = useQuery({
        queryKey: ["leave-types"],
        queryFn: () => apiGet<LeaveType[]>("/leave/types"),
    });

    const { data: leaveBalances = [] } = useQuery({
        queryKey: ["my-leave-balances"],
        queryFn: () => apiGet<LeaveBalance[]>("/leave/balances"),
    });

    // Mutations
    const approveMutation = useMutation({
        mutationFn: ({ id, status, rejection_reason, acknowledge_shift_conflicts }: {
            id: string; status: string; rejection_reason?: string; acknowledge_shift_conflicts?: boolean;
        }) => apiPut<{ released_shift_ids?: string[] }>(`/leave/${id}`, { status, rejection_reason, acknowledge_shift_conflicts }),
        onSuccess: (res, vars) => {
            const released = res?.released_shift_ids?.length ?? 0;
            toast.success(released > 0
                ? `Leave approved — ${released} shift${released === 1 ? "" : "s"} released from the roster`
                : `Leave request ${vars.status}`);
            queryClient.invalidateQueries({ queryKey: ["leave-requests"] });
            queryClient.invalidateQueries({ queryKey: ["shifts"] });
            setRejectTarget(null);
            setRejectionReason("");
            setApproveTarget(null);
        },
        onError: (err: Error, vars) => {
            // The list was stale and a shift appeared since it loaded: the API
            // refused with the shifts attached. Ask, don't just fail.
            if (err.message.startsWith("Approving will leave")) {
                queryClient.invalidateQueries({ queryKey: ["leave-requests"] });
                const fresh = leaveRequests.find(r => r.request_id === vars.id);
                if (fresh) setApproveTarget(fresh);
                toast.warning(err.message);
                return;
            }
            toast.error(err.message);
        },
    });

    const requestMutation = useMutation({
        mutationFn: (data: any) => apiPost("/leave", data),
        onSuccess: () => {
            toast.success("Leave request submitted!");
            queryClient.invalidateQueries({ queryKey: ["leave-requests"] });
            queryClient.invalidateQueries({ queryKey: ["my-leave-balances"] });
            setRequestOpen(false);
            resetRequestForm();
        },
        onError: (err: Error) => toast.error(err.message),
    });

    const cancelTarget = leaveRequests.find((r) => r.request_id === cancelId);
    const cancelIsOwn = !cancelTarget || cancelTarget.employee_id === user?.employee_id;

    const cancelMutation = useMutation({
        mutationFn: (id: string) => apiDelete(`/leave/${id}`),
        onSuccess: () => {
            toast.success("Leave request cancelled");
            queryClient.invalidateQueries({ queryKey: ["leave-requests"] });
            queryClient.invalidateQueries({ queryKey: ["my-leave-balances"] });
            setCancelId(null);
        },
        onError: (err: Error) => toast.error(err.message),
    });

    function resetRequestForm() {
        setStartDate("");
        setEndDate("");
        setLeaveTypeId("");
        setTotalHours("");
        setReason("");
        setFile(null);
        setUploading(false);
    }

    async function handleRequestSubmit() {
        if (!leaveTypeId) return toast.error("Select a leave type");
        if (!startDate || !endDate) return toast.error("Select dates");

        const selectedType = leaveTypes.find(lt => lt.leave_type_id === leaveTypeId);
        if (selectedType?.requires_doc && !file) {
            return toast.error(`A supporting document is required for ${selectedType.name}`);
        }

        let documentUrl = "";
        if (file) {
            setUploading(true);
            try {
                const formData = new FormData();
                formData.append("file", file);
                const uploadRes = await apiUpload<{ url: string }>("/upload/document", formData);
                documentUrl = uploadRes.url;
            } catch (err: any) {
                setUploading(false);
                return toast.error("File upload failed: " + err.message);
            }
            setUploading(false);
        }

        requestMutation.mutate({
            leave_type_id: leaveTypeId,
            start_date: startDate,
            end_date: endDate,
            total_hours: Number(totalHours) || 8, // fallback
            reason: reason || undefined,
            document_url: documentUrl || undefined,
        });
    }

    function handleReject(id: string) {
        setRejectTarget(id);
    }

    function confirmReject() {
        if (!rejectTarget) return;
        approveMutation.mutate({
            id: rejectTarget,
            status: "rejected",
            rejection_reason: rejectionReason || undefined,
        });
    }

    function handleApprove(lr: LeaveRecord) {
        if ((lr.conflicting_shifts?.length ?? 0) > 0) {
            setApproveTarget(lr);
            return;
        }
        approveMutation.mutate({ id: lr.request_id, status: "approved" });
    }

    function confirmApproveOverShifts() {
        if (!approveTarget) return;
        approveMutation.mutate({ id: approveTarget.request_id, status: "approved", acknowledge_shift_conflicts: true });
    }

    // Filtering
    const filtered = statusTab === "all"
        ? leaveRequests
        : leaveRequests.filter((l) => l.status === statusTab);

    const counts: Record<StatusTab, number> = {
        all: leaveRequests.length,
        pending: leaveRequests.filter((l) => l.status === "pending").length,
        approved: leaveRequests.filter((l) => l.status === "approved").length,
        rejected: leaveRequests.filter((l) => l.status === "rejected").length,
    };

    const totalPendingHours = leaveRequests
        .filter((l) => l.status === "pending")
        .reduce((s, l) => s + (l.total_hours || 0), 0);

    const getEmployeeName = (lr: LeaveRecord) => {
        const emp = lr.Employee;
        if (emp) return `${emp.first_name} ${emp.last_name}`;
        return lr.employee_id?.slice(0, 8) + "…";
    };

    const getEmployeeInitials = (lr: LeaveRecord) => {
        const emp = lr.Employee;
        if (emp) return `${emp.first_name?.[0] ?? ""}${emp.last_name?.[0] ?? ""}`;
        return "??";
    };

    return (
        <DashboardLayout
            role="manager"
            pageTitle="Leave Management"
            pageDescription="Review and manage employee leave requests"
            actions={
                <Button onClick={() => setRequestOpen(true)}>
                    <Plus size={16} /> Request Leave
                </Button>
            }
        >
            {/* Summary Metrics */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 sm:gap-4 mb-4 sm:mb-6">
                <MetricCard compact title="Total Requests" value={leaveRequests.length} icon={<Calendar size={24} />} />
                <MetricCard compact title="Pending" value={counts.pending} icon={<Clock size={24} />} />
                <MetricCard compact title="Pending Hours" value={`${totalPendingHours}h`} icon={<Umbrella size={24} />} />
                <MetricCard compact title="Approved" value={counts.approved} icon={<CheckCircle size={24} />} />
            </div>

            {/* Status Filter Tabs (Sticky Header) */}
            <div className="sticky top-0 z-20 bg-[hsl(var(--background))]/95 backdrop-blur-md pt-2 pb-2 -mx-4 px-4 sm:mx-0 sm:px-0 border-b border-[hsl(var(--border))] mb-4 overflow-x-auto flex items-center gap-1">
                {STATUS_TABS.map((tab) => (
                    <button
                        key={tab.key}
                        onClick={() => setStatusTab(tab.key)}
                        className={cn(
                            "relative px-3 py-1.5 sm:px-4 sm:py-2 text-xs sm:text-sm font-medium transition-colors shrink-0 rounded-lg",
                            statusTab === tab.key
                                ? "bg-[hsl(var(--brand))]/10 text-[hsl(var(--brand))] font-bold"
                                : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                        )}
                    >
                        {tab.label}
                        <span className={cn(
                            "ml-1.5 inline-flex h-4.5 min-w-4.5 sm:h-5 sm:min-w-5 items-center justify-center rounded-full px-1.5 text-[10px] font-bold",
                            statusTab === tab.key
                                ? "bg-[hsl(var(--brand))] text-white"
                                : "bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))]"
                        )}>
                            {counts[tab.key]}
                        </span>
                    </button>
                ))}
            </div>

            {/* Request List */}
            {isLoading ? (
                <div className="space-y-2.5 sm:space-y-3">
                    {[1, 2, 3].map((i) => <div key={i} className="skeleton h-20 sm:h-24 rounded-xl" />)}
                </div>
            ) : filtered.length === 0 ? (
                <Card>
                    <CardContent className="p-8 sm:p-12 text-center">
                        <Umbrella size={36} className="mx-auto mb-2 sm:mb-3 text-[hsl(var(--muted-foreground))]" />
                        <p className="text-sm sm:text-base text-[hsl(var(--muted-foreground))]">
                            {statusTab === "all" ? "No leave requests" : `No ${statusTab} leave requests`}
                        </p>
                    </CardContent>
                </Card>
            ) : (
                <div className="space-y-2.5 sm:space-y-3">
                    {filtered.map((lr) => (
                        <Card key={lr.request_id} className="animate-slide-up">
                            <CardContent className="p-3 sm:p-4">
                                <div className="flex items-center justify-between flex-wrap gap-3 sm:gap-4">
                                    <div className="flex items-center gap-3 sm:gap-4 min-w-0">
                                        <div className="flex h-8 w-8 sm:h-10 sm:w-10 shrink-0 items-center justify-center rounded-full bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))] text-xs sm:text-sm font-bold">
                                            {getEmployeeInitials(lr)}
                                        </div>
                                        <div className="min-w-0 flex-1">
                                            <p className="font-medium text-sm sm:text-base truncate">
                                                {getEmployeeName(lr)}
                                                {lr.employee_id === user?.employee_id && (
                                                    <Badge variant="secondary" className="ml-2 text-[10px]">My Request</Badge>
                                                )}
                                            </p>
                                            <p className="text-xs sm:text-sm text-[hsl(var(--muted-foreground))]">
                                                {lr.LeaveType?.name ?? "Leave"}
                                                {lr.LeaveType?.is_paid === false && (
                                                    <span className="ml-1 text-[10px] sm:text-xs text-[hsl(var(--warning))]">(Unpaid)</span>
                                                )}
                                                <span className="mx-1 sm:mx-1.5">·</span>
                                                {formatLeaveRange(lr.start_date, lr.end_date)}
                                                <span className="mx-1 sm:mx-1.5">·</span>
                                                {lr.total_hours}h
                                            </p>
                                            <div className="flex flex-wrap gap-2 mt-1">
                                                {lr.reason && (
                                                    <p className="text-xs text-[hsl(var(--muted-foreground))] italic truncate max-w-xs sm:max-w-md">"{lr.reason}"</p>
                                                )}
                                                <LeaveDocumentButton
                                                    requestId={lr.request_id}
                                                    hasDocument={!!lr.document_url}
                                                    requiresDocument={!!lr.LeaveType?.requires_doc}
                                                    title={`${getEmployeeName(lr)} · ${lr.LeaveType?.name ?? "Leave"}`}
                                                />
                                            </div>
                                            {lr.status === "pending" && (
                                                <ShiftConflictNote shifts={lr.conflicting_shifts} rosterChecked={lr.roster_checked} />
                                            )}
                                            {lr.rejection_reason && (
                                                <p className="text-xs text-[hsl(var(--danger))] mt-0.5">
                                                    Rejection: {lr.rejection_reason}
                                                </p>
                                            )}
                                        </div>
                                    </div>
                                    <div className="flex items-center gap-2 shrink-0">
                                        <StatusBadge status={lr.status} />
                                        {lr.status === "pending" && (
                                            lr.employee_id === user?.employee_id ? (
                                                <div className="flex items-center gap-2">
                                                    <span className="text-xs font-medium text-[hsl(var(--muted-foreground))] ml-1">
                                                        <Clock size={12} className="inline mr-1 -mt-0.5" />
                                                        Awaiting Owner
                                                    </span>
                                                    <Button
                                                        variant="ghost"
                                                        size="sm"
                                                        className="h-8 text-[hsl(var(--danger))]"
                                                        onClick={() => setCancelId(lr.request_id)}
                                                    >
                                                        <Trash2 size={14} />
                                                    </Button>
                                                </div>
                                            ) : canDecideLeave ? (
                                                <>
                                                    <Button
                                                        variant="ghost"
                                                        size="sm"
                                                        className="h-8 text-xs text-[hsl(var(--danger))]"
                                                        onClick={() => handleReject(lr.request_id)}
                                                    >
                                                        <XCircle size={14} className="mr-1" /> Reject
                                                    </Button>
                                                    <Button
                                                        size="sm"
                                                        variant="success"
                                                        className="h-8 text-xs"
                                                        onClick={() => handleApprove(lr)}
                                                    >
                                                        <CheckCircle size={14} className="mr-1" /> Approve
                                                    </Button>
                                                </>
                                            ) : null
                                        )}
                                        {/* Someone else's request: only "Full access" deletes it.
                                            Paid leave is part of a pay run and never deletable. */}
                                        {lr.employee_id !== user?.employee_id && canDeleteLeave && !lr.paid_in_payroll_id && (
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                className="h-8 text-[hsl(var(--danger))]"
                                                onClick={() => setCancelId(lr.request_id)}
                                                aria-label="Delete leave request"
                                            >
                                                <Trash2 size={14} />
                                            </Button>
                                        )}
                                    </div>
                                </div>
                            </CardContent>
                        </Card>
                    ))}
                </div>
            )}

            {/* ===== DIALOGS ===== */}

            {/* Request Leave Dialog */}
            <Dialog open={requestOpen} onOpenChange={setRequestOpen}>
                <DialogContent variant="sheet" className="sm:max-w-lg">
                    <div className="p-5 sm:p-6 border-b border-[hsl(var(--border))]">
                        <DialogHeader className="text-left space-y-1 pr-6">
                            <DialogTitle className="text-lg sm:text-xl font-bold">Request My Time Off</DialogTitle>
                            <DialogDescription className="text-xs sm:text-sm text-[hsl(var(--muted-foreground))]">
                                Submit your own leave request for owner review
                            </DialogDescription>
                        </DialogHeader>
                    </div>
                    <div className="p-5 sm:p-6 space-y-4 max-h-[60vh] overflow-y-auto">
                        <div className="space-y-1.5">
                            <label className="text-xs sm:text-sm font-medium">Leave Type</label>
                            <select
                                value={leaveTypeId}
                                onChange={(e) => setLeaveTypeId(e.target.value)}
                                className="flex h-10 w-full rounded-lg border border-[hsl(var(--input))] bg-transparent px-3 py-2 text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-[hsl(var(--ring))]/20 focus:border-[hsl(var(--brand))]"
                            >
                                <option value="" disabled>Select leave type</option>
                                {leaveTypes.map((lt) => (
                                    <option key={lt.leave_type_id} value={lt.leave_type_id}>
                                        {lt.name} {lt.is_paid ? "" : "(Unpaid)"}
                                    </option>
                                ))}
                            </select>
                        </div>
                        <div className="grid grid-cols-2 gap-3">
                            <Input label="From" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
                            <Input label="To" type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
                        </div>
                        <Input
                            label="Total Hours"
                            type="number"
                            placeholder="e.g. 8"
                            value={totalHours}
                            onChange={(e) => setTotalHours(e.target.value)}
                        />
                        <Input
                            label="Reason (optional)"
                            placeholder="e.g. Personal appointments"
                            value={reason}
                            onChange={(e) => setReason(e.target.value)}
                        />

                        {leaveTypes.find(lt => lt.leave_type_id === leaveTypeId)?.requires_doc && (
                            <div className="space-y-1.5">
                                <label className="text-xs sm:text-sm font-medium">
                                    Supporting Document
                                    <span className="text-[hsl(var(--danger))] ml-1">*</span>
                                </label>
                                <div className="flex items-center gap-3">
                                    <div className="relative flex-1">
                                        <input
                                            type="file"
                                            id="manager-leave-doc"
                                            className="sr-only"
                                            accept=".jpg,.jpeg,.png,.webp,.pdf"
                                            onChange={(e) => setFile(e.target.files?.[0] || null)}
                                        />
                                        <label
                                            htmlFor="manager-leave-doc"
                                            className={cn(
                                                "flex h-10 w-full cursor-pointer items-center justify-between rounded-lg border border-[hsl(var(--input))] bg-transparent px-3 py-2 text-xs sm:text-sm transition-colors hover:bg-[hsl(var(--muted))]",
                                                file ? "text-[hsl(var(--foreground))]" : "text-[hsl(var(--muted-foreground))]"
                                            )}
                                        >
                                            <span className="truncate">{file ? file.name : "Choose file..."}</span>
                                            <Upload size={16} />
                                        </label>
                                    </div>
                                </div>
                            </div>
                        )}
                    </div>
                    <div className="p-4 sm:p-6 border-t border-[hsl(var(--border))] bg-[hsl(var(--card))]">
                        <DialogFooter className="gap-2 sm:gap-0">
                            <Button variant="outline" onClick={() => { setRequestOpen(false); resetRequestForm(); }}>Cancel</Button>
                            <Button
                                onClick={handleRequestSubmit}
                                loading={requestMutation.isPending || uploading}
                            >
                                {uploading ? "Uploading..." : "Submit My Request"}
                            </Button>
                        </DialogFooter>
                    </div>
                </DialogContent>
            </Dialog>

            {/* Rejection Reason Dialog */}
            {/* Approve over rostered shifts */}
            <ApproveOverShiftsDialog
                request={approveTarget}
                personName={approveTarget ? getEmployeeName(approveTarget) : ""}
                onClose={() => setApproveTarget(null)}
                onConfirm={confirmApproveOverShifts}
                isPending={approveMutation.isPending}
            />

            <Dialog open={!!rejectTarget} onOpenChange={() => { setRejectTarget(null); setRejectionReason(""); }}>
                <DialogContent variant="sheet" className="sm:max-w-md">
                    <div className="p-5 sm:p-6 border-b border-[hsl(var(--border))]">
                        <DialogHeader className="text-left space-y-1 pr-6">
                            <DialogTitle className="text-lg sm:text-xl font-bold">Reject Leave Request</DialogTitle>
                            <DialogDescription className="text-xs sm:text-sm text-[hsl(var(--muted-foreground))]">
                                Provide a reason for rejecting this leave request (optional but recommended).
                            </DialogDescription>
                        </DialogHeader>
                    </div>
                    <div className="p-5 sm:p-6 py-4">
                        <Input
                            label="Rejection Reason"
                            placeholder="e.g. Insufficient staffing during this period"
                            value={rejectionReason}
                            onChange={(e) => setRejectionReason(e.target.value)}
                        />
                    </div>
                    <div className="p-4 sm:p-6 border-t border-[hsl(var(--border))] bg-[hsl(var(--card))]">
                        <DialogFooter className="gap-2 sm:gap-0">
                            <Button variant="outline" onClick={() => { setRejectTarget(null); setRejectionReason(""); }}>Cancel</Button>
                            <Button
                                variant="danger"
                                loading={approveMutation.isPending}
                                onClick={confirmReject}
                            >
                                <XCircle size={16} /> Reject Request
                            </Button>
                        </DialogFooter>
                    </div>
                </DialogContent>
            </Dialog>

            {/* Confirm Cancel Dialog */}
            <Dialog open={!!cancelId} onOpenChange={() => setCancelId(null)}>
                <DialogContent variant="sheet" className="sm:max-w-md">
                    <div className="p-5 sm:p-6 border-b border-[hsl(var(--border))]">
                        <DialogHeader className="text-left space-y-1 pr-6">
                            <DialogTitle className="text-lg sm:text-xl font-bold">
                                {cancelIsOwn ? "Cancel Leave Request?" : "Delete Leave Request?"}
                            </DialogTitle>
                            <DialogDescription className="text-xs sm:text-sm text-[hsl(var(--muted-foreground))]">
                                {cancelIsOwn
                                    ? "This will delete your leave request. This action cannot be undone."
                                    : `This will delete ${cancelTarget?.Employee?.first_name?.trim() ? `${cancelTarget.Employee.first_name.trim()}'s` : "this"} leave request. This action cannot be undone.`}
                            </DialogDescription>
                        </DialogHeader>
                    </div>
                    <div className="p-4 sm:p-6 border-t border-[hsl(var(--border))] bg-[hsl(var(--card))]">
                        <DialogFooter className="gap-2 sm:gap-0">
                            <Button variant="outline" onClick={() => setCancelId(null)}>Keep It</Button>
                            <Button
                                variant="danger"
                                loading={cancelMutation.isPending}
                                onClick={() => cancelId && cancelMutation.mutate(cancelId)}
                            >
                                {cancelIsOwn ? "Yes, Cancel Request" : "Yes, Delete Request"}
                            </Button>
                        </DialogFooter>
                    </div>
                </DialogContent>
            </Dialog>
        </DashboardLayout>
    );
}
