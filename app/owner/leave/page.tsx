"use client";

import React, { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { DashboardLayout } from "@/components/layout";
import { Card, CardContent, MetricCard } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { StatusBadge, Badge } from "@/components/ui/badge";
import {
    Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription
} from "@/components/ui/dialog";
import { apiGet, apiPost, apiPut, apiDelete } from "@/lib/api-client";
import { useModulePermissions } from "@/hooks/use-permissions";
import { toast } from "sonner";
import {
    CheckCircle, XCircle, Umbrella, Calendar, Clock, Plus,
    Settings2, FileText, ToggleLeft, ToggleRight, Pencil, Trash2,
    AlertTriangle
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { LeaveRequest, LeaveType as LeaveTypeRecord } from "@/types/database";
import type { ShiftConflict } from "@/lib/leave-logic";
import { formatLeaveRange } from "@/lib/leave-dates";
import { LeaveDocumentButton } from "@/components/leave/leave-document-dialog";
import { ShiftConflictNote, ApproveOverShiftsDialog } from "@/components/leave/shift-conflicts";

interface LeaveRecord extends LeaveRequest {
    Employee?: { first_name: string; last_name: string } | null;
    LeaveType?: { name: string; is_paid: boolean; requires_doc?: boolean } | null;
    /** Pending requests only: the shifts this leave sits on top of (GET /api/leave). */
    conflicting_shifts?: ShiftConflict[];
    roster_checked?: boolean;
}

type MainTab = "requests" | "types";
type StatusTab = "all" | "pending" | "approved" | "rejected";

const STATUS_TABS: { key: StatusTab; label: string }[] = [
    { key: "all", label: "All" },
    { key: "pending", label: "Pending" },
    { key: "approved", label: "Approved" },
    { key: "rejected", label: "Rejected" },
];

export default function OwnerLeavePage() {
    const queryClient = useQueryClient();
    const [mainTab, setMainTab] = useState<MainTab>("requests");
    const [statusTab, setStatusTab] = useState<StatusTab>("all");

    // Rejection dialog
    const [rejectTarget, setRejectTarget] = useState<string | null>(null);
    const [rejectionReason, setRejectionReason] = useState("");

    // "Approve over rostered shifts?" — the request being decided, when it
    // has shifts in its range. Nothing is approved blind: the shifts are
    // listed and the approval carries an explicit acknowledgement.
    const [approveTarget, setApproveTarget] = useState<LeaveRecord | null>(null);

    // Delete leave type dialog
    const [deleteTarget, setDeleteTarget] = useState<LeaveTypeRecord | null>(null);

    // New leave type dialog
    const [typeDialogOpen, setTypeDialogOpen] = useState(false);
    const [typeName, setTypeName] = useState("");
    const [typeIsPaid, setTypeIsPaid] = useState(true);
    const [typeAccrualRate, setTypeAccrualRate] = useState("");
    const [typeMaxCarryOver, setTypeMaxCarryOver] = useState("");
    const [typeRequiresDoc, setTypeRequiresDoc] = useState(false);
    const [editTypeTarget, setEditTypeTarget] = useState<LeaveTypeRecord | null>(null);

    // Reset form when dialog closes
    React.useEffect(() => {
        if (!typeDialogOpen) {
            resetTypeForm();
        }
    }, [typeDialogOpen]);

    // Data queries
    const { data: leaveRequests = [], isLoading } = useQuery({
        queryKey: ["leave-requests"],
        queryFn: () => apiGet<LeaveRecord[]>("/leave"),
    });

    const { data: leaveTypes = [], isLoading: typesLoading } = useQuery({
        queryKey: ["leave-types"],
        queryFn: () => apiGet<LeaveTypeRecord[]>("/leave/types"),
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

    const createTypeMutation = useMutation({
        mutationFn: (data: any) => apiPost("/leave/types", data),
        onSuccess: () => {
            toast.success("Leave type created & balances initialized!");
            queryClient.invalidateQueries({ queryKey: ["leave-types"] });
            setTypeDialogOpen(false);
            resetTypeForm();
        },
        onError: (err: Error) => toast.error(err.message),
    });

    const updateTypeMutation = useMutation({
        mutationFn: ({ id, ...data }: any) => apiPut(`/leave/types/${id}`, data),
        onSuccess: () => {
            toast.success("Leave type updated!");
            queryClient.invalidateQueries({ queryKey: ["leave-types"] });
            setTypeDialogOpen(false);
            resetTypeForm();
        },
        onError: (err: Error) => toast.error(err.message),
    });

    /* Leave types are configuration: adding and editing is a write, removing
       one is the delete an "Add & edit" role does not get. */
    const { canWrite: canEditLeaveTypes, canDelete: canDeleteLeaveTypes } =
        useModulePermissions("leave");

    const deleteTypeMutation = useMutation({
        mutationFn: (id: string) => apiDelete(`/leave/types/${id}`),
        onSuccess: () => {
            toast.success("Leave type deleted");
            queryClient.invalidateQueries({ queryKey: ["leave-types"] });
            setDeleteTarget(null);
        },
        onError: (err: Error) => toast.error(err.message),
    });

    function resetTypeForm() {
        setTypeName("");
        setTypeIsPaid(true);
        setTypeAccrualRate("");
        setTypeMaxCarryOver("");
        setTypeRequiresDoc(false);
        setEditTypeTarget(null);
    }

    function handleSaveType() {
        if (!typeName.trim()) return toast.error("Enter a leave type name");
        const payload = {
            name: typeName.trim(),
            is_paid: typeIsPaid,
            accrual_rate: typeAccrualRate ? Number(typeAccrualRate) : undefined,
            max_carry_over: typeMaxCarryOver ? Number(typeMaxCarryOver) : undefined,
            requires_doc: typeRequiresDoc,
        };

        if (editTypeTarget) {
            updateTypeMutation.mutate({ id: editTypeTarget.leave_type_id, ...payload });
        } else {
            createTypeMutation.mutate(payload);
        }
    }

    function openEditType(lt: LeaveTypeRecord) {
        setEditTypeTarget(lt);
        setTypeName(lt.name);
        setTypeIsPaid(lt.is_paid);
        setTypeAccrualRate(lt.accrual_rate?.toString() || "");
        setTypeMaxCarryOver(lt.max_carry_over?.toString() || "");
        setTypeRequiresDoc(lt.requires_doc);
        setTypeDialogOpen(true);
    }

    function handleReject(id: string) {
        setRejectTarget(id);
    }

    function confirmReject() {
        if (!rejectTarget) return;
        approveMutation.mutate({
            id: rejectTarget,
            status: "rejected",
            rejection_reason: rejectionReason.trim() || undefined,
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

    // Filter by status
    const filtered = leaveRequests.filter((lr) => {
        if (statusTab === "all") return true;
        return lr.status === statusTab;
    });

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
        if (emp) return `${emp.first_name ?? ""} ${emp.last_name ?? ""}`.trim();
        return lr.employee_id?.slice(0, 8) + "…";
    };

    const getEmployeeInitials = (lr: LeaveRecord) => {
        const emp = lr.Employee;
        if (emp) return `${emp.first_name?.[0] ?? ""}${emp.last_name?.[0] ?? ""}`;
        return "??";
    };

    return (
        <DashboardLayout
            role="owner"
            pageTitle="Leave Management"
            pageDescription="Review requests and configure leave types"
        >
            {/* Summary Metrics (at top of page) */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 sm:gap-4 mb-4 sm:mb-6">
                <MetricCard compact title="Total Requests" value={leaveRequests.length} icon={<Calendar size={24} />} />
                <MetricCard compact title="Pending" value={counts.pending} icon={<Clock size={24} />} />
                <MetricCard compact title="Pending Hours" value={`${totalPendingHours}h`} icon={<Umbrella size={24} />} />
                <MetricCard compact title="Approved" value={counts.approved} icon={<CheckCircle size={24} />} />
            </div>

            {/* Main Tabs: Requests vs Types — directly at the bottom of the cards */}
            <div className="flex items-center justify-between gap-2 mb-4 sm:mb-6">
                <div className="flex items-center gap-1.5 sm:gap-2">
                    <button
                        onClick={() => setMainTab("requests")}
                        className={cn(
                            "flex items-center gap-1.5 sm:gap-2 px-3 py-1.5 sm:px-4 sm:py-2 rounded-lg text-xs sm:text-sm font-medium transition-all",
                            mainTab === "requests"
                                ? "bg-[hsl(var(--brand))] text-white shadow-sm"
                                : "text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--muted))]"
                        )}
                    >
                        <Calendar size={15} /> Leave Requests
                    </button>
                    <button
                        onClick={() => setMainTab("types")}
                        className={cn(
                            "flex items-center gap-1.5 sm:gap-2 px-3 py-1.5 sm:px-4 sm:py-2 rounded-lg text-xs sm:text-sm font-medium transition-all",
                            mainTab === "types"
                                ? "bg-[hsl(var(--brand))] text-white shadow-sm"
                                : "text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--muted))]"
                        )}
                    >
                        <Settings2 size={15} /> Leave Types
                    </button>
                </div>
                {mainTab === "types" && canEditLeaveTypes && (
                    <Button size="sm" onClick={() => setTypeDialogOpen(true)} className="h-8 text-xs">
                        <Plus size={14} className="mr-1" /> New Type
                    </Button>
                )}
            </div>

            {mainTab === "requests" && (
                <>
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
                                                {/* Avatar */}
                                                <div className="flex h-8 w-8 sm:h-10 sm:w-10 shrink-0 items-center justify-center rounded-full bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))] text-xs sm:text-sm font-bold">
                                                    {getEmployeeInitials(lr)}
                                                </div>
                                                <div className="min-w-0 flex-1">
                                                    <p className="font-medium text-sm sm:text-base truncate">{getEmployeeName(lr)}</p>
                                                    <p className="text-xs sm:text-sm text-[hsl(var(--muted-foreground))]">
                                                        {lr.LeaveType?.name ?? "Leave"}
                                                        {lr.LeaveType?.is_paid === false && (
                                                            <span className="ml-1 text-[10px] sm:text-xs text-[hsl(var(--warning))] font-semibold">(Unpaid)</span>
                                                        )}
                                                        <span className="mx-1 sm:mx-1.5">·</span>
                                                        {formatLeaveRange(lr.start_date, lr.end_date)}
                                                        <span className="mx-1 sm:mx-1.5">·</span>
                                                        {lr.total_hours}h
                                                    </p>
                                                    {lr.reason && (
                                                        <p className="text-xs text-[hsl(var(--muted-foreground))] mt-0.5 italic truncate max-w-xs sm:max-w-md">"{lr.reason}"</p>
                                                    )}
                                                    {/* The certificate the employee had to upload was
                                                        never shown here — the one place an owner
                                                        decides the request. */}
                                                    <div className="mt-1.5 empty:hidden">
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
                                                )}
                                            </div>
                                        </div>
                                    </CardContent>
                                </Card>
                            ))}
                        </div>
                    )}
                </>
            )}

            {/* Leave Types Tab */}
            {mainTab === "types" && (
                <>
                    {typesLoading ? (
                        <div className="space-y-3">
                            {[1, 2, 3].map((i) => <div key={i} className="skeleton h-20 rounded-xl" />)}
                        </div>
                    ) : leaveTypes.length === 0 ? (
                        <Card>
                            <CardContent className="p-8 sm:p-12 text-center">
                                <Settings2 size={36} className="mx-auto mb-3 text-[hsl(var(--muted-foreground))]" />
                                <p className="text-sm sm:text-base text-[hsl(var(--muted-foreground))] mb-3">No leave types configured</p>
                                <Button onClick={() => setTypeDialogOpen(true)} size="sm">
                                    <Plus size={16} /> Create First Leave Type
                                </Button>
                            </CardContent>
                        </Card>
                    ) : (
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4">
                            {leaveTypes.map((lt) => (
                                <Card key={lt.leave_type_id} className="animate-slide-up">
                                    <CardContent className="p-3.5 sm:p-5">
                                        <div className="flex items-start justify-between mb-2 sm:mb-3">
                                            <div>
                                                <h3 className="font-semibold text-sm sm:text-base">{lt.name}</h3>
                                                <div className="flex items-center gap-1.5 sm:gap-2 mt-1">
                                                    <Badge variant={lt.is_paid ? "success" : "warning"}>
                                                        {lt.is_paid ? "Paid" : "Unpaid"}
                                                    </Badge>
                                                    {lt.requires_doc && (
                                                        <Badge variant="secondary">
                                                            <FileText size={10} className="mr-1" /> Docs Required
                                                        </Badge>
                                                    )}
                                                </div>
                                            </div>
                                            <div className="flex h-8 w-8 sm:h-10 sm:w-10 items-center justify-center rounded-lg sm:rounded-xl bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))]">
                                                <Umbrella size={16} />
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-1 sm:gap-2 mb-3 sm:mb-4">
                                            {canEditLeaveTypes && (
                                                <Button
                                                    variant="ghost"
                                                    size="sm"
                                                    className="h-7 px-2 text-xs text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--brand))]"
                                                    onClick={() => openEditType(lt)}
                                                >
                                                    <Pencil size={13} className="mr-1" /> Edit
                                                </Button>
                                            )}
                                            {canDeleteLeaveTypes && (
                                                <Button
                                                    variant="ghost"
                                                    size="sm"
                                                    className="h-7 px-2 text-xs text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--danger))]"
                                                    onClick={() => setDeleteTarget(lt)}
                                                >
                                                    <Trash2 size={13} className="mr-1" /> Delete
                                                </Button>
                                            )}
                                        </div>
                                        <div className="space-y-1 sm:space-y-1.5 text-xs sm:text-sm">
                                            {lt.accrual_rate !== null && lt.accrual_rate !== undefined && (
                                                <div className="flex justify-between text-[hsl(var(--muted-foreground))]">
                                                    <span>Accrual Rate</span>
                                                    <span className="font-medium text-[hsl(var(--foreground))]">
                                                        {lt.accrual_rate} hrs/hr worked
                                                    </span>
                                                </div>
                                            )}
                                            {lt.max_carry_over !== null && lt.max_carry_over !== undefined && (
                                                <div className="flex justify-between text-[hsl(var(--muted-foreground))]">
                                                    <span>Max Carry-Over</span>
                                                    <span className="font-medium text-[hsl(var(--foreground))]">
                                                        {lt.max_carry_over}h
                                                    </span>
                                                </div>
                                            )}
                                        </div>
                                    </CardContent>
                                </Card>
                            ))}
                        </div>
                    )}
                </>
            )}

            {/* Approve over rostered shifts */}
            <ApproveOverShiftsDialog
                request={approveTarget}
                personName={approveTarget ? getEmployeeName(approveTarget) : ""}
                onClose={() => setApproveTarget(null)}
                onConfirm={confirmApproveOverShifts}
                isPending={approveMutation.isPending}
            />

            {/* Rejection Reason Dialog */}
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

            {/* Create / Edit Leave Type Dialog */}
            <Dialog open={typeDialogOpen} onOpenChange={setTypeDialogOpen}>
                <DialogContent variant="sheet" className="sm:max-w-lg">
                    <div className="p-5 sm:p-6 border-b border-[hsl(var(--border))]">
                        <DialogHeader className="text-left space-y-1 pr-6">
                            <DialogTitle className="text-lg sm:text-xl font-bold">
                                {editTypeTarget ? "Edit Leave Type" : "Create Leave Type"}
                            </DialogTitle>
                            <DialogDescription className="text-xs sm:text-sm text-[hsl(var(--muted-foreground))]">
                                {editTypeTarget
                                    ? "Update the configuration for this leave category."
                                    : "Define a new leave category. Balances will be auto-created for all active employees."
                                }
                            </DialogDescription>
                        </DialogHeader>
                    </div>
                    <div className="p-5 sm:p-6 space-y-4 max-h-[60vh] overflow-y-auto">
                        <Input
                            label="Leave Type Name"
                            placeholder="e.g. Annual Leave, Sick Leave"
                            value={typeName}
                            onChange={(e) => setTypeName(e.target.value)}
                        />
                        <div className="space-y-2">
                            <div className="grid grid-cols-2 gap-3 items-start">
                                <Input
                                    label="Accrual Rate"
                                    type="number"
                                    step="0.0001"
                                    placeholder="e.g. 0.0769"
                                    value={typeAccrualRate}
                                    onChange={(e) => setTypeAccrualRate(e.target.value)}
                                />
                                <Input
                                    label="Max Carry-Over"
                                    type="number"
                                    placeholder="e.g. 40 hrs"
                                    value={typeMaxCarryOver}
                                    onChange={(e) => setTypeMaxCarryOver(e.target.value)}
                                />
                            </div>
                            <div className="flex items-start gap-1.5 text-xs text-[hsl(var(--muted-foreground))] font-medium">
                                <AlertTriangle size={13} className="shrink-0 text-amber-500 mt-0.5" />
                                <span>AU standard annual leave accrual is ~0.0769 hrs/hr worked (~4 weeks/yr).</span>
                            </div>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 sm:gap-3 pt-1">
                            <div
                                onClick={() => setTypeIsPaid(!typeIsPaid)}
                                className={cn(
                                    "flex items-center justify-between p-3 rounded-xl border transition-all cursor-pointer select-none",
                                    typeIsPaid
                                        ? "border-[hsl(var(--brand))] bg-[hsl(var(--brand-light))]/20"
                                        : "border-[hsl(var(--border))] bg-[hsl(var(--card))]"
                                )}
                            >
                                <div>
                                    <p className="text-xs sm:text-sm font-semibold text-[hsl(var(--foreground))]">
                                        {typeIsPaid ? "Paid Leave" : "Unpaid Leave"}
                                    </p>
                                    <p className="text-[10px] sm:text-xs text-[hsl(var(--muted-foreground))]">
                                        {typeIsPaid ? "Eligible for paid wages" : "No salary accrued"}
                                    </p>
                                </div>
                                {typeIsPaid
                                    ? <ToggleRight size={26} className="text-[hsl(var(--brand))]" />
                                    : <ToggleLeft size={26} className="text-[hsl(var(--muted-foreground))]" />
                                }
                            </div>
                            <div
                                onClick={() => setTypeRequiresDoc(!typeRequiresDoc)}
                                className={cn(
                                    "flex items-center justify-between p-3 rounded-xl border transition-all cursor-pointer select-none",
                                    typeRequiresDoc
                                        ? "border-[hsl(var(--brand))] bg-[hsl(var(--brand-light))]/20"
                                        : "border-[hsl(var(--border))] bg-[hsl(var(--card))]"
                                )}
                            >
                                <div>
                                    <p className="text-xs sm:text-sm font-semibold text-[hsl(var(--foreground))]">
                                        Supporting Docs
                                    </p>
                                    <p className="text-[10px] sm:text-xs text-[hsl(var(--muted-foreground))]">
                                        {typeRequiresDoc ? "Certificate required" : "Optional documents"}
                                    </p>
                                </div>
                                {typeRequiresDoc
                                    ? <ToggleRight size={26} className="text-[hsl(var(--brand))]" />
                                    : <ToggleLeft size={26} className="text-[hsl(var(--muted-foreground))]" />
                                }
                            </div>
                        </div>
                    </div>
                    <div className="p-4 sm:p-6 border-t border-[hsl(var(--border))] bg-[hsl(var(--card))]">
                        <DialogFooter className="gap-2 sm:gap-0">
                            <Button variant="outline" onClick={() => { setTypeDialogOpen(false); resetTypeForm(); }}>Cancel</Button>
                            <Button
                                loading={createTypeMutation.isPending || updateTypeMutation.isPending}
                                onClick={handleSaveType}
                            >
                                {editTypeTarget ? "Save Changes" : <><Plus size={16} /> Create Leave Type</>}
                            </Button>
                        </DialogFooter>
                    </div>
                </DialogContent>
            </Dialog>

            {/* Delete Leave Type Confirmation Dialog */}
            <Dialog open={!!deleteTarget} onOpenChange={() => setDeleteTarget(null)}>
                <DialogContent variant="sheet" className="sm:max-w-md">
                    <div className="p-5 sm:p-6 border-b border-[hsl(var(--border))]">
                        <div className="flex items-center gap-3">
                            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[hsl(var(--danger-light))] text-[hsl(var(--danger))]">
                                <Trash2 size={20} />
                            </div>
                            <DialogHeader className="text-left space-y-0.5 pr-6">
                                <DialogTitle className="text-lg sm:text-xl font-bold">Delete Leave Type</DialogTitle>
                                <DialogDescription className="text-xs sm:text-sm text-[hsl(var(--muted-foreground))]">
                                    This action cannot be undone.
                                </DialogDescription>
                            </DialogHeader>
                        </div>
                    </div>
                    <div className="p-5 sm:p-6 space-y-3">
                        <p className="text-sm text-[hsl(var(--foreground))]">
                            Are you sure you want to delete <span className="font-bold text-[hsl(var(--danger))]">"{deleteTarget?.name}"</span>?
                        </p>
                        <div className="p-4 rounded-xl border border-amber-300/80 bg-amber-500/10 dark:border-amber-500/40">
                            <div className="flex items-center gap-2 font-bold text-xs text-amber-700 dark:text-amber-300 mb-1.5">
                                <AlertTriangle size={16} className="shrink-0 text-amber-600 dark:text-amber-400" />
                                <span>Balance Warning</span>
                            </div>
                            <p className="text-xs text-[hsl(var(--foreground))] leading-relaxed font-medium">
                                Deleting this category will remove it from future requests and may affect existing employee leave balances configured for this type.
                            </p>
                        </div>
                    </div>
                    <div className="p-4 sm:p-6 border-t border-[hsl(var(--border))] bg-[hsl(var(--card))]">
                        <DialogFooter className="gap-2 sm:gap-0">
                            <Button variant="outline" onClick={() => setDeleteTarget(null)}>
                                Cancel
                            </Button>
                            <Button
                                variant="danger"
                                loading={deleteTypeMutation.isPending}
                                onClick={() => {
                                    if (deleteTarget) {
                                        deleteTypeMutation.mutate(deleteTarget.leave_type_id);
                                    }
                                }}
                            >
                                <Trash2 size={16} /> Delete Leave Type
                            </Button>
                        </DialogFooter>
                    </div>
                </DialogContent>
            </Dialog>
        </DashboardLayout>
    );
}
