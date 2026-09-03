"use client";

import React, { useState, useMemo, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
    Dialog, DialogContent, DialogBody, DialogHeader, DialogTitle, DialogDescription,
    DialogFooter, sheetHeaderClass
} from "@/components/ui/dialog";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import {
    Tabs,
    TabsContent,
    TabsList,
    TabsTrigger,
} from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { apiGet, apiPost } from "@/lib/api-client";
import { toast } from "sonner";
import {
    ArrowLeftRight,
    Users,
    Info,
    ArrowRight,
    RefreshCw,
    AlertCircle,
    CalendarDays,
    Clock,
    UserCheck,
    CheckCircle2
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useBusinessTimezone } from "@/lib/timezone-context";
import { getDateInTimezone } from "@/lib/timezone-utils";

interface ShiftSwapDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    shift: any;
    role: "employee" | "manager" | "owner";
}

export function ShiftSwapDialog({ open, onOpenChange, shift, role }: ShiftSwapDialogProps) {
    const { businessTimezone } = useBusinessTimezone();
    const queryClient = useQueryClient();
    const [targetEmployee, setTargetEmployee] = useState("");
    const [targetShift, setTargetShift] = useState("");
    const [offerType, setOfferType] = useState<"transfer" | "swap" | "pool">("transfer");
    const [poolType, setPoolType] = useState<"transfer" | "swap">("transfer");

    // Safe shift fields
    const shiftId = shift?.shift_id;
    const shiftStartTime = shift?.start_time;
    const shiftEndTime = shift?.end_time;
    const shiftType = shift?.shift_type;

    // Fetch conflict-free colleagues based on the specific shift
    const { data: colleagues = [], isLoading: isLoadingColleagues } = useQuery({
        queryKey: ["available-colleagues", shiftId, offerType],
        queryFn: async () => {
            if (!shiftId) return [];
            const onlyWithShifts = offerType === "swap" ? "&only_with_shifts=true" : "";
            const data = await apiGet<any[]>(`/employees?exclude_conflicts_for_shift=${shiftId}&exclude_self=true${onlyWithShifts}`);
            return Array.isArray(data) ? data : [];
        },
        enabled: !!shiftId && open && (offerType === "transfer" || offerType === "swap"),
    });

    const { data: rawColleagueShifts = [], isLoading: isLoadingShifts } = useQuery({
        queryKey: ["colleague-shifts", targetEmployee, shiftStartTime, shiftEndTime],
        queryFn: async () => {
            if (!targetEmployee) return [];
            const todayStr = getDateInTimezone(new Date().toISOString(), businessTimezone);
            const excludeParams = (shiftStartTime && shiftEndTime)
                ? `&exclude_start_time=${encodeURIComponent(shiftStartTime)}&exclude_end_time=${encodeURIComponent(shiftEndTime)}`
                : '';
            const data = await apiGet<any[]>(`/shifts/colleague?employee_id=${targetEmployee}&from=${todayStr}${excludeParams}`);
            return Array.isArray(data) ? data : [];
        },
        enabled: !!targetEmployee && offerType === "swap",
    });

    // Filter out any colleague shifts that have identical start & end time to the user's current shift
    const colleagueShifts = useMemo(() => {
        return (rawColleagueShifts || []).filter((s: any) => {
            if (!s?.start_time) return false;
            if (shiftStartTime && shiftEndTime && s.start_time === shiftStartTime && s.end_time === shiftEndTime) {
                return false;
            }
            return true;
        });
    }, [rawColleagueShifts, shiftStartTime, shiftEndTime]);

    // Reset target selections when switching tabs
    useEffect(() => {
        setTargetEmployee("");
        setTargetShift("");
    }, [offerType]);

    // Reset all state when dialog closes
    useEffect(() => {
        if (!open) {
            setTargetEmployee("");
            setTargetShift("");
            setOfferType("transfer");
            setPoolType("transfer");
        }
    }, [open]);

    const swapMutation = useMutation({
        mutationFn: (data: any) => apiPost("/shifts/swaps", data),
        onSuccess: () => {
            const msg = offerType === "swap" ? "Swap request sent!" :
                offerType === "transfer" ? "Transfer request sent!" :
                    "Shift offered to pool!";
            toast.success(msg);
            queryClient.invalidateQueries({ queryKey: ["my-shifts"] });
            queryClient.invalidateQueries({ queryKey: ["my-swap-requests"] });
            onOpenChange(false);
            setTargetEmployee("");
            setTargetShift("");
        },
        onError: (err: Error) => toast.error(err.message),
    });

    const handleSubmit = () => {
        if (!shiftId) {
            return toast.error("Invalid shift selected");
        }

        if (offerType !== "pool" && !targetEmployee) {
            return toast.error("Please select a colleague");
        }

        if (offerType === "swap" && !targetShift) {
            return toast.error("Please select a shift to swap with");
        }

        if (offerType === "swap") {
            const selectedColleagueShift = (colleagueShifts || []).find((s: any) => s?.shift_id === targetShift);
            if (selectedColleagueShift && shiftStartTime && selectedColleagueShift.start_time) {
                const currentStart = new Date(shiftStartTime).getTime();
                const currentEnd = shiftEndTime ? new Date(shiftEndTime).getTime() : currentStart;
                const targetStart = new Date(selectedColleagueShift.start_time).getTime();
                const targetEnd = selectedColleagueShift.end_time ? new Date(selectedColleagueShift.end_time).getTime() : targetStart;

                if (currentStart === targetStart && currentEnd === targetEnd) {
                    return toast.error("Cannot swap with a shift at the exact same time.");
                }
            }
        }

        swapMutation.mutate({
            shift_id: shiftId,
            target_employee_id: offerType !== "pool" ? targetEmployee : null,
            target_shift_id: offerType === "swap" ? targetShift : null,
            pool_type: offerType === "pool" ? poolType : null,
        });
    };

    if (!shift) return null;

    const formattedDate = shiftStartTime
        ? new Date(shiftStartTime).toLocaleDateString("en-AU", { weekday: "long", month: "short", day: "numeric" })
        : "";
    const formattedStartTime = shiftStartTime ? shiftStartTime.split('T')[1]?.substring(0, 5) : "";
    const formattedEndTime = shiftEndTime ? shiftEndTime.split('T')[1]?.substring(0, 5) : "";
    const currentShiftHours = (shiftStartTime && shiftEndTime)
        ? Math.max(0, (new Date(shiftEndTime).getTime() - new Date(shiftStartTime).getTime()) / (1000 * 60 * 60))
        : 0;

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent variant="sheet" className="sm:max-w-xl">
                {/* Header with clean badge and high contrast */}
                <DialogHeader className={cn(sheetHeaderClass, "px-4 sm:px-6 pt-5 pb-3 border-b border-[hsl(var(--border))]/40")}>
                    <div className="flex items-center gap-3">
                        <div className="p-2.5 rounded-xl bg-[hsl(var(--brand))]/10 text-[hsl(var(--brand))] shrink-0 flex items-center justify-center">
                            <ArrowLeftRight size={20} />
                        </div>
                        <div>
                            <DialogTitle className="text-base sm:text-lg font-bold text-[hsl(var(--foreground))] tracking-tight">
                                Shift Exchange & Transfer
                            </DialogTitle>
                            <DialogDescription className="text-xs text-[hsl(var(--muted-foreground))] mt-0.5 wrap-break-word">
                                Transfer to a colleague, perform a mutual trade, or post to the shift pool.
                            </DialogDescription>
                        </div>
                    </div>
                </DialogHeader>

                <DialogBody className="space-y-4 px-4 sm:px-6 py-4">
                    {/* Current Shift Highlight Card */}
                    <div className="p-3.5 rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--muted))]/30 space-y-2">
                        <div className="flex items-center justify-between">
                            <span className="text-[10px] font-black uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                                Current Shift to Move
                            </span>
                            {shiftType && (
                                <span className="px-2 py-0.5 rounded-md bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))] font-black text-[10px] uppercase">
                                    {shiftType}
                                </span>
                            )}
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                            <div className="flex items-center gap-2 font-bold text-[hsl(var(--foreground))]">
                                <CalendarDays size={15} className="text-[hsl(var(--brand))] shrink-0" />
                                <span>{formattedDate || "Scheduled Shift"}</span>
                            </div>
                            <div className="flex items-center gap-2 font-semibold text-[hsl(var(--foreground))]">
                                <Clock size={15} className="text-[hsl(var(--brand))] shrink-0" />
                                <span>
                                    {formattedStartTime}–{formattedEndTime} {currentShiftHours > 0 ? `(${currentShiftHours % 1 === 0 ? currentShiftHours : currentShiftHours.toFixed(1)}h)` : ""}
                                </span>
                            </div>
                        </div>
                    </div>

                    <Tabs
                        value={offerType}
                        onValueChange={(v) => { setOfferType(v as any); setTargetEmployee(""); setTargetShift(""); }}
                        className="w-full"
                    >
                        {/* High-visibility Action Mode Tabs */}
                        <TabsList className="grid w-full grid-cols-3 h-12 p-1 rounded-2xl bg-[hsl(var(--muted))] border border-[hsl(var(--border))]/50 mb-4 gap-1">
                            <TabsTrigger
                                value="transfer"
                                className="h-10 text-xs sm:text-sm font-bold gap-1.5 rounded-xl data-[state=active]:bg-[hsl(var(--card))] data-[state=active]:text-[hsl(var(--foreground))] data-[state=active]:shadow-xs transition-all"
                            >
                                <ArrowRight size={15} className="shrink-0 text-[hsl(var(--brand))]" />
                                <span>Transfer</span>
                            </TabsTrigger>
                            <TabsTrigger
                                value="swap"
                                className="h-10 text-xs sm:text-sm font-bold gap-1.5 rounded-xl data-[state=active]:bg-[hsl(var(--card))] data-[state=active]:text-[hsl(var(--foreground))] data-[state=active]:shadow-xs transition-all"
                            >
                                <RefreshCw size={15} className="shrink-0 text-[hsl(var(--brand))]" />
                                <span>Swap</span>
                            </TabsTrigger>
                            <TabsTrigger
                                value="pool"
                                className="h-10 text-xs sm:text-sm font-bold gap-1.5 rounded-xl data-[state=active]:bg-[hsl(var(--card))] data-[state=active]:text-[hsl(var(--foreground))] data-[state=active]:shadow-xs transition-all"
                            >
                                <Users size={15} className="shrink-0 text-[hsl(var(--brand))]" />
                                <span>Pool</span>
                            </TabsTrigger>
                        </TabsList>

                        {/* Transfer Tab */}
                        <TabsContent value="transfer" className="space-y-4 mt-0">
                            <div className="space-y-2">
                                <label className="text-xs font-bold uppercase tracking-wider text-[hsl(var(--foreground))] flex items-center gap-1.5">
                                    <UserCheck size={14} className="text-[hsl(var(--brand))]" />
                                    Recipient Colleague
                                </label>
                                <Select value={targetEmployee} onValueChange={setTargetEmployee} disabled={isLoadingColleagues}>
                                    <SelectTrigger className="h-11 rounded-xl text-xs sm:text-sm bg-[hsl(var(--card))] border-[hsl(var(--border))]">
                                        <SelectValue placeholder={isLoadingColleagues ? "Loading available colleagues..." : "Select who will take this shift"} />
                                    </SelectTrigger>
                                    <SelectContent className="w-(--radix-select-trigger-width) max-w-[calc(100vw-2rem)]">
                                        {(colleagues || []).length === 0 && !isLoadingColleagues ? (
                                            <SelectItem value="none" disabled className="whitespace-normal text-xs text-center py-2.5 leading-relaxed">
                                                No available colleagues found.
                                            </SelectItem>
                                        ) : (
                                            (colleagues || []).map((col: any) => (
                                                <SelectItem key={col?.employee_id || Math.random().toString()} value={col?.employee_id || ""}>
                                                    {col?.first_name} {col?.last_name}
                                                </SelectItem>
                                            ))
                                        )}
                                    </SelectContent>
                                </Select>

                                <div className="flex gap-2.5 p-3 rounded-xl bg-[hsl(var(--brand-light))]/25 border border-[hsl(var(--brand))]/20 text-xs text-[hsl(var(--brand-foreground))]">
                                    <Info size={15} className="text-[hsl(var(--brand))] shrink-0 mt-0.5" />
                                    <div className="space-y-1 leading-relaxed">
                                        <p className="text-[11px] leading-relaxed wrap-break-word">
                                            This sends a direct request to your colleague to take over this shift. You will not receive a replacement shift.
                                        </p>
                                        {(colleagues || []).length === 0 && !isLoadingColleagues && (
                                            <p className="text-[11px] text-[hsl(var(--danger))] font-semibold flex items-center gap-1 mt-1 wrap-break-word">
                                                <AlertCircle size={12} className="shrink-0" /> No available colleagues without schedule conflicts found.
                                            </p>
                                        )}
                                    </div>
                                </div>
                            </div>
                        </TabsContent>

                        {/* Swap Tab */}
                        <TabsContent value="swap" className="space-y-4 mt-0">
                            <div className="space-y-3.5">
                                <div className="space-y-1.5">
                                    <label className="text-xs font-bold uppercase tracking-wider text-[hsl(var(--foreground))] flex items-center gap-1.5">
                                        <UserCheck size={14} className="text-[hsl(var(--brand))]" />
                                        Colleague to Trade With
                                    </label>
                                    <Select
                                        value={targetEmployee}
                                        onValueChange={(val) => { setTargetEmployee(val); setTargetShift(""); }}
                                        disabled={isLoadingColleagues}
                                    >
                                        <SelectTrigger className="h-11 rounded-xl text-xs sm:text-sm bg-[hsl(var(--card))] border-[hsl(var(--border))]">
                                            <SelectValue placeholder={isLoadingColleagues ? "Loading colleagues..." : "Choose a colleague"} />
                                        </SelectTrigger>
                                        <SelectContent className="w-(--radix-select-trigger-width) max-w-[calc(100vw-2rem)]">
                                            {(colleagues || []).length === 0 && !isLoadingColleagues ? (
                                                <SelectItem value="none" disabled className="whitespace-normal text-xs text-center py-2.5 leading-relaxed">
                                                    No colleagues with tradeable shifts found.
                                                </SelectItem>
                                            ) : (
                                                (colleagues || []).map((col: any) => (
                                                    <SelectItem key={col?.employee_id || Math.random().toString()} value={col?.employee_id || ""}>
                                                        {col?.first_name} {col?.last_name}
                                                    </SelectItem>
                                                ))
                                            )}
                                        </SelectContent>
                                    </Select>
                                </div>

                                {targetEmployee && (
                                    <div className="space-y-1.5">
                                        <label className="text-xs font-bold uppercase tracking-wider text-[hsl(var(--foreground))] flex items-center gap-1.5">
                                            <CalendarDays size={14} className="text-[hsl(var(--brand))]" />
                                            Colleague Shift to Receive
                                        </label>
                                        <Select value={targetShift} onValueChange={setTargetShift} disabled={isLoadingShifts}>
                                            <SelectTrigger className="h-11 rounded-xl text-xs sm:text-sm bg-[hsl(var(--card))] border-[hsl(var(--border))]">
                                                <SelectValue placeholder={isLoadingShifts ? "Loading colleague shifts..." : "Select which shift to take"} />
                                            </SelectTrigger>
                                            <SelectContent className="w-(--radix-select-trigger-width) max-w-[calc(100vw-2rem)]">
                                                {(colleagueShifts || []).length === 0 && !isLoadingShifts ? (
                                                    <SelectItem value="none" disabled className="whitespace-normal text-xs text-center py-3 leading-relaxed text-[hsl(var(--muted-foreground))]">
                                                        No alternative shifts available to swap.
                                                    </SelectItem>
                                                ) : (
                                                    (colleagueShifts || []).map((s: any) => {
                                                        if (!s?.start_time) return null;
                                                        const d = new Date(s.start_time);
                                                        const dateStr = d.toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" });
                                                        const sTime = s.start_time?.split('T')[1]?.substring(0, 5) || "";
                                                        const eTime = s.end_time?.split('T')[1]?.substring(0, 5) || "";
                                                        const diffHours = (s.start_time && s.end_time)
                                                            ? Math.max(0, (new Date(s.end_time).getTime() - new Date(s.start_time).getTime()) / (1000 * 60 * 60))
                                                            : 0;
                                                        const hoursStr = diffHours > 0 ? `${diffHours % 1 === 0 ? diffHours : diffHours.toFixed(1)}h` : '';
                                                        return (
                                                            <SelectItem key={s.shift_id} value={s.shift_id}>
                                                                <span className="font-medium text-xs truncate">{dateStr} · {sTime}–{eTime} {hoursStr ? `(${hoursStr})` : ''}</span>
                                                            </SelectItem>
                                                        );
                                                    })
                                                )}
                                            </SelectContent>
                                        </Select>

                                        {/* Inline friendly note if colleague has no alternative shifts */}
                                        {!isLoadingShifts && colleagueShifts.length === 0 && (
                                            <div className="flex items-start gap-2 p-2.5 rounded-xl border border-amber-500/40 text-amber-600 dark:text-amber-400 mt-1">
                                                <AlertCircle size={14} className="shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                                                <p className="text-[11px] leading-relaxed wrap-break-word font-medium">
                                                    This colleague has no alternative shifts to trade (shifts scheduled at the exact same time cannot be swapped).
                                                </p>
                                            </div>
                                        )}
                                    </div>
                                )}

                                {/* High-Visibility Proposed 2-Way Exchange Card */}
                                {targetShift && (
                                    <div className="p-3.5 rounded-2xl border border-[hsl(var(--brand))]/30 bg-[hsl(var(--brand-light))]/15 space-y-2.5">
                                        <div className="flex items-center justify-between">
                                            <p className="text-[10px] font-black uppercase tracking-wider text-[hsl(var(--brand))]">
                                                Proposed 2-Way Exchange Summary
                                            </p>
                                            <span className="text-[10px] font-bold text-[hsl(var(--brand))] bg-[hsl(var(--brand-light))] px-2 py-0.5 rounded-md">
                                                Mutual Trade
                                            </span>
                                        </div>
                                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                                            {/* Giving Card */}
                                            <div className="p-3 rounded-xl bg-[hsl(var(--card))] border border-[hsl(var(--border))] space-y-1">
                                                <div className="flex items-center justify-between">
                                                    <span className="text-[10px] font-black text-rose-600 dark:text-rose-400 uppercase tracking-wider">
                                                        You Give
                                                    </span>
                                                    <span className="text-[10px] text-[hsl(var(--muted-foreground))] font-semibold">
                                                        {currentShiftHours > 0 ? `${currentShiftHours % 1 === 0 ? currentShiftHours : currentShiftHours.toFixed(1)}h` : ""}
                                                    </span>
                                                </div>
                                                <p className="font-bold text-xs text-[hsl(var(--foreground))]">
                                                    {shiftStartTime ? new Date(shiftStartTime).toLocaleDateString("en-AU", { weekday: 'short', day: 'numeric', month: 'short' }) : "—"}
                                                </p>
                                                <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                                                    {formattedStartTime}–{formattedEndTime}
                                                </p>
                                            </div>

                                            {/* Receiving Card */}
                                            <div className="p-3 rounded-xl bg-[hsl(var(--card))] border border-[hsl(var(--border))] space-y-1">
                                                <div className="flex items-center justify-between">
                                                    <span className="text-[10px] font-black text-emerald-600 dark:text-emerald-400 uppercase tracking-wider">
                                                        You Receive
                                                    </span>
                                                    {(() => {
                                                        const sel = (colleagueShifts || []).find((s: any) => s?.shift_id === targetShift);
                                                        if (!sel || !sel.start_time || !sel.end_time) return null;
                                                        const hours = Math.max(0, (new Date(sel.end_time).getTime() - new Date(sel.start_time).getTime()) / (1000 * 60 * 60));
                                                        return (
                                                            <span className="text-[10px] text-[hsl(var(--muted-foreground))] font-semibold">
                                                                {hours > 0 ? `${hours % 1 === 0 ? hours : hours.toFixed(1)}h` : ""}
                                                            </span>
                                                        );
                                                    })()}
                                                </div>
                                                {(() => {
                                                    const sel = (colleagueShifts || []).find((s: any) => s?.shift_id === targetShift);
                                                    if (!sel || !sel.start_time) return <p className="text-xs text-muted-foreground">—</p>;
                                                    const selStart = sel.start_time?.split('T')[1]?.substring(0, 5) || "";
                                                    const selEnd = sel.end_time?.split('T')[1]?.substring(0, 5) || "";
                                                    return (
                                                        <>
                                                            <p className="font-bold text-xs text-[hsl(var(--foreground))]">
                                                                {new Date(sel.start_time).toLocaleDateString("en-AU", { weekday: 'short', day: 'numeric', month: 'short' })}
                                                            </p>
                                                            <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                                                                {selStart}–{selEnd}
                                                            </p>
                                                        </>
                                                    );
                                                })()}
                                            </div>
                                        </div>
                                    </div>
                                )}

                                <div className="flex gap-2.5 p-3 rounded-xl bg-[hsl(var(--brand-light))]/25 border border-[hsl(var(--brand))]/20 text-xs text-[hsl(var(--brand-foreground))]">
                                    <Info size={15} className="text-[hsl(var(--brand))] shrink-0 mt-0.5" />
                                    <p className="text-[11px] leading-relaxed wrap-break-word">
                                        You and your colleague will exchange shifts. Once accepted by your colleague and approved by management, the roster will automatically update.
                                    </p>
                                </div>
                            </div>
                        </TabsContent>

                        {/* Pool Tab */}
                        <TabsContent value="pool" className="space-y-4 mt-0">
                            <div className="p-4 rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--muted))]/30 text-center space-y-3">
                                <div className="w-12 h-12 rounded-2xl bg-[hsl(var(--brand))]/10 text-[hsl(var(--brand))] flex items-center justify-center mx-auto">
                                    <Users size={24} />
                                </div>
                                <div>
                                    <p className="text-sm font-bold text-[hsl(var(--foreground))]">Post to Company Shift Pool</p>
                                    <p className="text-xs text-[hsl(var(--muted-foreground))] mt-1 max-w-sm mx-auto leading-relaxed wrap-break-word">
                                        This shift will be broadcast to all qualified colleagues. The first person to claim it takes the shift upon manager review.
                                    </p>
                                </div>

                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-w-sm mx-auto pt-1">
                                    <button
                                        type="button"
                                        className={cn(
                                            "flex items-center gap-2.5 p-3 rounded-xl border text-xs text-left transition-all",
                                            poolType === 'transfer'
                                                ? "border-[hsl(var(--brand))] bg-[hsl(var(--card))] shadow-xs text-[hsl(var(--foreground))] font-bold"
                                                : "border-[hsl(var(--border))] bg-[hsl(var(--card))]/50 text-[hsl(var(--muted-foreground))] hover:border-[hsl(var(--border))]"
                                        )}
                                        onClick={() => setPoolType('transfer')}
                                    >
                                        <div className={cn(
                                            "h-4 w-4 rounded-full border flex items-center justify-center shrink-0",
                                            poolType === 'transfer' ? "border-[hsl(var(--brand))] bg-[hsl(var(--brand))] text-white" : "border-slate-300"
                                        )}>
                                            {poolType === 'transfer' && <CheckCircle2 size={12} className="text-white" />}
                                        </div>
                                        <div>
                                            <p className="font-bold text-xs">One-Way Pool</p>
                                            <p className="text-[10px] text-[hsl(var(--muted-foreground))] font-normal">Give away without return</p>
                                        </div>
                                    </button>

                                    <button
                                        type="button"
                                        className={cn(
                                            "flex items-center gap-2.5 p-3 rounded-xl border text-xs text-left transition-all",
                                            poolType === 'swap'
                                                ? "border-[hsl(var(--brand))] bg-[hsl(var(--card))] shadow-xs text-[hsl(var(--foreground))] font-bold"
                                                : "border-[hsl(var(--border))] bg-[hsl(var(--card))]/50 text-[hsl(var(--muted-foreground))] hover:border-[hsl(var(--border))]"
                                        )}
                                        onClick={() => setPoolType('swap')}
                                    >
                                        <div className={cn(
                                            "h-4 w-4 rounded-full border flex items-center justify-center shrink-0",
                                            poolType === 'swap' ? "border-[hsl(var(--brand))] bg-[hsl(var(--brand))] text-white" : "border-slate-300"
                                        )}>
                                            {poolType === 'swap' && <CheckCircle2 size={12} className="text-white" />}
                                        </div>
                                        <div>
                                            <p className="font-bold text-xs">Exchange Pool</p>
                                            <p className="text-[10px] text-[hsl(var(--muted-foreground))] font-normal">Claimer trades a shift back</p>
                                        </div>
                                    </button>
                                </div>
                            </div>

                            <div className="flex gap-2.5 p-3 rounded-xl bg-[hsl(var(--brand-light))]/25 border border-[hsl(var(--brand))]/20 text-xs text-[hsl(var(--brand-foreground))]">
                                <Info size={15} className="text-[hsl(var(--brand))] shrink-0 mt-0.5" />
                                <p className="text-[11px] leading-relaxed wrap-break-word">
                                    {poolType === 'swap'
                                        ? "Colleagues will be required to offer one of their upcoming shifts in exchange when claiming this shift."
                                        : "You are releasing this shift to any available colleague. You will not receive a shift in return."}
                                </p>
                            </div>
                        </TabsContent>
                    </Tabs>
                </DialogBody>

                <DialogFooter className="px-4 sm:px-6 py-3.5 sm:py-4 border-t border-[hsl(var(--border))]/40 flex flex-col-reverse sm:flex-row sm:justify-end gap-2.5">
                    <Button
                        variant="outline"
                        onClick={() => onOpenChange(false)}
                        className="h-11 sm:h-10 w-full sm:w-auto text-xs sm:text-sm font-semibold rounded-xl px-5"
                    >
                        Cancel
                    </Button>
                    <Button
                        onClick={handleSubmit}
                        loading={swapMutation.isPending}
                        disabled={(offerType !== "pool" && !targetEmployee) || (offerType === "swap" && !targetShift)}
                        className="h-11 sm:h-10 w-full sm:w-auto text-xs sm:text-sm font-bold rounded-xl px-6 shadow-xs"
                    >
                        {offerType === "swap" ? "Request Swap" :
                            offerType === "transfer" ? "Send Transfer" :
                                "Post to Pool"}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
