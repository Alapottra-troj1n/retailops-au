"use client";

import React, { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiGet, apiPut, apiPatch } from "@/lib/api-client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge, StatusBadge } from "@/components/ui/badge";
import {
    Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription
} from "@/components/ui/dialog";
import { toast } from "sonner";
import { Pencil, CheckCircle, XCircle, Umbrella, FileText } from "lucide-react";
import type { LeaveBalance, LeaveRequest } from "@/types/database";
import type { ShiftConflict } from "@/lib/leave-logic";
import { ApproveOverShiftsDialog } from "@/components/leave/shift-conflicts";

interface LeaveBalanceWithType extends LeaveBalance {
    LeaveType?: { name: string; is_paid: boolean } | null;
}

interface LeaveRequestWithType extends LeaveRequest {
    LeaveType?: { name: string } | null;
    Employee?: { first_name: string; last_name: string } | null;
    /** Pending only: the rostered shifts this leave sits on (GET /api/leave). */
    conflicting_shifts?: ShiftConflict[];
}

export function EmployeeLeave({ employeeId }: { employeeId: string }) {
    const queryClient = useQueryClient();

    // Adjustment dialog state
    const [adjustTarget, setAdjustTarget] = useState<LeaveBalanceWithType | null>(null);
    const [adjustAccrued, setAdjustAccrued] = useState("");
    const [adjustTaken, setAdjustTaken] = useState("");

    // Approval dialog
    const [rejectTarget, setRejectTarget] = useState<string | null>(null);
    const [rejectionReason, setRejectionReason] = useState("");
    // Leave over rostered shifts — the API needs an acknowledgement; ask first.
    const [approveTarget, setApproveTarget] = useState<LeaveRequestWithType | null>(null);

    // Fetch leave data for this specific employee
    const { data: balances = [], isLoading: balancesLoading } = useQuery({
        queryKey: ["employee-leave-balances", employeeId],
        queryFn: () => apiGet<LeaveBalanceWithType[]>("/leave/balances", { employee_id: employeeId }),
        enabled: !!employeeId,
    });

    const { data: requests = [], isLoading: requestsLoading } = useQuery({
        queryKey: ["employee-leave-requests", employeeId],
        queryFn: () => apiGet<LeaveRequestWithType[]>("/leave", { employee_id: employeeId }),
        enabled: !!employeeId,
    });

    // Balance adjustment mutation
    const adjustMutation = useMutation({
        mutationFn: ({ id, accrued_hours, taken_hours }: { id: string; accrued_hours?: number; taken_hours?: number }) =>
            apiPatch(`/leave/balances/${id}`, { accrued_hours, taken_hours }),
        onSuccess: () => {
            toast.success("Leave balance adjusted");
            queryClient.invalidateQueries({ queryKey: ["employee-leave-balances", employeeId] });
            setAdjustTarget(null);
        },
        onError: (err: Error) => toast.error(err.message),
    });

    // Leave approval/rejection mutation
    const actionMutation = useMutation({
        mutationFn: ({ id, status, rejection_reason, acknowledge_shift_conflicts }: {
            id: string; status: string; rejection_reason?: string; acknowledge_shift_conflicts?: boolean;
        }) => apiPut<{ released_shift_ids?: string[] }>(`/leave/${id}`, { status, rejection_reason, acknowledge_shift_conflicts }),
        onSuccess: (res, vars) => {
            const released = res?.released_shift_ids?.length ?? 0;
            toast.success(released > 0
                ? `Leave approved — ${released} shift${released === 1 ? "" : "s"} released from the roster`
                : `Leave request ${vars.status}`);
            queryClient.invalidateQueries({ queryKey: ["employee-leave-requests", employeeId] });
            queryClient.invalidateQueries({ queryKey: ["employee-leave-balances", employeeId] });
            queryClient.invalidateQueries({ queryKey: ["shifts"] });
            setRejectTarget(null);
            setRejectionReason("");
            setApproveTarget(null);
        },
        onError: (err: Error, vars) => {
            if (err.message.startsWith("Approving will leave")) {
                queryClient.invalidateQueries({ queryKey: ["employee-leave-requests", employeeId] });
                const fresh = requests.find(r => r.request_id === vars.id);
                if (fresh) setApproveTarget(fresh);
                toast.warning(err.message);
                return;
            }
            toast.error(err.message);
        },
    });

    function handleApprove(req: LeaveRequestWithType) {
        if ((req.conflicting_shifts?.length ?? 0) > 0) {
            setApproveTarget(req);
            return;
        }
        actionMutation.mutate({ id: req.request_id, status: "approved" });
    }

    function confirmApproveOverShifts() {
        if (!approveTarget) return;
        actionMutation.mutate({ id: approveTarget.request_id, status: "approved", acknowledge_shift_conflicts: true });
    }

    function openAdjust(b: LeaveBalanceWithType) {
        setAdjustTarget(b);
        setAdjustAccrued(String(b.accrued_hours));
        setAdjustTaken(String(b.taken_hours));
    }

    function handleAdjust() {
        if (!adjustTarget) return;
        adjustMutation.mutate({
            id: adjustTarget.balance_id,
            accrued_hours: Number(adjustAccrued),
            taken_hours: Number(adjustTaken),
        });
    }

    function confirmReject() {
        if (!rejectTarget) return;
        actionMutation.mutate({
            id: rejectTarget,
            status: "rejected",
            rejection_reason: rejectionReason || undefined,
        });
    }

    const isLoading = balancesLoading || requestsLoading;

    if (isLoading) return <div className="p-4 text-[hsl(var(--muted-foreground))]">Loading leave data...</div>;

    return (
        <div className="space-y-6">
            {/* Leave Balances */}
            <Card>
                <CardHeader className="flex flex-row items-center justify-between">
                    <CardTitle>Leave Balances</CardTitle>
                </CardHeader>
                <CardContent>
                    {balances.length > 0 ? (
                        <div className="grid grid-cols-2 sm:grid-cols-2 md:grid-cols-3 gap-2.5 sm:gap-4">
                            {balances.map((b) => {
                                const remaining = Math.max(0, (b.accrued_hours || 0) - (b.taken_hours || 0));
                                return (
                                    <div key={b.balance_id} className="p-3 sm:p-4 border border-[hsl(var(--border))] rounded-lg bg-[hsl(var(--muted))]/10 group relative">
                                        <div className="flex items-start justify-between mb-1.5 sm:mb-2">
                                            <h4 className="font-semibold text-xs sm:text-sm truncate">{b.LeaveType?.name || "Leave"}</h4>
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                className="opacity-0 group-hover:opacity-100 transition-opacity -mt-1 -mr-1 h-7 w-7 p-0"
                                                onClick={() => openAdjust(b)}
                                                title="Adjust balance"
                                            >
                                                <Pencil size={13} />
                                            </Button>
                                        </div>
                                        <div className="flex justify-between text-xs sm:text-sm">
                                            <span className="text-[hsl(var(--muted-foreground))]">Remaining</span>
                                            <span className="font-bold text-[hsl(var(--success))]">{remaining}h</span>
                                        </div>
                                        <div className="flex justify-between text-[11px] sm:text-xs mt-1">
                                            <span className="text-[hsl(var(--muted-foreground))]">Accrued</span>
                                            <span>{b.accrued_hours}h</span>
                                        </div>
                                        <div className="flex justify-between text-[11px] sm:text-xs mt-1">
                                            <span className="text-[hsl(var(--muted-foreground))]">Taken</span>
                                            <span>{b.taken_hours}h</span>
                                        </div>
                                        {b.pending_hours > 0 && (
                                            <div className="flex justify-between text-[11px] sm:text-xs mt-1">
                                                <span className="text-[hsl(var(--warning))]">Pending</span>
                                                <span className="text-[hsl(var(--warning))]">{b.pending_hours}h</span>
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    ) : (
                        <div className="text-center py-6 text-[hsl(var(--muted-foreground))]">
                            <Umbrella size={28} className="mx-auto mb-2 opacity-50" />
                            No leave balances found for this employee.
                        </div>
                    )}
                </CardContent>
            </Card>

            {/* Leave History */}
            <Card>
                <CardHeader>
                    <CardTitle>Leave History</CardTitle>
                </CardHeader>
                <CardContent>
                    {requests.length > 0 ? (
                        <div className="space-y-3">
                            {requests.map((req) => (
                                <div key={req.request_id} className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 p-4 border rounded-lg bg-[hsl(var(--muted))]/10">
                                    <div className="flex-1">
                                        <div className="flex items-center gap-2 mb-1">
                                            <p className="font-semibold">{req.LeaveType?.name || "Leave"}</p>
                                            <StatusBadge status={req.status} />
                                        </div>
                                        <p className="text-sm text-[hsl(var(--muted-foreground))]">
                                            {new Date(req.start_date).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" })}
                                            {" – "}
                                            {new Date(req.end_date).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" })}
                                            <span className="mx-1.5">·</span>
                                            {req.total_hours}h
                                        </p>
                                        <div className="flex flex-wrap gap-2 mt-1">
                                            {req.reason && (
                                                <p className="text-xs text-[hsl(var(--muted-foreground))] italic">"{req.reason}"</p>
                                            )}
                                            {req.document_url && (
                                                <a
                                                    href={req.document_url}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    className="text-[10px] flex items-center gap-1 text-[hsl(var(--brand))] hover:underline"
                                                >
                                                    <FileText size={10} /> View Document
                                                </a>
                                            )}
                                        </div>
                                        {req.rejection_reason && (
                                            <p className="text-xs text-[hsl(var(--danger))] mt-0.5">
                                                Rejection: {req.rejection_reason}
                                            </p>
                                        )}
                                    </div>
                                    {req.status === "pending" && (
                                        <div className="flex gap-2">
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                className="text-[hsl(var(--danger))]"
                                                onClick={() => setRejectTarget(req.request_id)}
                                            >
                                                <XCircle size={14} /> Reject
                                            </Button>
                                            <Button
                                                size="sm"
                                                variant="success"
                                                onClick={() => handleApprove(req)}
                                            >
                                                <CheckCircle size={14} /> Approve
                                            </Button>
                                        </div>
                                    )}
                                </div>
                            ))}
                        </div>
                    ) : (
                        <div className="text-center py-6 text-[hsl(var(--muted-foreground))]">
                            No leave requests found.
                        </div>
                    )}
                </CardContent>
            </Card>

            {/* Adjust Balance Dialog */}
            <Dialog open={!!adjustTarget} onOpenChange={() => setAdjustTarget(null)}>
                <DialogContent variant="sheet" className="sm:max-w-md">
                    <div className="p-5 sm:p-6 border-b border-[hsl(var(--border))]">
                        <DialogHeader className="text-left space-y-1 pr-6">
                            <DialogTitle className="text-lg sm:text-xl font-bold">Adjust Leave Balance</DialogTitle>
                            <DialogDescription className="text-xs sm:text-sm text-[hsl(var(--muted-foreground))]">
                                Manually adjust {adjustTarget?.LeaveType?.name || "leave"} balance for this employee.
                            </DialogDescription>
                        </DialogHeader>
                    </div>
                    <div className="p-5 sm:p-6 space-y-4 max-h-[60vh] overflow-y-auto">
                        <Input
                            label="Accrued Hours"
                            type="number"
                            value={adjustAccrued}
                            onChange={(e) => setAdjustAccrued(e.target.value)}
                        />
                        <Input
                            label="Taken Hours"
                            type="number"
                            value={adjustTaken}
                            onChange={(e) => setAdjustTaken(e.target.value)}
                        />
                        {adjustTarget && (
                            <div className="p-3 rounded-lg bg-[hsl(var(--muted))]/30 text-xs sm:text-sm">
                                <span className="text-[hsl(var(--muted-foreground))]">New remaining: </span>
                                <span className="font-bold text-[hsl(var(--success))]">
                                    {Math.max(0, Number(adjustAccrued || 0) - Number(adjustTaken || 0))}h
                                </span>
                            </div>
                        )}
                    </div>
                    <div className="p-4 sm:p-6 border-t border-[hsl(var(--border))] bg-[hsl(var(--card))]">
                        <DialogFooter className="gap-2 sm:gap-0">
                            <Button variant="outline" onClick={() => setAdjustTarget(null)}>Cancel</Button>
                            <Button loading={adjustMutation.isPending} onClick={handleAdjust}>
                                Save Adjustment
                            </Button>
                        </DialogFooter>
                    </div>
                </DialogContent>
            </Dialog>

            {/* Rejection Dialog */}
            <Dialog open={!!rejectTarget} onOpenChange={() => { setRejectTarget(null); setRejectionReason(""); }}>
                <DialogContent variant="sheet" className="sm:max-w-md">
                    <div className="p-5 sm:p-6 border-b border-[hsl(var(--border))]">
                        <DialogHeader className="text-left space-y-1 pr-6">
                            <DialogTitle className="text-lg sm:text-xl font-bold">Reject Leave Request</DialogTitle>
                            <DialogDescription className="text-xs sm:text-sm text-[hsl(var(--muted-foreground))]">
                                Provide a reason for rejecting this request.
                            </DialogDescription>
                        </DialogHeader>
                    </div>
                    <div className="p-5 sm:p-6 py-4">
                        <Input
                            label="Rejection Reason"
                            placeholder="e.g. Insufficient staffing"
                            value={rejectionReason}
                            onChange={(e) => setRejectionReason(e.target.value)}
                        />
                    </div>
                    <div className="p-4 sm:p-6 border-t border-[hsl(var(--border))] bg-[hsl(var(--card))]">
                        <DialogFooter className="gap-2 sm:gap-0">
                            <Button variant="outline" onClick={() => { setRejectTarget(null); setRejectionReason(""); }}>Cancel</Button>
                            <Button variant="danger" loading={actionMutation.isPending} onClick={confirmReject}>
                                <XCircle size={16} /> Reject
                            </Button>
                        </DialogFooter>
                    </div>
                </DialogContent>
            </Dialog>

            <ApproveOverShiftsDialog
                request={approveTarget}
                personName={approveTarget?.Employee ? `${approveTarget.Employee.first_name} ${approveTarget.Employee.last_name}`.trim() : ""}
                onClose={() => setApproveTarget(null)}
                onConfirm={confirmApproveOverShifts}
                isPending={actionMutation.isPending}
            />
        </div>
    );
}
