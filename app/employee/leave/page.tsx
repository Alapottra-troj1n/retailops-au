"use client";

import React, { useState, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { DashboardLayout } from "@/components/layout";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { StatusBadge } from "@/components/ui/badge";
import {
    Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription
} from "@/components/ui/dialog";
import { apiGet, apiPost, apiDelete, apiUpload } from "@/lib/api-client";
import { toast } from "sonner";
import { formatLeaveRange, weekdayHours } from "@/lib/leave-dates";
import { Umbrella, Plus, Calendar, Trash2, Upload } from "lucide-react";
import { cn } from "@/lib/utils";
import type { LeaveType, LeaveBalance } from "@/types/database";
import { LeaveDocumentButton } from "@/components/leave/leave-document-dialog";

interface LeaveBalanceWithType extends LeaveBalance {
    LeaveType?: { name: string; is_paid: boolean } | null;
}

export default function EmployeeLeavePage() {
    const queryClient = useQueryClient();
    const [requestOpen, setRequestOpen] = useState(false);
    const [startDate, setStartDate] = useState("");
    const [endDate, setEndDate] = useState("");
    const [leaveTypeId, setLeaveTypeId] = useState("");
    const [totalHours, setTotalHours] = useState("");
    const [reason, setReason] = useState("");
    const [cancelId, setCancelId] = useState<string | null>(null);

    // Reset form when dialog closes
    React.useEffect(() => {
        if (!requestOpen) {
            resetForm();
        }
    }, [requestOpen]);

    const { data: leaveRequests = [], isLoading } = useQuery({
        queryKey: ["my-leave"],
        queryFn: () => apiGet<any[]>("/leave"),
    });

    const { data: leaveBalances = [] } = useQuery({
        queryKey: ["my-leave-balances"],
        queryFn: () => apiGet<LeaveBalanceWithType[]>("/leave/balances"),
    });

    const { data: leaveTypes = [] } = useQuery({
        queryKey: ["leave-types"],
        queryFn: () => apiGet<LeaveType[]>("/leave/types"),
    });

    const [file, setFile] = useState<File | null>(null);
    const [uploading, setUploading] = useState(false);

    // Auto-select first leave type
    const selectedTypeId = leaveTypeId || leaveTypes[0]?.leave_type_id || "";

    // Find full leave type object
    const selectedType = leaveTypes.find(lt => lt.leave_type_id === selectedTypeId);

    // Calculate hours from date range (8h per weekday). Built from the date
    // parts, not `new Date("YYYY-MM-DD")` — that parses as UTC midnight and
    // put a Friday–Saturday request on Thursday–Friday (16h) for anyone
    // whose browser sits behind UTC.
    const estimatedHours = useMemo(() => weekdayHours(startDate, endDate), [startDate, endDate]);

    const requestMutation = useMutation({
        mutationFn: (data: any) => apiPost<{ conflicting_shifts?: unknown[] }>("/leave", data),
        onSuccess: (res) => {
            // Being rostered no longer blocks the request; say so, so the
            // employee is not surprised when the manager raises it.
            const rostered = res?.conflicting_shifts?.length ?? 0;
            if (rostered > 0) {
                toast.warning(
                    `Leave request submitted. You're rostered on ${rostered} day${rostered === 1 ? "" : "s"} in this period — your manager will see that when reviewing.`,
                    { duration: 8000 }
                );
            } else {
                toast.success("Leave request submitted!");
            }
            queryClient.invalidateQueries({ queryKey: ["my-leave"] });
            queryClient.invalidateQueries({ queryKey: ["my-leave-balances"] });
            setRequestOpen(false);
            resetForm();
        },
        onError: (err: Error) => toast.error(err.message),
    });

    const cancelMutation = useMutation({
        mutationFn: (id: string) => apiDelete(`/leave/${id}`),
        onSuccess: () => {
            toast.success("Leave request cancelled");
            queryClient.invalidateQueries({ queryKey: ["my-leave"] });
            queryClient.invalidateQueries({ queryKey: ["my-leave-balances"] });
            setCancelId(null);
        },
        onError: (err: Error) => toast.error(err.message),
    });

    function resetForm() {
        setStartDate("");
        setEndDate("");
        setLeaveTypeId("");
        setTotalHours("");
        setReason("");
        setFile(null);
        setUploading(false);
    }

    async function handleSubmit() {
        if (!selectedTypeId) return toast.error("Select a leave type");
        if (!startDate || !endDate) return toast.error("Select dates");
        const hours = totalHours ? Number(totalHours) : estimatedHours;
        if (!hours || hours <= 0) return toast.error("Enter valid hours");

        // Enforce document if required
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
            leave_type_id: selectedTypeId,
            start_date: startDate,
            end_date: endDate,
            total_hours: hours,
            reason: reason || undefined,
            document_url: documentUrl || undefined,
        });
    }

    // Find leave type name for each balance
    const getBalanceRemaining = (b: LeaveBalanceWithType) => {
        return Math.max(0, (b.accrued_hours || 0) - (b.taken_hours || 0));
    };

    return (
        <DashboardLayout
            role="employee"
            pageTitle="Leave"
            pageDescription="View balances and request time off"
            actions={
                <Button onClick={() => setRequestOpen(true)}>
                    <Plus size={16} /> Request Leave
                </Button>
            }
        >
            {/* Leave Balances */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 sm:gap-4 mb-4 sm:mb-8">
                {leaveBalances.length === 0 ? (
                    <Card className="col-span-full animate-slide-up">
                        <CardContent className="p-4 sm:p-5 text-center text-xs sm:text-sm text-[hsl(var(--muted-foreground))]">
                            No leave balances set up yet
                        </CardContent>
                    </Card>
                ) : (
                    leaveBalances.map((lb) => {
                        const remaining = getBalanceRemaining(lb);
                        const total = lb.accrued_hours || 0;
                        const pct = total > 0 ? Math.min((remaining / total) * 100, 100) : 0;
                        return (
                            <Card key={lb.balance_id} className="animate-slide-up">
                                <CardContent className="p-3 sm:p-5 text-center">
                                    <p className="text-xl sm:text-3xl font-bold text-[hsl(var(--brand))]">{remaining}h</p>
                                    <p className="text-xs sm:text-sm text-[hsl(var(--muted-foreground))] mt-0.5 sm:mt-1 font-medium truncate">
                                        {lb.LeaveType?.name || "Leave"}
                                    </p>
                                    <div className="text-[10px] text-[hsl(var(--muted-foreground))] mt-0.5 sm:mt-1 truncate">
                                        {lb.taken_hours || 0}h used · {total}h accrued
                                    </div>
                                    <div className="h-1 sm:h-1.5 w-full rounded-full bg-[hsl(var(--muted))] mt-2 sm:mt-3">
                                        <div
                                            className="h-full rounded-full bg-[hsl(var(--brand))] transition-all"
                                            style={{ width: `${pct}%` }}
                                        />
                                    </div>
                                </CardContent>
                            </Card>
                        );
                    })
                )}
            </div>

            {/* Leave Requests */}
            <h2 className="text-base sm:text-lg font-semibold mb-3 sm:mb-4">My Requests</h2>
            {isLoading ? (
                <div className="space-y-2.5 sm:space-y-3">
                    {[1, 2, 3].map((i) => <div key={i} className="skeleton h-20 rounded-xl" />)}
                </div>
            ) : leaveRequests.length === 0 ? (
                <Card>
                    <CardContent className="p-6 sm:p-8 text-center">
                        <Umbrella size={36} className="mx-auto mb-2 sm:mb-3 text-[hsl(var(--muted-foreground))]" />
                        <p className="text-xs sm:text-sm text-[hsl(var(--muted-foreground))]">No leave requests yet</p>
                    </CardContent>
                </Card>
            ) : (
                <div className="space-y-2.5 sm:space-y-3">
                    {leaveRequests.map((lr: any) => (
                        <Card key={lr.request_id} className="animate-slide-up">
                            <CardContent className="p-3 sm:p-4">
                                <div className="flex items-center justify-between flex-wrap gap-3">
                                    <div className="flex items-center gap-3 sm:gap-4 min-w-0">
                                        <div className="flex h-8 w-8 sm:h-10 sm:w-10 shrink-0 items-center justify-center rounded-full bg-[hsl(var(--info-light))]">
                                            <Calendar size={16} className="text-[hsl(var(--info))]" />
                                        </div>
                                        <div className="min-w-0 flex-1">
                                            <p className="font-medium text-sm sm:text-base capitalize truncate">
                                                {lr.LeaveType?.name || lr.leave_type || "Leave"}
                                            </p>
                                            <p className="text-xs sm:text-sm text-[hsl(var(--muted-foreground))]">
                                                {formatLeaveRange(lr.start_date, lr.end_date)}
                                                {" · "}{lr.total_hours}h
                                            </p>
                                            <div className="flex flex-wrap gap-2 mt-1">
                                                {lr.reason && (
                                                    <p className="text-xs text-[hsl(var(--muted-foreground))] italic truncate max-w-xs sm:max-w-md">"{lr.reason}"</p>
                                                )}
                                                <LeaveDocumentButton
                                                    requestId={lr.request_id}
                                                    hasDocument={!!lr.document_url}
                                                    title={lr.LeaveType?.name || lr.leave_type || "Leave"}
                                                />
                                            </div>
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
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                className="h-8 text-[hsl(var(--danger))]"
                                                onClick={() => setCancelId(lr.request_id)}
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

            {/* Request Leave Dialog */}
            <Dialog open={requestOpen} onOpenChange={setRequestOpen}>
                <DialogContent variant="sheet" className="sm:max-w-lg">
                    <div className="p-5 sm:p-6 border-b border-[hsl(var(--border))]">
                        <DialogHeader className="text-left space-y-1 pr-6">
                            <DialogTitle className="text-lg sm:text-xl font-bold">Request Time Off</DialogTitle>
                            <DialogDescription className="text-xs sm:text-sm text-[hsl(var(--muted-foreground))]">
                                Submit a new leave request for review
                            </DialogDescription>
                        </DialogHeader>
                    </div>
                    <div className="p-5 sm:p-6 space-y-4 max-h-[60vh] overflow-y-auto">
                        <div className="space-y-1.5">
                            <label className="text-xs sm:text-sm font-medium">Leave Type</label>
                            <select
                                value={selectedTypeId}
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
                            placeholder={estimatedHours ? `Estimated: ${estimatedHours}h` : "e.g. 40"}
                            value={totalHours}
                            onChange={(e) => setTotalHours(e.target.value)}
                            hint={estimatedHours ? `Auto-estimated ${estimatedHours}h (8h × weekdays)` : undefined}
                        />
                        <Input
                            label="Reason (optional)"
                            placeholder="e.g. Family holiday"
                            value={reason}
                            onChange={(e) => setReason(e.target.value)}
                        />

                        {selectedType?.requires_doc && (
                            <div className="space-y-1.5">
                                <label className="text-xs sm:text-sm font-medium">
                                    Supporting Document
                                    <span className="text-[hsl(var(--danger))] ml-1">*</span>
                                </label>
                                <div className="flex items-center gap-3">
                                    <div className="relative flex-1">
                                        <input
                                            type="file"
                                            id="leave-doc"
                                            className="sr-only"
                                            accept=".jpg,.jpeg,.png,.webp,.pdf"
                                            onChange={(e) => setFile(e.target.files?.[0] || null)}
                                        />
                                        <label
                                            htmlFor="leave-doc"
                                            className={cn(
                                                "flex h-10 w-full cursor-pointer items-center justify-between rounded-lg border border-[hsl(var(--input))] bg-transparent px-3 py-2 text-xs sm:text-sm transition-colors hover:bg-[hsl(var(--muted))]",
                                                file ? "text-[hsl(var(--foreground))]" : "text-[hsl(var(--muted-foreground))]"
                                            )}
                                        >
                                            <span className="truncate">{file ? file.name : "Choose file..."}</span>
                                            <Upload size={16} />
                                        </label>
                                    </div>
                                    {file && (
                                        <Button variant="ghost" size="sm" onClick={() => setFile(null)} className="h-10">
                                            Clear
                                        </Button>
                                    )}
                                </div>
                                <p className="text-[10px] text-[hsl(var(--muted-foreground))]">
                                    A medical certificate or proof is required for this leave type. Max 5MB (JPG, PNG, PDF).
                                </p>
                            </div>
                        )}
                    </div>
                    <div className="p-4 sm:p-6 border-t border-[hsl(var(--border))] bg-[hsl(var(--card))]">
                        <DialogFooter className="gap-2 sm:gap-0">
                            <Button variant="outline" onClick={() => { setRequestOpen(false); resetForm(); }}>Cancel</Button>
                            <Button
                                onClick={handleSubmit}
                                loading={requestMutation.isPending || uploading}
                            >
                                {uploading ? "Uploading..." : "Submit Request"}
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
                            <DialogTitle className="text-lg sm:text-xl font-bold">Cancel Leave Request?</DialogTitle>
                            <DialogDescription className="text-xs sm:text-sm text-[hsl(var(--muted-foreground))]">
                                This will delete your pending leave request. This action cannot be undone.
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
                                Yes, Cancel Request
                            </Button>
                        </DialogFooter>
                    </div>
                </DialogContent>
            </Dialog>
        </DashboardLayout>
    );
}
