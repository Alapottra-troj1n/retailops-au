"use client";


//vercel check deployemnt 1
import React, { useState, useMemo, useEffect, useRef } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { DashboardLayout } from "@/components/layout";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/badge";
import {
    Tabs, TabsContent, TabsList, TabsTrigger
} from "@/components/ui/tabs";
import { apiGet, apiPost, apiPut, apiPatch, apiUpload } from "@/lib/api-client";
import { compressImage } from "@/lib/image-compress";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useBusinessTimezone } from "@/lib/timezone-context";
import { createBusinessTimestamp, getDateInTimezone, getTimeInTimezone } from "@/lib/timezone-utils";
import { toast } from "sonner";
import { CalendarDays, Clock, ArrowLeftRight, Check, X, Users, LayoutGrid, List, ChevronLeft, ChevronRight, ClipboardList, Info, CheckCircle2, XCircle, MinusCircle, Lock, Play, Camera, Trash2, Loader2, Image } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useClientNow } from "@/hooks/use-client-now";
import { cn } from "@/lib/utils";
import { isOrderTask, orderLinkForTask } from "@/lib/orders/shift-link";
import { useRealtimeInvalidator } from "@/hooks/use-realtime-invalidator";
import { useIsMobile } from "@/hooks/use-mobile";
import { calculateShiftDuration, formatDurationHours } from "@/lib/shift-utils";

import { ShiftSwapDialog } from "@/components/shifts/swap-dialog";
import { FormRunner } from "@/components/compliance/form-runner";
import {
    Dialog,
    DialogContent,
    DialogBody,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    sheetHeaderClass,
} from "@/components/ui/dialog";

export default function EmployeeShiftsPage() {
    const queryClient = useQueryClient();
    const searchParams = useSearchParams();
    const router = useRouter();
    const isMobile = useIsMobile();
    const [swapDialogOpen, setSwapDialogOpen] = useState(false);
    const [selectedShift, setSelectedShift] = useState<any>(null);
    const [selectedShiftDetails, setSelectedShiftDetails] = useState<any>(null);
    const [viewMode, setViewMode] = useState<"list" | "grid">("list");
    const [rosterPeriod, setRosterPeriod] = useState<"weekly" | "fortnightly" | "monthly">("weekly");
    const [weekOffset, setWeekOffset] = useState(0);
    const [selectedDayIndex, setSelectedDayIndex] = useState(0);
    const [activeTab, setActiveTab] = useState("ongoing");
    const [uploadingItemId, setUploadingItemId] = useState<string | null>(null);
    const [activeImageUrl, setActiveImageUrl] = useState<string | null>(null);
    const [deleteConfirmTask, setDeleteConfirmTask] = useState<{ itemId: string; url: string } | null>(null);

    const [reasonPromptTask, setReasonPromptTask] = useState<any>(null);
    const [reasonText, setReasonText] = useState("");

    const [selectedComplianceTemplateId, setSelectedComplianceTemplateId] = useState<string | null>(null);
    const [selectedChecklistItemId, setSelectedChecklistItemId] = useState<string | null>(null);

    const { data: complianceTemplate, isLoading: isComplianceTemplateLoading, error: complianceTemplateError } = useQuery({
        queryKey: ["compliance-template-details", selectedComplianceTemplateId],
        queryFn: () => selectedComplianceTemplateId ? apiGet<any>(`/compliance-templates/${selectedComplianceTemplateId}`) : Promise.resolve(null),
        enabled: !!selectedComplianceTemplateId,
        retry: false
    });

    /*
     * A failed template load used to be indistinguishable from doing nothing:
     * the dialog is gated on `complianceTemplate`, so a 401 or 404 left the task
     * looking unresponsive — tap "Open Compliance Form", nothing happens, no
     * error anywhere. Say what went wrong and drop the selection, so the button
     * can be tried again rather than staying stuck on a template that will not
     * load.
     */
    useEffect(() => {
        if (!complianceTemplateError) return;
        toast.error((complianceTemplateError as Error)?.message || "This compliance form could not be loaded. Please contact your manager.");
        setSelectedComplianceTemplateId(null);
        setSelectedChecklistItemId(null);
    }, [complianceTemplateError]);


    // Refs for scrolling
    const swapsRef = useRef<HTMLDivElement>(null);
    const poolRef = useRef<HTMLDivElement>(null);
    const { user } = useAuth();
    const { businessTimezone } = useBusinessTimezone();

    // null until the browser is running the page. Everything below that puts
    // "today" into the markup — the week strip, the today highlight, the
    // query dates — derives from this, so the server render and the first
    // client render agree. See hooks/use-client-now.ts.
    const now = useClientNow(10_000);

    const nowLocalStr = useMemo(() => {
        if (!now) return "";
        const iso = now.toISOString();
        const datePart = getDateInTimezone(iso, businessTimezone);
        const timePart = getTimeInTimezone(iso, businessTimezone);
        return `${datePart}T${timePart}:00`;
    }, [now, businessTimezone]);

    // Timezone-safe date component formatter (YYYY-MM-DD)
    const formatToDateString = (date: Date) => {
        const y = date.getFullYear();
        const m = String(date.getMonth() + 1).padStart(2, '0');
        const d = String(date.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    };

    /** Today's key for the strip; null until the browser clock is known. */
    const todayKey = now ? formatToDateString(now) : null;

    // Flexible Roster Range calculation
    const currentRosterDates = useMemo(() => {
        if (!now) return [];
        const d = new Date(now);
        const day = d.getDay();
        const diff = d.getDate() - day + (day === 0 ? -6 : 1); // Monday start
        const monday = new Date(d.setDate(diff));
        monday.setHours(0, 0, 0, 0);

        const days = [];
        let count = 7;
        if (rosterPeriod === "fortnightly") count = 14;
        if (rosterPeriod === "monthly") count = 31; // Simplification for grid size

        // Adjust based on offset
        let startDiff = 0;
        if (rosterPeriod === "weekly") startDiff = weekOffset * 7;
        if (rosterPeriod === "fortnightly") startDiff = weekOffset * 14;
        if (rosterPeriod === "monthly") {
            // For monthly, align to the first of the month for better UX
            const currentMonth = new Date(now);
            currentMonth.setMonth(currentMonth.getMonth() + weekOffset);
            currentMonth.setDate(1);
            currentMonth.setHours(0, 0, 0, 0);

            const daysInMonth = new Date(currentMonth.getFullYear(), currentMonth.getMonth() + 1, 0).getDate();
            for (let i = 0; i < daysInMonth; i++) {
                const next = new Date(currentMonth);
                next.setDate(i + 1);
                days.push(next);
            }
            return days;
        }

        const start = new Date(monday);
        start.setDate(monday.getDate() + startDiff);

        for (let i = 0; i < count; i++) {
            const next = new Date(start);
            next.setDate(start.getDate() + i);
            days.push(next);
        }
        return days;
    }, [now, weekOffset, rosterPeriod]);

    const todayStr = useMemo(() => {
        if (!now) return "";
        return getDateInTimezone(now.toISOString(), businessTimezone);
    }, [now, businessTimezone]);

    const fromDate = useMemo(() => {
        if (currentRosterDates.length === 0) return "";
        return formatToDateString(currentRosterDates[0]);
    }, [currentRosterDates]);

    const toDate = useMemo(() => {
        if (currentRosterDates.length === 0) return "";
        return formatToDateString(currentRosterDates[currentRosterDates.length - 1]);
    }, [currentRosterDates]);

    const { data: ongoingShiftsRaw = [], isFetching: isOngoingFetching } = useQuery({
        queryKey: ["my-shifts", "ongoing", todayStr, nowLocalStr],
        queryFn: () => apiGet<any[]>("/shifts/me", { tab: "ongoing", today: todayStr, nowLocal: nowLocalStr }),
        refetchInterval: 60_000,
        staleTime: 0,
        enabled: now !== null,
    });

    const [upcomingLimit, setUpcomingLimit] = useState(10);
    const { data: upcomingShiftsData, isFetching: isFetchingUpcoming } = useQuery({
        queryKey: ["my-shifts", "upcoming", todayStr, upcomingLimit, nowLocalStr],
        queryFn: () => apiGet<{ shifts: any[]; hasMore: boolean }>("/shifts/me", {
            tab: "upcoming",
            today: todayStr,
            limit: upcomingLimit,
            offset: 0,
            nowLocal: nowLocalStr
        }),
        enabled: now !== null,
    });
    const upcomingShiftsRaw = upcomingShiftsData?.shifts || [];
    const upcomingHasMore = upcomingShiftsData?.hasMore || false;

    const [historyLimit, setHistoryLimit] = useState(10);
    const { data: historyShiftsData, isFetching: isFetchingHistory } = useQuery({
        queryKey: ["my-shifts", "history", todayStr, historyLimit, nowLocalStr],
        queryFn: () => apiGet<{ shifts: any[]; hasMore: boolean }>("/shifts/me", {
            tab: "history",
            today: todayStr,
            limit: historyLimit,
            offset: 0,
            nowLocal: nowLocalStr
        }),
        enabled: now !== null,
    });
    const historyShiftsRaw = historyShiftsData?.shifts || [];
    const historyHasMore = historyShiftsData?.hasMore || false;

    const { data: gridShifts = [], isLoading: isGridLoading } = useQuery({
        queryKey: ["my-shifts", "grid", fromDate, toDate],
        queryFn: () => apiGet<any[]>("/shifts/me", { from: fromDate, to: toDate }),
        enabled: viewMode === "grid" && !!fromDate && !!toDate,
    });

    const shifts = useMemo(() => {
        if (viewMode === "grid") {
            return gridShifts;
        }
        const allShifts = [...ongoingShiftsRaw, ...upcomingShiftsRaw, ...historyShiftsRaw];
        const unique = new Map();
        for (const s of allShifts) {
            if (s && s.shift_id) {
                unique.set(s.shift_id, s);
            }
        }
        return Array.from(unique.values());
    }, [viewMode, gridShifts, ongoingShiftsRaw, upcomingShiftsRaw, historyShiftsRaw]);

    const isLoading = viewMode === "grid" ? isGridLoading : false;

    // Whether the checklist is unlocked hangs on this one answer, and the
    // clock-in that changes it happens on the kiosk, not on this phone. With
    // the app-wide 2-minute cache and focus refetches off, a phone that had
    // "not clocked in" cached kept showing the padlock until a hard refresh.
    // So this query is never served stale: it refetches on mount, on focus
    // (coming back from the lock screen), every 30s, and whenever a shift's
    // checklist is opened (below).
    const { data: attendanceData } = useQuery({
        queryKey: ["my-attendance"],
        queryFn: () => apiGet<any>("/attendance/me"),
        staleTime: 0,
        refetchOnMount: "always",
        refetchOnWindowFocus: true,
        refetchInterval: 30_000,
    });

    const isClockedIn = ["CLOCK_IN", "BREAK_START", "BREAK_END"].includes(attendanceData?.current_status);

    // Opening a shift's checklist is the moment the lock is read, so re-ask
    // whether they are clocked in right then rather than trusting whatever
    // was last fetched.
    const openShiftId: string | undefined = selectedShiftDetails?.shift_id;
    useEffect(() => {
        if (!openShiftId) return;
        queryClient.invalidateQueries({ queryKey: ["my-attendance"] });
    }, [openShiftId, queryClient]);



    // Memoized configs for real-time invalidator
    const realtimeConfigs = useMemo(() => [
        { table: 'Shift', queryKeys: [['my-shifts']] },
        { table: 'Roster', queryKeys: [['my-shifts']] },
        { table: 'ShiftSwapRequest', queryKeys: [['my-shifts'], ['my-swap-requests']] },
        { table: 'AttendanceLog', queryKeys: [['my-attendance'], ['my-shifts']] },
        { table: 'ShiftChecklistItem', queryKeys: [['my-shifts'], ['shift-checklist']] }
    ], []);

    // Real-time invalidation
    useRealtimeInvalidator(realtimeConfigs);

    const shiftIdParam = searchParams.get("shiftId") || searchParams.get("shift_id");

    const { data: deepLinkedShiftData } = useQuery({
        queryKey: ["my-shifts", "detail", shiftIdParam],
        queryFn: () => apiGet<any[]>("/shifts/me", { shiftId: shiftIdParam }),
        enabled: !!shiftIdParam,
    });

    // Handle deep linking from notifications
    useEffect(() => {
        const tab = searchParams.get("tab");
        if (tab === "swaps" && swapsRef.current) {
            swapsRef.current.scrollIntoView({ behavior: 'smooth' });
        } else if (tab === "pool" && poolRef.current) {
            poolRef.current.scrollIntoView({ behavior: 'smooth' });
        } else if (tab && (tab === "ongoing" || tab === "upcoming" || tab === "history")) {
            setActiveTab(tab);
        }

        if (shiftIdParam) {
            const found = shifts.find((s: any) => String(s.shift_id) === String(shiftIdParam));
            if (found) {
                setSelectedShiftDetails(found);
            } else if (deepLinkedShiftData && deepLinkedShiftData.length > 0) {
                setSelectedShiftDetails(deepLinkedShiftData[0]);
            }
        }
    }, [searchParams, shifts, shiftIdParam, deepLinkedShiftData]);

    // Detect default roster period based on data
    useEffect(() => {
        if (shifts.length > 0) {
            // Find a shift with a roster attached
            const shiftWithRoster = shifts.find(s => s.Roster);
            if (shiftWithRoster?.Roster) {
                const start = new Date(shiftWithRoster.Roster.start_date);
                const end = new Date(shiftWithRoster.Roster.end_date);
                const diffDays = Math.ceil((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24)) + 1;

                if (diffDays > 20) setRosterPeriod("monthly");
                else if (diffDays > 10) setRosterPeriod("fortnightly");
                else setRosterPeriod("weekly");
            }
        }
    }, [shifts]);

    const { data: swapRequests = [] } = useQuery({
        queryKey: ["my-swap-requests"],
        queryFn: () => apiGet<any[]>("/shifts/swaps"),
    });

    const respondSwapMutation = useMutation({
        mutationFn: ({ id, action }: { id: string; action: "accept" | "decline" | "cancel" }) =>
            apiPut(`/shifts/swaps/${id}`, { action }),
        onSuccess: (data: any, variables: any) => {
            if (variables.action === 'cancel') {
                toast.success("Request cancelled successfully.");
            } else if (variables.action === 'accept') {
                toast.success("Request accepted! Awaiting manager approval.");
            } else {
                toast.success("Request declined.");
            }
            queryClient.invalidateQueries({ queryKey: ["my-swap-requests"] });
            queryClient.invalidateQueries({ queryKey: ["my-shifts"] });
        },
        onError: (err: Error) => toast.error(err.message),
    });

    const claimShiftMutation = useMutation({
        mutationFn: (id: string) => apiPut(`/shifts/swaps/${id}`, { action: "accept" }),
        onSuccess: () => {
            toast.success("Shift claimed successfully! Awaiting manager approval.");
            queryClient.invalidateQueries({ queryKey: ["my-swap-requests"] });
            queryClient.invalidateQueries({ queryKey: ["my-shifts"] });
        },
        onError: (err: Error) => toast.error(err.message),
    });

    // Parse a shift's naive datetime string (stored as business-local time, no timezone suffix)
    // into a proper UTC Date using the business timezone. Without this, the browser interprets
    // e.g. "17:30" as 17:30 in the USER's local timezone (Bangladesh UTC+6 = 11:30 UTC) instead
    // of the BUSINESS timezone (Australia/Sydney UTC+10 = 07:30 UTC), breaking the comparison.
    const parseShiftTime = useMemo(() => {
        return (isoStr: string): Date => {
            if (!isoStr) return new Date(0);
            // If already has timezone offset (Z or +/-), parse directly — no re-interpretation needed.
            if (isoStr.endsWith('Z') || /[+-]\d{2}:\d{2}$/.test(isoStr)) {
                return new Date(isoStr);
            }
            // Naive string: extract date (YYYY-MM-DD) and time (HH:mm) then re-interpret
            // the time as business-local and convert to UTC.
            const [datePart, timePart] = isoStr.split('T');
            const hhmm = (timePart || '00:00').substring(0, 5);
            const utcIso = createBusinessTimestamp(datePart, hhmm, businessTimezone);
            return new Date(utcIso);
        };
    }, [businessTimezone]);

    // Re-evaluate now every time shifts data, timezone, or local time ticker changes
    // so a shift is immediately moved between "upcoming", "ongoing", and "past" sections.
    const { ongoing, upcoming, past } = useMemo(() => {
        // No clock yet (server render / first client render): nothing can be
        // sorted, and the queries that fill `shifts` have not run either.
        if (!now) return { ongoing: [] as any[], upcoming: [] as any[], past: [] as any[] };

        const ongoing = shifts.filter((s: any) => {
            const start = parseShiftTime(s.start_time);
            const end = parseShiftTime(s.end_time);
            return start <= now && end >= now;
        });

        const upcoming = shifts
            .filter((s: any) => parseShiftTime(s.start_time) > now)
            .sort((a: any, b: any) => parseShiftTime(a.start_time).getTime() - parseShiftTime(b.start_time).getTime());

        const past = shifts
            .filter((s: any) => parseShiftTime(s.end_time) < now)
            .sort((a: any, b: any) => parseShiftTime(b.end_time).getTime() - parseShiftTime(a.end_time).getTime());

        return { ongoing, upcoming, past };
    }, [shifts, parseShiftTime, now]);

    const pendingIncomingSwaps = swapRequests.filter((sr: any) =>
        sr.target_employee_id === user?.employee_id && sr.status === 'pending_acceptance'
    );

    const openPoolShifts = swapRequests.filter((sr: any) =>
        !sr.target_employee_id && sr.status === 'pending_acceptance' && sr.requester_id !== user?.employee_id
    );

    // Fetch checklist for the current/most relevant shift
    // If clocked in, the active shift might be in the past if they worked past their scheduled end time!
    const activeShift = useMemo(() => {
        if (ongoing.length > 0) return ongoing[0];
        if (isClockedIn && past.length > 0) {
            const lastShift = past[0];
            const end = parseShiftTime(lastShift.end_time);
            // If the shift ended less than 16 hours ago and they are still clocked in,
            // assume this is the shift they are trying to check out of.
            if (new Date().getTime() - end.getTime() < 16 * 60 * 60 * 1000) {
                return lastShift;
            }
        }
        return upcoming[0];
    }, [ongoing, upcoming, past, isClockedIn, parseShiftTime]);
    const { data: detailsChecklist = [], isLoading: isLoadingDetailsChecklist } = useQuery({
        queryKey: ["shift-checklist", selectedShiftDetails?.shift_id],
        queryFn: () => apiGet<any[]>(`/shift/${selectedShiftDetails.shift_id}/checklist`),
        enabled: !!selectedShiftDetails,
        staleTime: 0,
    });

    const shiftDateCleanForDailyOrders = selectedShiftDetails?.shift_date?.includes('T')
        ? selectedShiftDetails.shift_date.split('T')[0]
        : selectedShiftDetails?.shift_date;

    const { data: dailyOrdersData } = useQuery({
        queryKey: ["daily-orders-shift-date", shiftDateCleanForDailyOrders, selectedShiftDetails?.shift_id],
        queryFn: () => apiGet<any>(`/daily-orders?date=${shiftDateCleanForDailyOrders}&shift_id=${selectedShiftDetails?.shift_id}`),
        enabled: !!shiftDateCleanForDailyOrders && !!selectedShiftDetails?.shift_id,
    });

    const toggleTaskMutation = useMutation({
        mutationFn: ({ shiftId, id, status, reason, proof_image_url }: { shiftId: string, id: string, status: string, reason?: string | null, proof_image_url?: string | null }) =>
            apiPatch(`/shift/${shiftId}/checklist/${id}`, { status, reason, proof_image_url }),
        onSuccess: (data: any, variables: any) => {
            queryClient.invalidateQueries({ queryKey: ["shift-checklist", variables.shiftId] });
            queryClient.invalidateQueries({ queryKey: ["my-shifts"] });
            if (variables.proof_image_url === undefined) {
                toast.success("Task updated");
            }
        },
        onError: (err: any) => toast.error(err.message),
    });

    const handleUploadProof = async (itemId: string, file: File) => {
        if (!itemId || !selectedShiftDetails?.shift_id) return;
        const task = (detailsChecklist || []).find((t: any) => t?.checklist_item_id === itemId);
        const currentUrls = task?.proof_image_url ? task.proof_image_url.split(',') : [];

        setUploadingItemId(itemId);
        try {
            const compressed = await compressImage(file);
            const formData = new FormData();
            formData.append("file", compressed);

            const res = await apiUpload<any>("/upload/checklist-proof", formData);
            if (!res.url) {
                throw new Error("Failed to get public URL");
            }

            const nextUrls = [...currentUrls, res.url].join(',');

            await toggleTaskMutation.mutateAsync({
                shiftId: selectedShiftDetails.shift_id,
                id: itemId,
                status: 'done',
                proof_image_url: nextUrls
            });

            toast.success("Proof image uploaded successfully!");
        } catch (err: any) {
            console.error(err);
            toast.error(err.message || "Failed to upload image");
        } finally {
            setUploadingItemId(null);
        }
    };

    const handleDeleteProof = async (itemId: string, targetUrl: string) => {
        if (!itemId || !selectedShiftDetails?.shift_id) return;
        const task = (detailsChecklist || []).find((t: any) => t?.checklist_item_id === itemId);
        const currentUrls = task?.proof_image_url ? task.proof_image_url.split(',') : [];
        const nextUrls = currentUrls.filter((u: string) => u !== targetUrl).join(',');

        try {
            await toggleTaskMutation.mutateAsync({
                shiftId: selectedShiftDetails.shift_id,
                id: itemId,
                status: nextUrls ? (task?.status || 'done') : 'pending',
                proof_image_url: nextUrls || null
            });
            toast.success("Proof image removed");
        } catch (err: any) {
            console.error(err);
            toast.error("Failed to remove proof image");
        }
    };



    const getShiftStatus = (shift: any) => {
        const now = new Date();
        const start = parseShiftTime(shift.start_time);
        const end = parseShiftTime(shift.end_time);

        // Check for active swap/transfer requests for THIS shift
        const activeRequest = (swapRequests || []).find((sr: any) =>
            String(sr.shift_id) === String(shift.shift_id) &&
            ['pending_acceptance', 'pending_approval'].includes(sr.status)
        );

        if (activeRequest) {
            if (!activeRequest.target_employee_id) {
                return activeRequest.manager_note === 'swap' ? "pooled_swap" : "pooled_transfer";
            }
            return activeRequest.target_shift_id ? "swap_pending" : "transfer_pending";
        }

        if (end < now) return "completed";
        if (start <= now && end >= now) return "ongoing";
        return "upcoming";
    };

    return (
        <DashboardLayout
            role="employee"
            pageTitle={isMobile ? "" : "My Shifts"}
            actions={isMobile ? null : (
                <div className="flex items-center gap-4 bg-transparent">
                    <Button
                        variant="ghost"
                        size="sm"
                        className={cn(
                            "h-8 px-0 rounded-none transition-all text-sm bg-transparent hover:bg-transparent shadow-none",
                            viewMode === "list" ? "text-[hsl(var(--brand))] font-bold" : "text-[hsl(var(--muted-foreground))]"
                        )}
                        onClick={() => setViewMode("list")}
                    >
                        <List size={16} className="mr-1.5" /> List
                    </Button>
                    <Button
                        variant="ghost"
                        size="sm"
                        className={cn(
                            "h-8 px-0 rounded-none transition-all text-sm bg-transparent hover:bg-transparent shadow-none",
                            viewMode === "grid" ? "text-[hsl(var(--brand))] font-bold" : "text-[hsl(var(--muted-foreground))]"
                        )}
                        onClick={() => setViewMode("grid")}
                    >
                        <LayoutGrid size={16} className="mr-1.5" /> Roster
                    </Button>
                </div>
            )}
        >
            <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
                {/* Sticky Page Header */}                {isMobile && (
                    <div className="sticky -mt-3 lg:-mt-6 top-0 pt-0 lg:pt-6 z-40 bg-[hsl(var(--background))]/95 backdrop-blur-md pb-4 -mx-6 px-6 border-b border-[hsl(var(--border))]/20 mb-6 flex flex-col gap-0 transition-all duration-300 ease-in-out">
                        {/* Row 1: Roster Date Selector (Top) */}
                        <div className={cn(
                            "flex items-center gap-2 w-full transition-all duration-300 ease-in-out overflow-hidden",
                            viewMode === "grid" ? "max-h-12 opacity-100 mb-3" : "max-h-0 opacity-0 pointer-events-none mb-0"
                        )}>
                            <Button variant="ghost" size="icon" className="h-9 w-9 bg-transparent hover:bg-transparent text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--brand))] shrink-0" onClick={() => setWeekOffset(prev => prev - 1)}>
                                <Play className="fill-current rotate-180" size={12} />
                            </Button>
                            <Button
                                variant="outline"
                                className={cn(
                                    "flex-1 flex items-center justify-center gap-2 px-3 py-2 h-9 rounded-lg text-sm font-semibold transition-all border",
                                    weekOffset === 0
                                        ? "bg-[hsl(var(--brand))]/10 text-[hsl(var(--brand))] border-[hsl(var(--brand))]/20 hover:bg-[hsl(var(--brand))]/15"
                                        : "bg-white text-[hsl(var(--foreground))] border-[hsl(var(--border))] hover:bg-[hsl(var(--brand))]/5"
                                )}
                                onClick={() => {
                                    setWeekOffset(0);
                                    const todayStr = formatToDateString(new Date());
                                    const todayIdx = currentRosterDates.findIndex(day => formatToDateString(day) === todayStr);
                                    if (todayIdx !== -1) {
                                        setSelectedDayIndex(todayIdx);
                                    }
                                }}
                            >
                                <CalendarDays size={14} className="shrink-0" />
                                <span>
                                    {currentRosterDates[0]?.toLocaleDateString("en-AU", { day: 'numeric', month: 'short' })}
                                    {" – "}
                                    {currentRosterDates[currentRosterDates.length - 1]?.toLocaleDateString("en-AU", { day: 'numeric', month: 'short' })}
                                </span>
                            </Button>
                            <Button variant="ghost" size="icon" className="h-9 w-9 bg-transparent hover:bg-transparent text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--brand))] shrink-0" onClick={() => setWeekOffset(prev => prev + 1)}>
                                <Play className="fill-current" size={12} />
                            </Button>
                        </div>

                        {/* Row 2: View Switcher (Left) and Tabs (Right) */}
                        <div className="flex items-center justify-between w-full mt-0.5">
                            {/* Left: View selector icons only */}
                            <div className="flex items-center gap-2 bg-transparent">
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    className={cn(
                                        "h-8 w-8 bg-transparent hover:bg-transparent shadow-none shrink-0",
                                        viewMode === "list" ? "text-[hsl(var(--brand))]" : "text-[hsl(var(--muted-foreground))]"
                                    )}
                                    onClick={() => setViewMode("list")}
                                >
                                    <List size={18} />
                                </Button>
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    className={cn(
                                        "h-8 w-8 bg-transparent hover:bg-transparent shadow-none shrink-0",
                                        viewMode === "grid" ? "text-[hsl(var(--brand))]" : "text-[hsl(var(--muted-foreground))]"
                                    )}
                                    onClick={() => setViewMode("grid")}
                                >
                                    <LayoutGrid size={18} />
                                </Button>
                            </div>

                            {/* Right: Roster period tabs OR List view switcher tabs */}
                            {viewMode === "grid" ? (
                                <div className="flex items-center gap-1.5 bg-transparent">
                                    {(["weekly", "fortnightly", "monthly"] as const).map((p) => {
                                        const mobileLabelMap: Record<string, string> = {
                                            weekly: "Week",
                                            fortnightly: "Fortnight",
                                            monthly: "Month"
                                        };
                                        return (
                                            <Button
                                                key={p}
                                                variant="ghost"
                                                size="sm"
                                                className={cn(
                                                    "h-8 px-2 rounded-lg text-[10px] font-bold uppercase tracking-wider transition-all",
                                                    rosterPeriod === p
                                                        ? "text-[hsl(var(--brand))] bg-[hsl(var(--brand-light))]/30"
                                                        : "text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--brand-light))]/10"
                                                )}
                                                onClick={() => { setRosterPeriod(p); setWeekOffset(0); }}
                                            >
                                                {mobileLabelMap[p]}
                                            </Button>
                                        );
                                    })}
                                </div>
                            ) : (
                                <TabsList className="bg-transparent p-0 rounded-none flex items-center gap-1 h-auto">
                                    <TabsTrigger
                                        value="ongoing"
                                        className="text-[10px] font-bold uppercase tracking-wider bg-transparent data-[state=active]:bg-[hsl(var(--brand-light))]/30 data-[state=active]:text-[hsl(var(--brand))] data-[state=active]:font-bold data-[state=active]:shadow-none rounded-lg px-2 py-1.5 h-8 text-[hsl(var(--muted-foreground))]"
                                    >
                                        Ongoing
                                    </TabsTrigger>
                                    <TabsTrigger
                                        value="upcoming"
                                        className="text-[10px] font-bold uppercase tracking-wider bg-transparent data-[state=active]:bg-[hsl(var(--brand-light))]/30 data-[state=active]:text-[hsl(var(--brand))] data-[state=active]:font-bold data-[state=active]:shadow-none rounded-lg px-2 py-1.5 h-8 text-[hsl(var(--muted-foreground))]"
                                    >
                                        Upcoming
                                    </TabsTrigger>
                                    <TabsTrigger
                                        value="history"
                                        className="text-[10px] font-bold uppercase tracking-wider bg-transparent data-[state=active]:bg-[hsl(var(--brand-light))]/30 data-[state=active]:text-[hsl(var(--brand))] data-[state=active]:font-bold data-[state=active]:shadow-none rounded-lg px-2 py-1.5 h-8 text-[hsl(var(--muted-foreground))]"
                                    >
                                        History
                                    </TabsTrigger>
                                </TabsList>
                            )}
                        </div>
                    </div>
                )}

                {/* Incoming Swap Requests */}
                {pendingIncomingSwaps.length > 0 && (
                    <div ref={swapsRef} className="mb-8 p-4 bg-[hsl(var(--warning-light))] border border-[hsl(var(--warning))] rounded-xl scroll-mt-20">
                        <h2 className="text-lg font-semibold text-[hsl(var(--warning-foreground))] mb-3 flex items-center gap-2">
                            <ArrowLeftRight size={18} /> Shift Requests
                        </h2>
                        <div className="space-y-3">
                            {pendingIncomingSwaps.map((sr: any) => (
                                <div key={sr.request_id} className="bg-white rounded-lg p-3 flex flex-wrap gap-4 items-center justify-between shadow-sm">
                                    <div>
                                        <p className="font-medium text-sm">
                                            <span className="font-bold">{sr.Requester?.first_name} {sr.Requester?.last_name}</span> wants to {sr.target_shift_id ? "swap" : "transfer"} their shift:
                                        </p>
                                        <p className="text-sm text-[hsl(var(--muted-foreground))]">
                                            {new Date(sr.Shift?.start_time).toLocaleDateString("en-AU", { weekday: "short", month: "short", day: "numeric" })}
                                            {" · "}
                                            {sr.Shift?.start_time?.split('T')[1]?.substring(0, 5)}
                                            {" – "}
                                            {sr.Shift?.end_time?.split('T')[1]?.substring(0, 5)}
                                        </p>
                                    </div>
                                    <div className="flex items-center gap-2">
                                        <Button size="sm" variant="outline" className="text-[hsl(var(--danger))]" onClick={() => respondSwapMutation.mutate({ id: sr.request_id, action: "decline" })}>
                                            <X size={14} className="mr-1" /> Decline
                                        </Button>
                                        <Button size="sm" variant="success" onClick={() => respondSwapMutation.mutate({ id: sr.request_id, action: "accept" })}>
                                            <Check size={14} className="mr-1" /> Accept
                                        </Button>
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>
                )}

                {/* Shift Pool */}
                {openPoolShifts.length > 0 && (
                    <div ref={poolRef} className="mb-8 scroll-mt-20">
                        <h2 className="text-lg font-semibold mb-3 flex items-center gap-2">
                            <Users size={18} className="text-[hsl(var(--brand))]" /> Available to Claim
                        </h2>
                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                            {openPoolShifts.map((pool: any) => (
                                <Card key={pool.request_id} className="border-[hsl(var(--brand))]/20 bg-[hsl(var(--brand-light))]/10">
                                    <CardContent className="p-4">
                                        <div className="flex items-start justify-between mb-3">
                                            <div>
                                                <p className="text-[10px] font-bold text-[hsl(var(--brand))] uppercase tracking-wider mb-1">
                                                    {pool.manager_note === 'swap' ? 'Swap Requested' : 'Open Transfer'}
                                                </p>
                                                <p className="font-semibold text-sm">{pool.Requester?.first_name} {pool.Requester?.last_name}</p>
                                            </div>
                                            <div className="h-8 w-8 rounded-full bg-[hsl(var(--brand-light))] flex items-center justify-center">
                                                <Users size={14} className="text-[hsl(var(--brand))]" />
                                            </div>
                                        </div>
                                        <div className="space-y-2 mb-4">
                                            <div className="flex items-center gap-2 text-xs text-[hsl(var(--muted-foreground))]">
                                                <CalendarDays size={14} />
                                                {new Date(pool.Shift?.start_time).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" })}
                                            </div>
                                            <div className="flex items-center gap-2 text-xs text-[hsl(var(--muted-foreground))]">
                                                <Clock size={14} />
                                                {pool.Shift?.start_time?.split('T')[1]?.substring(0, 5)} - {pool.Shift?.end_time?.split('T')[1]?.substring(0, 5)}
                                            </div>
                                        </div>
                                        <Button
                                            className="w-full h-8 text-xs bg-[hsl(var(--brand))]"
                                            onClick={() => claimShiftMutation.mutate(pool.request_id)}
                                            loading={claimShiftMutation.isPending}
                                        >
                                            Claim Shift
                                        </Button>
                                    </CardContent>
                                </Card>
                            ))}
                        </div>
                    </div>
                )}

                {/* Main Roster/List Content */}
                <div className="mb-8">
                    {!isMobile && (
                        <div className={cn(
                            "flex items-center justify-between border-b border-[hsl(var(--border))]/20 transition-all duration-300 ease-in-out overflow-hidden",
                            viewMode === "grid" ? "mb-4 pb-3 max-h-16 opacity-100" : "max-h-0 opacity-0 pb-0 mb-0 border-none pointer-events-none"
                        )}>
                            {/* Left Side: Roster Period Selector Tabs */}
                            <div className="flex items-center gap-5 bg-transparent">
                                {(["weekly", "fortnightly", "monthly"] as const).map((p) => (
                                    <Button
                                        key={p}
                                        variant="ghost"
                                        size="sm"
                                        className={cn(
                                            "h-8 px-2 rounded-lg text-sm font-bold uppercase tracking-wider transition-all",
                                            rosterPeriod === p
                                                ? "text-[hsl(var(--brand))] bg-[hsl(var(--brand-light))]/30"
                                                : "text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--brand-light))]/10"
                                        )}
                                        onClick={() => { setRosterPeriod(p); setWeekOffset(0); }}
                                    >
                                        {p}
                                    </Button>
                                ))}
                            </div>

                            {/* Right Side: Roster Date Selector (Prev, range, Next) */}
                            <div className="flex items-center gap-2 bg-transparent">
                                <Button variant="ghost" size="icon" className="h-9 w-9 bg-transparent hover:bg-transparent text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--brand))]" onClick={() => setWeekOffset(prev => prev - 1)}>
                                    <Play className="fill-current rotate-180" size={12} />
                                </Button>
                                <Button
                                    variant="outline"
                                    className={cn(
                                        "flex items-center gap-2 px-4 py-2 h-9 rounded-lg text-sm font-semibold transition-all border",
                                        weekOffset === 0
                                            ? "bg-[hsl(var(--brand))]/10 text-[hsl(var(--brand))] border-[hsl(var(--brand))]/20 hover:bg-[hsl(var(--brand))]/15"
                                            : "bg-white text-[hsl(var(--foreground))] border-[hsl(var(--border))] hover:bg-[hsl(var(--brand))]/5"
                                    )}
                                    onClick={() => {
                                        setWeekOffset(0);
                                        const todayStr = formatToDateString(new Date());
                                        const todayIdx = currentRosterDates.findIndex(day => formatToDateString(day) === todayStr);
                                        if (todayIdx !== -1) {
                                            setSelectedDayIndex(todayIdx);
                                        }
                                    }}
                                >
                                    <CalendarDays size={14} className="shrink-0" />
                                    <span>
                                        {currentRosterDates[0]?.toLocaleDateString("en-AU", { day: 'numeric', month: 'short' })}
                                        {" – "}
                                        {currentRosterDates[currentRosterDates.length - 1]?.toLocaleDateString("en-AU", { day: 'numeric', month: 'short' })}
                                    </span>
                                </Button>
                                <Button variant="ghost" size="icon" className="h-9 w-9 bg-transparent hover:bg-transparent text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--brand))]" onClick={() => setWeekOffset(prev => prev + 1)}>
                                    <Play className="fill-current" size={12} />
                                </Button>
                            </div>
                        </div>
                    )}


                    {viewMode === "grid" ? (
                        <div className="w-full pb-4">
                            <div className={cn(
                                "flex flex-col gap-2 w-full",
                                !isMobile && "overflow-y-auto max-h-[calc(100vh-280px)] pr-1.5 scrollbar-thin"
                            )}>
                                {currentRosterDates.map((day: Date) => {
                                    const dateStr = formatToDateString(day);
                                    const dayShifts = shifts.filter((s: any) => (s.shift_date?.split('T')[0] || s.shift_date) === dateStr);
                                    const isToday = todayKey === dateStr;

                                    return (
                                        <div
                                            key={dateStr}
                                            className={cn(
                                                "flex flex-col md:flex-row gap-3 p-2.5 rounded-xl border bg-white/50 backdrop-blur-sm transition-all duration-200",
                                                isToday ? "border-[hsl(var(--brand))]/35 bg-[hsl(var(--brand-light))]/5 shadow-sm" : "border-[hsl(var(--border))]/40"
                                            )}
                                        >
                                            {/* Date Badge */}
                                            <div className="flex md:flex-col items-start md:items-center justify-between md:justify-center w-full md:w-24 shrink-0 pb-2 md:pb-0 md:border-r border-[hsl(var(--border))]/30">
                                                <div className="flex flex-row md:flex-col items-baseline md:items-center gap-1.5 md:gap-0">
                                                    <span className={cn(
                                                        "text-[10px] font-black uppercase tracking-wider",
                                                        isToday ? "text-[hsl(var(--brand))]" : "text-[hsl(var(--muted-foreground))]/70"
                                                    )}>
                                                        {day.toLocaleDateString("en-AU", { weekday: 'short' })}
                                                    </span>
                                                    <span className={cn(
                                                        "text-sm font-black leading-none md:mt-0.5",
                                                        isToday ? "text-[hsl(var(--brand))]" : "text-[hsl(var(--foreground))]/80"
                                                    )}>
                                                        {day.toLocaleDateString("en-AU", { day: 'numeric', month: 'short' })}
                                                    </span>
                                                </div>
                                                {isToday && (
                                                    <span className="md:mt-1 text-[10px] uppercase font-black tracking-widest text-white bg-[hsl(var(--brand))] px-1 py-0.5 rounded shadow-sm">
                                                        Today
                                                    </span>
                                                )}
                                            </div>

                                            {/* Shifts content */}
                                            <div className="flex-1 flex flex-col justify-center">
                                                {dayShifts.length === 0 ? (
                                                    <div className="flex items-center text-[hsl(var(--muted-foreground))]/60 italic py-2 text-xs">
                                                        No shifts rostered
                                                    </div>
                                                ) : (
                                                    <div className="flex flex-wrap gap-2 w-full">
                                                        {dayShifts.map((s: any) => {
                                                            const status = getShiftStatus(s);
                                                            const isOngoing = status === "ongoing";
                                                            const isUpcoming = status === "upcoming";
                                                            const isCompleted = status === "completed";
                                                            const hasTasks = s.ShiftChecklistItem && s.ShiftChecklistItem.length > 0;

                                                            // Left accent border color
                                                            // Status tints the card's hairline border and wash; the
                                                            // StatusBadge below names it. (This was a 4px coloured
                                                            // side tab — the Flat-By-Default rule in DESIGN.md.)
                                                            let accentColor = "border border-[hsl(var(--border))]";
                                                            if (status === "ongoing") accentColor = "border border-[hsl(var(--brand))]/40 bg-[hsl(var(--brand-light))]/40";
                                                            else if (status === "upcoming") accentColor = "border border-[hsl(var(--success))]/35";
                                                            else if (status === "completed") accentColor = "border border-[hsl(var(--border))] opacity-80";

                                                            return (
                                                                <div
                                                                    key={s.shift_id}
                                                                    onClick={() => setSelectedShiftDetails(s)}
                                                                    className={cn(
                                                                        "w-full sm:w-50 shrink-0 p-2 rounded-lg border border-[hsl(var(--border))]/40 bg-white hover:-translate-y-0.5 hover:shadow-md hover:border-[hsl(var(--brand))]/25 transition-all duration-200 cursor-pointer relative overflow-hidden flex flex-col justify-between",
                                                                        accentColor,
                                                                        isOngoing && "bg-[hsl(var(--brand-light))]/15 border-[hsl(var(--brand))]/20 shadow-sm shadow-[hsl(var(--brand-light))]/10",
                                                                        isUpcoming && "bg-emerald-50/80 border-emerald-300/80 shadow-sm shadow-emerald-500/5",
                                                                        isCompleted && "bg-slate-50/70 border-slate-200/60 opacity-80"
                                                                    )}
                                                                >
                                                                    <div>
                                                                        <div className="flex items-center justify-between gap-2 mb-1.5">
                                                                            <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))] font-bold text-[10px] uppercase tracking-wider">
                                                                                {s.shift_type}
                                                                            </span>
                                                                            <StatusBadge status={status} />
                                                                        </div>
                                                                        <div className="flex items-center gap-1.5 text-xs font-black tracking-tight tabular-nums text-[hsl(var(--foreground))]">
                                                                            <Clock size={11} className="text-[hsl(var(--brand))] opacity-70 shrink-0" />
                                                                            <span>
                                                                                {s.start_time?.split('T')[1]?.substring(0, 5)}
                                                                                {" – "}
                                                                                {s.end_time?.split('T')[1]?.substring(0, 5)}
                                                                            </span>
                                                                            {s.start_time && s.end_time && (
                                                                                <span className="text-[10px] text-[hsl(var(--muted-foreground))] font-normal ml-0.5">
                                                                                    ({formatDurationHours(calculateShiftDuration(s.start_time.split('T')[1]?.substring(0, 5) || "00:00", s.end_time.split('T')[1]?.substring(0, 5) || "00:00"))})
                                                                                </span>
                                                                            )}
                                                                        </div>

                                                                        {/* Progress bar for ongoing shift */}
                                                                        {isOngoing && (() => {
                                                                            const now = new Date();
                                                                            const start = new Date(s.start_time);
                                                                            const end = new Date(s.end_time);
                                                                            const total = end.getTime() - start.getTime();
                                                                            const elapsed = now.getTime() - start.getTime();
                                                                            const progressPercent = Math.min(100, Math.max(0, (elapsed / total) * 100));
                                                                            return (
                                                                                <div className="w-full bg-slate-100 h-1 mt-1.5 rounded-full overflow-hidden">
                                                                                    <div className="bg-[hsl(var(--brand))] h-full rounded-full transition-all duration-300" style={{ width: `${progressPercent}%` }} />
                                                                                </div>
                                                                            );
                                                                        })()}
                                                                    </div>

                                                                    {hasTasks && (
                                                                        <div className="mt-2 flex items-center gap-1 text-[10px] text-emerald-600 font-bold uppercase">
                                                                            <ClipboardList size={10} className="shrink-0" />
                                                                            <span>
                                                                                {s.ShiftChecklistItem.filter((item: any) => item.status === 'done').length}/{s.ShiftChecklistItem.length} Tasks Done
                                                                            </span>
                                                                        </div>
                                                                    )}
                                                                </div>
                                                            );
                                                        })}
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    ) : (
                        <>
                            {!isMobile && (
                                <TabsList className="mb-4 bg-[hsl(var(--muted))]/50">
                                    <TabsTrigger value="ongoing" className="text-xs">Ongoing ({ongoing.length})</TabsTrigger>
                                    <TabsTrigger value="upcoming" className="text-xs">Upcoming ({upcoming.length})</TabsTrigger>
                                    <TabsTrigger value="history" className="text-xs">History ({past.length})</TabsTrigger>
                                </TabsList>
                            )}

                            {(['ongoing', 'upcoming', 'history'] as const).map(tabKey => {
                                const data = tabKey === 'ongoing' ? ongoing : tabKey === 'upcoming' ? upcoming : past;
                                return (
                                    <TabsContent key={tabKey} value={tabKey}>
                                        {(() => {
                                            const isInitialLoading =
                                                tabKey === 'ongoing' ? (ongoingShiftsRaw.length === 0 && isOngoingFetching) :
                                                    tabKey === 'upcoming' ? (upcomingShiftsRaw.length === 0 && isFetchingUpcoming) :
                                                        tabKey === 'history' ? (historyShiftsRaw.length === 0 && isFetchingHistory) : false;

                                            if (isInitialLoading) {
                                                return (
                                                    <div className="flex flex-col items-center justify-center min-h-75 w-full bg-white/50 backdrop-blur-sm rounded-2xl border border-[hsl(var(--border))]/20 transition-all duration-500 ease-in-out animate-pulse py-12">
                                                        <div className="flex flex-col items-center gap-3 p-6 text-center">
                                                            <div className="h-12 w-12 rounded-full bg-[hsl(var(--brand-light))]/30 flex items-center justify-center animate-spin">
                                                                <Loader2 className="h-6 w-6 text-[hsl(var(--brand))]" />
                                                            </div>
                                                            <p className="text-sm font-semibold text-[hsl(var(--foreground))]/70">
                                                                Fetching your shifts...
                                                            </p>
                                                            <p className="text-xs text-[hsl(var(--muted-foreground))]/60">
                                                                Please wait a moment while we load the schedules.
                                                            </p>
                                                        </div>
                                                    </div>
                                                );
                                            }

                                            return (
                                                <div className="transition-all duration-500 ease-in-out animate-in fade-in slide-in-from-bottom-2">
                                                    {isMobile ? (
                                                        <div className="space-y-3">
                                                            {data.length === 0 ? (
                                                                <div className="flex flex-col items-center justify-center min-h-87.5 w-full text-center text-[hsl(var(--muted-foreground))] rounded-xl px-4 bg-white/10">
                                                                    <div className="flex flex-col items-center gap-2 max-w-70">
                                                                        <CalendarDays size={32} className="text-[hsl(var(--muted-foreground))]/40" />
                                                                        <p className="text-sm font-semibold text-[hsl(var(--muted-foreground))]/80 capitalize">
                                                                            No {tabKey} shifts found
                                                                        </p>
                                                                        <p className="text-xs text-[hsl(var(--muted-foreground))]/50">
                                                                            There are no shifts scheduled under this category at the moment.
                                                                        </p>
                                                                    </div>
                                                                </div>
                                                            ) : (
                                                                data.map((shift: any) => {
                                                                    const status = getShiftStatus(shift);
                                                                    const isOngoing = status === "ongoing";
                                                                    const hasTasks = shift.ShiftChecklistItem && shift.ShiftChecklistItem.length > 0;
                                                                    const completedTasks = hasTasks ? shift.ShiftChecklistItem.filter((item: any) => item.status === 'done').length : 0;

                                                                    return (
                                                                        <div
                                                                            key={shift.shift_id}
                                                                            className={cn(
                                                                                "p-4 rounded-xl bg-[hsl(var(--card))] shadow-sm transition-all active:scale-[0.98] cursor-pointer flex flex-col gap-3 relative overflow-hidden",
                                                                                isOngoing && "bg-[hsl(var(--brand-light))]/5"
                                                                            )}
                                                                            onClick={() => setSelectedShiftDetails(shift)}
                                                                        >

                                                                            <div className="flex items-start justify-between">
                                                                                <div>
                                                                                    <p className="font-bold text-sm text-[hsl(var(--foreground))]">
                                                                                        {new Date(shift.start_time).toLocaleDateString("en-AU", { weekday: 'short', day: 'numeric', month: 'short' })}
                                                                                    </p>
                                                                                    <div className="flex items-center gap-1.5 mt-1">
                                                                                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))] font-bold text-[10px] uppercase">
                                                                                            {shift.shift_type}
                                                                                        </span>
                                                                                        {hasTasks && (
                                                                                            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-600 border border-emerald-100 font-bold text-[10px] uppercase">
                                                                                                <ClipboardList size={10} className="shrink-0" />
                                                                                                {completedTasks}/{shift.ShiftChecklistItem.length} Tasks
                                                                                            </span>
                                                                                        )}
                                                                                    </div>
                                                                                </div>
                                                                                <StatusBadge status={status} />
                                                                            </div>

                                                                            <div className="space-y-2 text-xs pt-2.5">
                                                                                <div className="flex items-center gap-2 text-[hsl(var(--brand))] font-bold">
                                                                                    <Clock size={14} className="opacity-70 shrink-0" />
                                                                                    <span>
                                                                                        {shift.start_time?.split('T')[1]?.substring(0, 5)}
                                                                                        {" – "}
                                                                                        {shift.end_time?.split('T')[1]?.substring(0, 5)}
                                                                                    </span>
                                                                                    {shift.start_time && shift.end_time && (
                                                                                        <span className="text-[10px] text-[hsl(var(--muted-foreground))] font-normal">
                                                                                            ({formatDurationHours(calculateShiftDuration(shift.start_time.split('T')[1]?.substring(0, 5) || "00:00", shift.end_time.split('T')[1]?.substring(0, 5) || "00:00"))})
                                                                                        </span>
                                                                                    )}
                                                                                </div>

                                                                                {shift.Roster && (
                                                                                    <p className="text-[hsl(var(--muted-foreground))] text-[11px] font-medium flex items-center gap-1.5">
                                                                                        <CalendarDays size={13} className="opacity-60 shrink-0" />
                                                                                        <span>
                                                                                            Roster: {new Date(shift.Roster.start_date).toLocaleDateString("en-AU", { day: 'numeric', month: 'short' })}
                                                                                            {" – "}
                                                                                            {new Date(shift.Roster.end_date).toLocaleDateString("en-AU", { day: 'numeric', month: 'short' })}
                                                                                        </span>
                                                                                    </p>
                                                                                )}
                                                                            </div>

                                                                            {tabKey !== 'history' && (
                                                                                <div className="flex items-center justify-end gap-2 pt-2.5">
                                                                                    {(status === 'upcoming' || ['pooled_swap', 'pooled_transfer', 'swap_pending', 'transfer_pending'].includes(status)) && (
                                                                                        <Button
                                                                                            variant="outline"
                                                                                            size="sm"
                                                                                            className="h-9 w-full text-xs gap-1 px-3 border-[hsl(var(--brand))]/20 text-[hsl(var(--brand))] hover:bg-[hsl(var(--brand-light))]"
                                                                                            onClick={(e) => { e.stopPropagation(); setSelectedShift(shift); setSwapDialogOpen(true); }}
                                                                                            disabled={!!(swapRequests || []).find((sr: any) =>
                                                                                                String(sr.shift_id) === String(shift.shift_id) &&
                                                                                                ['pending_acceptance', 'pending_approval'].includes(sr.status)
                                                                                            )}
                                                                                        >
                                                                                            <ArrowLeftRight size={13} /> Shift Actions
                                                                                        </Button>
                                                                                    )}

                                                                                    {(swapRequests || []).find((sr: any) =>
                                                                                        String(sr.shift_id) === String(shift.shift_id) &&
                                                                                        String(sr.requester_id) === String(user?.employee_id) &&
                                                                                        ['pending_acceptance', 'pending_approval'].includes(sr.status)
                                                                                    ) && (
                                                                                            <Button
                                                                                                variant="ghost"
                                                                                                size="sm"
                                                                                                className="h-9 w-full text-xs text-[hsl(var(--danger))] bg-[hsl(var(--danger-light))]/5 hover:bg-[hsl(var(--danger-light))]/15 border border-[hsl(var(--danger))]/10"
                                                                                                onClick={(e) => {
                                                                                                    e.stopPropagation();
                                                                                                    const req = (swapRequests || []).find((sr: any) => String(sr.shift_id) === String(shift.shift_id) && ['pending_acceptance', 'pending_approval'].includes(sr.status));
                                                                                                    if (req) respondSwapMutation.mutate({ id: req.request_id, action: 'cancel' });
                                                                                                }}
                                                                                            >
                                                                                                <X size={13} className="mr-1" /> Undo Request
                                                                                            </Button>
                                                                                        )}
                                                                                </div>
                                                                            )}
                                                                        </div>
                                                                    );
                                                                })
                                                            )}
                                                        </div>
                                                    ) : (
                                                        <div className="rounded-xl border border-[hsl(var(--border))] overflow-hidden bg-[hsl(var(--card))]">
                                                            <div className="overflow-auto max-h-[calc(100vh-280px)]">
                                                                <table className="w-full text-xs">
                                                                    <thead>
                                                                        <tr className="border-b border-[hsl(var(--border))] bg-[hsl(var(--muted))]/30 sticky top-0 z-10">
                                                                            <th className="px-4 py-3 text-left font-medium text-[hsl(var(--muted-foreground))] bg-[hsl(var(--muted))]/90 backdrop-blur-sm">Date & Type</th>
                                                                            <th className="px-4 py-3 text-left font-medium text-[hsl(var(--muted-foreground))] hidden md:table-cell bg-[hsl(var(--muted))]/90 backdrop-blur-sm">Roster Period</th>
                                                                            <th className="px-4 py-3 text-left font-medium text-[hsl(var(--muted-foreground))] bg-[hsl(var(--muted))]/90 backdrop-blur-sm">Shift Hours</th>
                                                                            <th className="px-4 py-3 text-center font-medium text-[hsl(var(--muted-foreground))] bg-[hsl(var(--muted))]/90 backdrop-blur-sm">Status</th>
                                                                            <th className="px-4 py-3 text-right font-medium text-[hsl(var(--muted-foreground))] bg-[hsl(var(--muted))]/90 backdrop-blur-sm">Action</th>
                                                                        </tr>
                                                                    </thead>
                                                                    <tbody className="divide-y divide-[hsl(var(--border))]">
                                                                        {data.length === 0 ? (
                                                                            <tr>
                                                                                <td colSpan={5} className="py-12 text-center text-[hsl(var(--muted-foreground))] italic">
                                                                                    No {tabKey} shifts found.
                                                                                </td>
                                                                            </tr>
                                                                        ) : data.map((shift: any) => (
                                                                            <tr
                                                                                key={shift.shift_id}
                                                                                className="hover:bg-[hsl(var(--muted))]/5 transition-colors group cursor-pointer"
                                                                                onClick={() => setSelectedShiftDetails(shift)}
                                                                            >
                                                                                <td className="px-4 py-4">
                                                                                    <p className="font-semibold text-sm">
                                                                                        {new Date(shift.start_time).toLocaleDateString("en-AU", { weekday: 'short', day: 'numeric', month: 'short' })}
                                                                                    </p>
                                                                                    <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
                                                                                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))] font-bold text-[10px] uppercase">
                                                                                            {shift.shift_type}
                                                                                        </span>
                                                                                        {shift.ShiftChecklistItem && shift.ShiftChecklistItem.length > 0 && (
                                                                                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-600 border border-emerald-100 font-bold text-[10px] uppercase">
                                                                                                <ClipboardList size={10} className="shrink-0" />
                                                                                                {shift.ShiftChecklistItem.filter((item: any) => item.status === 'done').length}/{shift.ShiftChecklistItem.length} Tasks
                                                                                            </span>
                                                                                        )}
                                                                                    </div>
                                                                                </td>
                                                                                <td className="px-4 py-4 hidden md:table-cell">
                                                                                    {shift.Roster ? (
                                                                                        <p className="text-[hsl(var(--muted-foreground))] font-medium">
                                                                                            {new Date(shift.Roster.start_date).toLocaleDateString("en-AU", { day: 'numeric', month: 'short' })}
                                                                                            {" – "}
                                                                                            {new Date(shift.Roster.end_date).toLocaleDateString("en-AU", { day: 'numeric', month: 'short' })}
                                                                                        </p>
                                                                                    ) : "-"}
                                                                                </td>
                                                                                <td className="px-4 py-4">
                                                                                    <div className="flex items-center gap-2 text-[hsl(var(--brand))] font-bold">
                                                                                        <Clock size={14} className="opacity-50" />
                                                                                        {shift.start_time?.split('T')[1]?.substring(0, 5)}
                                                                                        {" – "}
                                                                                        {shift.end_time?.split('T')[1]?.substring(0, 5)}
                                                                                    </div>
                                                                                </td>
                                                                                <td className="px-4 py-4 text-center">
                                                                                    <StatusBadge status={getShiftStatus(shift)} />
                                                                                </td>
                                                                                <td className="px-4 py-4 text-right">
                                                                                    <div className="flex items-center justify-end gap-2">
                                                                                        {tabKey !== 'history' && (getShiftStatus(shift) === 'upcoming' || ['pooled_swap', 'pooled_transfer', 'swap_pending', 'transfer_pending'].includes(getShiftStatus(shift))) && (
                                                                                            <Button
                                                                                                variant="outline"
                                                                                                size="sm"
                                                                                                className="h-8 text-[10px] gap-1 px-3 border-[hsl(var(--brand))]/20 text-[hsl(var(--brand))] hover:bg-[hsl(var(--brand-light))]"
                                                                                                onClick={(e) => { e.stopPropagation(); setSelectedShift(shift); setSwapDialogOpen(true); }}
                                                                                                disabled={!!(swapRequests || []).find((sr: any) =>
                                                                                                    String(sr.shift_id) === String(shift.shift_id) &&
                                                                                                    ['pending_acceptance', 'pending_approval'].includes(sr.status)
                                                                                                )}
                                                                                            >
                                                                                                <ArrowLeftRight size={12} /> Shift Actions
                                                                                            </Button>
                                                                                        )}

                                                                                        {/* Cancel/Undo Button for Active Requests (Owned by user) */}
                                                                                        {(swapRequests || []).find((sr: any) =>
                                                                                            String(sr.shift_id) === String(shift.shift_id) &&
                                                                                            String(sr.requester_id) === String(user?.employee_id) &&
                                                                                            ['pending_acceptance', 'pending_approval'].includes(sr.status)
                                                                                        ) && (
                                                                                                <Button
                                                                                                    variant="ghost"
                                                                                                    size="sm"
                                                                                                    className="h-8 text-[10px] text-[hsl(var(--danger))] bg-[hsl(var(--danger-light))]/5 hover:bg-[hsl(var(--danger-light))]/15 border border-[hsl(var(--danger))]/10"
                                                                                                    onClick={(e) => {
                                                                                                        e.stopPropagation();
                                                                                                        const req = (swapRequests || []).find((sr: any) => String(sr.shift_id) === String(shift.shift_id) && ['pending_acceptance', 'pending_approval'].includes(sr.status));
                                                                                                        if (req) respondSwapMutation.mutate({ id: req.request_id, action: 'cancel' });
                                                                                                    }}
                                                                                                >
                                                                                                    <X size={12} className="mr-1" /> Undo Request
                                                                                                </Button>
                                                                                            )}
                                                                                    </div>
                                                                                </td>
                                                                            </tr>
                                                                        ))}
                                                                    </tbody>
                                                                </table>
                                                            </div>
                                                        </div>
                                                    )}

                                                    {/* Load More Button */}
                                                    {((tabKey === "upcoming" && upcomingHasMore) || (tabKey === "history" && historyHasMore)) && (
                                                        <div className="flex justify-center mt-6">
                                                            <Button
                                                                variant="outline"
                                                                size="sm"
                                                                onClick={() => {
                                                                    if (tabKey === "upcoming") setUpcomingLimit(prev => prev + 10);
                                                                    else if (tabKey === "history") setHistoryLimit(prev => prev + 10);
                                                                }}
                                                                disabled={tabKey === "upcoming" ? isFetchingUpcoming : isFetchingHistory}
                                                                className="w-full sm:w-auto min-w-50 h-10 border-[hsl(var(--brand))]/20 hover:bg-[hsl(var(--brand-light))]/10 hover:border-[hsl(var(--brand))]/30 text-[hsl(var(--brand))] font-bold shadow-sm transition-all duration-200"
                                                            >
                                                                {(tabKey === "upcoming" ? isFetchingUpcoming : isFetchingHistory) ? (
                                                                    <>
                                                                        <Loader2 className="animate-spin mr-2 h-4 w-4 shrink-0" />
                                                                        Loading Shifts...
                                                                    </>
                                                                ) : (
                                                                    "Load More Shifts"
                                                                )}
                                                            </Button>
                                                        </div>
                                                    )}
                                                </div>
                                            );
                                        })()}
                                    </TabsContent>
                                );
                            })}
                        </>
                    )}
                </div>

                <Dialog open={!!selectedShiftDetails} onOpenChange={(open) => { if (!open) setSelectedShiftDetails(null); }}>
                    <DialogContent variant="sheet" className="sm:max-w-2xl">
                        <DialogHeader className={cn(sheetHeaderClass, "px-5 sm:px-6 pt-5 sm:pt-6 pb-2")}>
                            <DialogTitle className="text-lg sm:text-xl font-bold flex items-center gap-2 text-slate-800">
                                <CalendarDays className="text-[hsl(var(--brand))]" size={22} />
                                {isMobile && detailsChecklist.length > 0 ? "Shift Tasks" : "Shift Details"}
                            </DialogTitle>
                            <DialogDescription className="text-xs font-medium text-slate-500 mt-1">
                                {isMobile && detailsChecklist.length > 0
                                    ? "Checklist tasks for this shift."
                                    : "Detailed schedule and checklist for this shift."}
                            </DialogDescription>
                        </DialogHeader>

                        <DialogBody className="space-y-5 px-5 sm:px-6 py-3">
                        {selectedShiftDetails && (
                            <div className="space-y-6">
                                {/* Shift Details Summary */}
                                {(!isMobile || detailsChecklist.length === 0) && (
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 bg-slate-50/50 p-4 rounded-xl border border-slate-100">
                                        <div>
                                            <p className="text-[10px] uppercase tracking-wider text-slate-400 font-bold">Shift Date & Type</p>
                                            <p className="text-sm font-bold text-slate-800 mt-1">
                                                {new Date(selectedShiftDetails.start_time).toLocaleDateString("en-AU", { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
                                            </p>
                                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))] font-bold text-[10px] uppercase mt-2">
                                                {selectedShiftDetails.shift_type}
                                            </span>
                                        </div>
                                        <div>
                                            <p className="text-[10px] uppercase tracking-wider text-slate-400 font-bold">Shift Hours</p>
                                            <p className="text-sm font-bold text-[hsl(var(--brand))] mt-1 flex items-center gap-1.5">
                                                <Clock size={16} />
                                                {selectedShiftDetails.start_time?.split('T')[1]?.substring(0, 5)}
                                                {" – "}
                                                {selectedShiftDetails.end_time?.split('T')[1]?.substring(0, 5)}
                                            </p>
                                            <div className="mt-2 flex items-center gap-2">
                                                <span className="text-[10px] text-slate-400 font-medium">Status:</span>
                                                <StatusBadge status={getShiftStatus(selectedShiftDetails)} />
                                            </div>
                                        </div>
                                    </div>
                                )}

                                {/* Shift Actions */}
                                {(!isMobile || detailsChecklist.length === 0) && getShiftStatus(selectedShiftDetails) === 'upcoming' && (
                                    <div className="flex justify-end border-b border-slate-100 pb-4">
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            className="text-[10px] gap-1 px-3 border-[hsl(var(--brand))]/20 text-[hsl(var(--brand))] hover:bg-[hsl(var(--brand-light))]"
                                            onClick={() => {
                                                const shift = selectedShiftDetails;
                                                setSelectedShiftDetails(null);
                                                setSelectedShift(shift);
                                                setSwapDialogOpen(true);
                                            }}
                                            disabled={!!(swapRequests || []).find((sr: any) =>
                                                String(sr.shift_id) === String(selectedShiftDetails.shift_id) &&
                                                ['pending_acceptance', 'pending_approval'].includes(sr.status)
                                            )}
                                        >
                                            <ArrowLeftRight size={12} /> Shift Actions / Swap Request
                                        </Button>
                                    </div>
                                )}

                                {/* Checklist Section */}
                                <div>
                                    <div className={`flex items-center justify-between mb-3 ${isMobile && detailsChecklist.length > 0 ? "justify-end" : ""}`}>
                                        {(!isMobile || detailsChecklist.length === 0) && (
                                            <h3 className="text-sm font-bold flex items-center gap-2 text-slate-800">
                                                <ClipboardList size={18} className="text-[hsl(var(--brand))]" />
                                                Shift Tasks
                                            </h3>
                                        )}
                                        {detailsChecklist.length > 0 && (
                                            <div className="flex items-center gap-2 px-2.5 py-0.5 bg-white border border-slate-200 rounded-full shadow-sm">
                                                <div className="w-16 h-1 bg-slate-100 rounded-full overflow-hidden">
                                                    <div
                                                        className="h-full bg-emerald-500 transition-all duration-500"
                                                        style={{ width: `${Math.round((detailsChecklist.filter((t: any) => t.status === 'done').length / detailsChecklist.length) * 100)}%` }}
                                                    />
                                                </div>
                                                <span className="text-[10px] font-black text-slate-500 tabular-nums">
                                                    {detailsChecklist.filter((t: any) => t.status === 'done').length}/{detailsChecklist.length}
                                                </span>
                                            </div>
                                        )}
                                    </div>

                                    {isLoadingDetailsChecklist ? (
                                        <div className="py-8 text-center text-xs text-slate-400">Loading checklist...</div>
                                    ) : detailsChecklist.length === 0 ? (
                                        <div className="py-8 text-center text-xs text-slate-400 italic bg-slate-50 rounded-xl border border-dashed border-slate-200">
                                            No tasks configured for this shift.
                                        </div>
                                    ) : (
                                        <div className="space-y-3">
                                            {/* Alert lock warning */}
                                            {(!isClockedIn || selectedShiftDetails.shift_id !== activeShift?.shift_id) && (
                                                <div className="p-3 bg-amber-50/80 border border-amber-200/60 rounded-xl flex items-start gap-2.5 text-amber-800 shadow-sm animate-in fade-in duration-300">
                                                    <Lock size={16} className="shrink-0 mt-0.5 text-amber-500" />
                                                    <div className="text-[11px] font-semibold leading-relaxed">
                                                        {selectedShiftDetails.shift_id !== activeShift?.shift_id
                                                            ? "Tasks are locked because this is not your active shift."
                                                            : "Tasks are locked because you are not actively clocked in."}
                                                    </div>
                                                </div>
                                            )}

                                            <div className="border border-slate-100 rounded-xl overflow-hidden divide-y divide-slate-100 bg-white">
                                                {detailsChecklist.map((task: any) => {
                                                    const isEditable = isClockedIn && selectedShiftDetails.shift_id === activeShift?.shift_id;
                                                    return (
                                                        <div
                                                            key={task.checklist_item_id}
                                                            className={cn(
                                                                "flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 transition-all hover:bg-slate-50/50",
                                                                task.status !== 'pending' && "bg-slate-50/20"
                                                            )}
                                                        >
                                                            <div className="flex items-start gap-2.5 flex-1 min-w-0">
                                                                <div className="shrink-0 mt-0.5">
                                                                    {task.status === 'done' && <CheckCircle2 className="w-4.5 h-4.5 text-emerald-500 animate-in zoom-in-50" />}
                                                                    {task.status === 'not_done' && <XCircle className="w-4.5 h-4.5 text-rose-500 animate-in zoom-in-50" />}
                                                                    {task.status === 'not_applicable' && <MinusCircle className="w-4.5 h-4.5 text-slate-400 animate-in zoom-in-50" />}
                                                                    {task.status === 'pending' && <ClipboardList className="w-4.5 h-4.5 text-slate-300" />}
                                                                </div>

                                                                <div className="flex-1 min-w-0">
                                                                    <div className="flex items-center gap-1.5 flex-wrap">
                                                                        <p className={cn(
                                                                            "text-xs font-bold transition-all",
                                                                            task.status === 'done' ? "text-slate-400 line-through" : "text-slate-700"
                                                                        )}>
                                                                            {task.task_text}
                                                                        </p>
                                                                        {task.is_required && (
                                                                            <span className="inline-flex items-center gap-0.5 text-[10px] font-black uppercase text-[hsl(var(--warning-fg))] bg-[hsl(var(--warning-light))] px-1 py-0.5 rounded border border-[hsl(var(--warning))]/30">
                                                                                Required
                                                                            </span>
                                                                        )}
                                                                        {task.proof_image_required && (
                                                                            <span className="inline-flex items-center gap-0.5 text-[10px] font-black uppercase text-[hsl(var(--danger-fg))] bg-[hsl(var(--danger-light))] px-1 py-0.5 rounded border border-[hsl(var(--danger))]/30">
                                                                                Photo Required
                                                                            </span>
                                                                        )}
                                                                    </div>
                                                                    {task.instructions && (
                                                                        <p className="text-[10px] text-slate-400 mt-0.5">
                                                                            {task.instructions.replace(/\[category_id:[a-f0-9\-]+\]/i, "").trim()}
                                                                        </p>
                                                                    )}

                                                                    {/* Proof Image UI */}
                                                                    <div className="mt-2.5 flex flex-wrap items-center gap-3">
                                                                        {(() => {
                                                                            const urls = task.proof_image_url ? task.proof_image_url.split(',') : [];
                                                                            return (
                                                                                <>
                                                                                    {urls.map((url: string, index: number) => (
                                                                                        <div key={index} className="relative shrink-0 border border-slate-200 rounded-lg overflow-hidden w-14 h-14 bg-slate-50 shadow-sm group/img">
                                                                                            <img
                                                                                                src={url}
                                                                                                alt={`proof-${index}`}
                                                                                                className="w-full h-full object-cover cursor-zoom-in"
                                                                                                onClick={(e) => {
                                                                                                    e.stopPropagation();
                                                                                                    setActiveImageUrl(url);
                                                                                                }}
                                                                                            />
                                                                                            {isEditable && (
                                                                                                <button
                                                                                                    type="button"
                                                                                                    className="absolute top-0.5 right-0.5 text-red-500 hover:text-red-650 transition-colors z-10 cursor-pointer p-0.5 sm:opacity-0 sm:group-hover/img:opacity-100"
                                                                                                    onClick={(e) => {
                                                                                                        e.stopPropagation();
                                                                                                        setDeleteConfirmTask({ itemId: task.checklist_item_id, url });
                                                                                                    }}
                                                                                                >
                                                                                                    <Trash2 size={13} />
                                                                                                </button>
                                                                                            )}
                                                                                        </div>
                                                                                    ))}
                                                                                    {isEditable && (
                                                                                        <div className="flex items-center">
                                                                                            {uploadingItemId === task.checklist_item_id ? (
                                                                                                <span className="flex items-center gap-1.5 text-[10px] font-medium text-slate-400 animate-pulse">
                                                                                                    <Loader2 size={12} className="animate-spin text-[hsl(var(--brand))]" />
                                                                                                    Uploading...
                                                                                                </span>
                                                                                            ) : (
                                                                                                <DropdownMenu>
                                                                                                    <DropdownMenuTrigger asChild>
                                                                                                        <button className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-dashed border-slate-250 text-[10px] font-bold text-slate-550 hover:text-[hsl(var(--brand))] hover:border-[hsl(var(--brand))]/40 hover:bg-[hsl(var(--brand-light))]/5 cursor-pointer transition-all shadow-sm">
                                                                                                            <Camera size={12} />
                                                                                                            <span>{urls.length > 0 ? "Add Another" : "Add Photo"}</span>
                                                                                                        </button>
                                                                                                    </DropdownMenuTrigger>
                                                                                                    <DropdownMenuContent align="end" className="bg-white border border-slate-100 shadow-lg rounded-xl p-1 z-99999">
                                                                                                        <DropdownMenuItem className="flex items-center gap-2 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-550 hover:text-white rounded-lg cursor-pointer transition-colors" onClick={() => {
                                                                                                            const input = document.createElement('input');
                                                                                                            input.type = 'file';
                                                                                                            input.accept = 'image/*';
                                                                                                            input.capture = 'environment';
                                                                                                            input.onchange = (e) => {
                                                                                                                const file = (e.target as HTMLInputElement).files?.[0];
                                                                                                                if (file) handleUploadProof(task.checklist_item_id, file);
                                                                                                            };
                                                                                                            input.click();
                                                                                                        }}>
                                                                                                            <Camera size={14} />
                                                                                                            Take Photo
                                                                                                        </DropdownMenuItem>
                                                                                                        <DropdownMenuItem className="flex items-center gap-2 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-550 hover:text-white rounded-lg cursor-pointer transition-colors" onClick={() => {
                                                                                                            const input = document.createElement('input');
                                                                                                            input.type = 'file';
                                                                                                            input.accept = 'image/*';
                                                                                                            input.onchange = (e) => {
                                                                                                                const file = (e.target as HTMLInputElement).files?.[0];
                                                                                                                if (file) handleUploadProof(task.checklist_item_id, file);
                                                                                                            };
                                                                                                            input.click();
                                                                                                        }}>
                                                                                                            <Image size={14} />
                                                                                                            Choose Photo
                                                                                                        </DropdownMenuItem>
                                                                                                    </DropdownMenuContent>
                                                                                                </DropdownMenu>
                                                                                            )}
                                                                                        </div>
                                                                                    )}
                                                                                </>
                                                                            );
                                                                        })()}
                                                                    </div>
                                                                    {isOrderTask(task) && (
                                                                        <button
                                                                            type="button"
                                                                            onClick={(e) => {
                                                                                e.stopPropagation();
                                                                                // One rule, shared with the other shifts page and
                                                                                // testable on its own — see lib/orders/shift-link.ts.
                                                                                router.push(orderLinkForTask({
                                                                                    role: user?.role,
                                                                                    task,
                                                                                    shiftId: selectedShiftDetails?.shift_id,
                                                                                    shiftDate: selectedShiftDetails?.shift_date,
                                                                                    dailyOrderTasks: dailyOrdersData?.tasks,
                                                                                }));
                                                                            }}
                                                                            className="text-[10px] font-bold text-[hsl(var(--brand))] hover:underline mt-1 block"
                                                                        >
                                                                            Go to Orders →
                                                                        </button>
                                                                    )}
                                                                    {task.item_type === 'compliance_log' && task.compliance_template_id && (() => {
                                                                        // Reading back a log you already filled in is not an edit, so it
                                                                        // stays available after the shift — the clock-in gate only has to
                                                                        // hold for filling one IN.
                                                                        const isSubmitted = !!task.compliance_submission_id;
                                                                        const canOpen = isEditable || isSubmitted;
                                                                        return (
                                                                            <button
                                                                                type="button"
                                                                                disabled={!canOpen}
                                                                                onClick={(e) => {
                                                                                    e.stopPropagation();
                                                                                    setSelectedComplianceTemplateId(task.compliance_template_id);
                                                                                    setSelectedChecklistItemId(task.checklist_item_id);
                                                                                }}
                                                                                className={cn(
                                                                                    "text-[10px] font-bold mt-1 block",
                                                                                    canOpen ? "text-[hsl(var(--brand))] hover:underline" : "text-slate-300 cursor-not-allowed"
                                                                                )}
                                                                            >
                                                                                {isSubmitted ? "View Submitted Log →" : "Open Compliance Form →"}
                                                                            </button>
                                                                        );
                                                                    })()}
                                                                    {task.status === 'not_done' && task.reason && (
                                                                        <p className="text-[10px] text-rose-500 font-medium mt-1">
                                                                            Reason: <span className="italic">"{task.reason}"</span>
                                                                        </p>
                                                                    )}
                                                                </div>
                                                            </div>

                                                            <div className="flex items-center gap-1 shrink-0 self-end sm:self-center">
                                                                <button
                                                                    className={cn(
                                                                        "px-2 py-0.5 text-[10px] font-black uppercase tracking-wider rounded transition-all border",
                                                                        task.status === 'done'
                                                                            ? (isEditable
                                                                                ? "bg-emerald-500 border-emerald-500 text-white shadow-sm font-black"
                                                                                : "bg-emerald-500/60 border-emerald-500/10 text-white/80 shadow-sm font-black")
                                                                            : (isEditable
                                                                                ? "bg-white border-slate-200 text-slate-400 hover:text-slate-600 hover:bg-slate-50"
                                                                                : "bg-white border-slate-200 text-slate-300"),
                                                                        !isEditable && "cursor-not-allowed"
                                                                    )}
                                                                    disabled={!isEditable}
                                                                    onClick={() => {
                                                                        if (task.item_type === 'compliance_log') {
                                                                            setSelectedComplianceTemplateId(task.compliance_template_id);
                                                                            setSelectedChecklistItemId(task.checklist_item_id);
                                                                            return;
                                                                        }
                                                                        if (task.proof_image_required && !task.proof_image_url) {
                                                                            toast.error("A proof image is required to complete this task. Please upload a photo proof first!");
                                                                            return;
                                                                        }
                                                                        toggleTaskMutation.mutate({ shiftId: selectedShiftDetails.shift_id, id: task.checklist_item_id, status: 'done', reason: null });
                                                                    }}
                                                                >
                                                                    Done
                                                                </button>

                                                                <button
                                                                    className={cn(
                                                                        "px-2 py-0.5 text-[10px] font-black uppercase tracking-wider rounded transition-all border",
                                                                        task.status === 'not_done'
                                                                            ? (isEditable
                                                                                ? "bg-rose-500 border-rose-500 text-white shadow-sm font-black"
                                                                                : "bg-rose-500/60 border-rose-500/10 text-white/80 shadow-sm font-black")
                                                                            : (isEditable
                                                                                ? "bg-white border-slate-200 text-slate-400 hover:text-slate-600 hover:bg-slate-50"
                                                                                : "bg-white border-slate-200 text-slate-300"),
                                                                        !isEditable && "cursor-not-allowed"
                                                                    )}
                                                                    disabled={!isEditable}
                                                                    onClick={() => {
                                                                        if (task.is_required) {
                                                                            setReasonPromptTask(task);
                                                                            setReasonText(task.reason || "");
                                                                        } else {
                                                                            toggleTaskMutation.mutate({ shiftId: selectedShiftDetails.shift_id, id: task.checklist_item_id, status: 'not_done', reason: null });
                                                                        }
                                                                    }}
                                                                >
                                                                    Not Done
                                                                </button>

                                                                <button
                                                                    className={cn(
                                                                        "px-2 py-0.5 text-[10px] font-black uppercase tracking-wider rounded transition-all border",
                                                                        task.status === 'not_applicable'
                                                                            ? (isEditable
                                                                                ? "bg-slate-500 border-slate-500 text-white shadow-sm font-black"
                                                                                : "bg-slate-500/60 border-slate-500/10 text-white/80 shadow-sm font-black")
                                                                            : (isEditable
                                                                                ? "bg-white border-slate-200 text-slate-400 hover:text-slate-600 hover:bg-slate-50"
                                                                                : "bg-white border-slate-200 text-slate-300"),
                                                                        !isEditable && "cursor-not-allowed"
                                                                    )}
                                                                    disabled={!isEditable}
                                                                    onClick={() => {
                                                                        toggleTaskMutation.mutate({ shiftId: selectedShiftDetails.shift_id, id: task.checklist_item_id, status: 'not_applicable', reason: null });
                                                                    }}
                                                                >
                                                                    N/A
                                                                </button>
                                                            </div>
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        </div>
                                    )}
                                </div>
                            </div>
                        )}
                        </DialogBody>
                        <DialogFooter className="px-5 sm:px-6 py-3.5 sm:py-4 border-t border-slate-100 flex justify-end">
                            <Button className="h-10 w-full sm:w-auto rounded-xl animate-in fade-in" onClick={() => setSelectedShiftDetails(null)}>Close</Button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>

                <ShiftSwapDialog
                    open={swapDialogOpen}
                    onOpenChange={setSwapDialogOpen}
                    shift={selectedShift}
                    role="employee"
                />

                <Dialog open={!!reasonPromptTask} onOpenChange={(open) => { if (!open) setReasonPromptTask(null); }}>
                    <DialogContent className="max-w-md bg-white border-none shadow-2xl">
                        <DialogHeader>
                            <DialogTitle className="text-lg font-black text-slate-800">Reason Required</DialogTitle>
                            <DialogDescription className="text-xs text-slate-500 font-medium">
                                Please explain why the required task <strong className="text-slate-700">"{reasonPromptTask?.task_text}"</strong> cannot be completed.
                            </DialogDescription>
                        </DialogHeader>
                        <div className="py-4">
                            <textarea
                                className="w-full min-h-30 p-3 rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-[hsl(var(--brand))] text-sm resize-none"
                                placeholder="e.g. Stock runout, delivery cancelled, etc."
                                value={reasonText}
                                onChange={(e) => setReasonText(e.target.value)}
                            />
                        </div>
                        <DialogFooter className="flex items-center justify-end gap-2">
                            <Button
                                variant="ghost"
                                className="h-10 rounded-xl"
                                onClick={() => {
                                    setReasonPromptTask(null);
                                    setReasonText("");
                                }}
                            >
                                Cancel
                            </Button>
                            <Button
                                disabled={!reasonText.trim()}
                                className="h-10 rounded-xl px-5"
                                onClick={() => {
                                    if (selectedShiftDetails?.shift_id && reasonPromptTask?.checklist_item_id) {
                                        toggleTaskMutation.mutate({
                                            shiftId: selectedShiftDetails.shift_id,
                                            id: reasonPromptTask.checklist_item_id,
                                            status: 'not_done',
                                            reason: reasonText
                                        });
                                    }
                                    setReasonPromptTask(null);
                                    setReasonText("");
                                }}
                            >
                                Submit Reason
                            </Button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            </Tabs>

            {/* Lightbox Modal for Proof Images */}
            <Dialog open={!!activeImageUrl} onOpenChange={(open) => { if (!open) setActiveImageUrl(null); }}>
                <DialogContent className="max-w-3xl p-1 bg-black border-none shadow-2xl rounded-xl flex items-center justify-center overflow-hidden z-9999">
                    <DialogTitle className="sr-only">Verification Proof</DialogTitle>
                    {activeImageUrl && (
                        <div className="relative w-full h-[60vh] sm:h-[80vh] flex items-center justify-center">
                            <img
                                src={activeImageUrl}
                                alt="Verification Proof"
                                className="w-full h-full object-contain rounded-lg"
                            />
                        </div>
                    )}
                </DialogContent>
            </Dialog>

            {/* Delete Photo Proof Confirmation Modal */}
            <Dialog open={!!deleteConfirmTask} onOpenChange={(open) => { if (!open) setDeleteConfirmTask(null); }}>
                <DialogContent className="max-w-md bg-white border-none shadow-2xl rounded-xl">
                    <DialogHeader>
                        <DialogTitle className="text-lg font-black text-slate-800">Delete Photo Proof</DialogTitle>
                        <DialogDescription className="text-xs text-slate-500 font-medium">
                            Are you sure you want to remove this verification photo? This action cannot be undone.
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter className="flex items-center justify-end gap-2 mt-4">
                        <Button
                            variant="ghost"
                            className="h-10 rounded-xl"
                            onClick={() => setDeleteConfirmTask(null)}
                        >
                            Cancel
                        </Button>
                        <Button
                            className="h-10 rounded-xl bg-red-600 hover:bg-red-750 text-white border-none px-5"
                            onClick={() => {
                                if (deleteConfirmTask) {
                                    handleDeleteProof(deleteConfirmTask.itemId, deleteConfirmTask.url);
                                }
                                setDeleteConfirmTask(null);
                            }}
                        >
                            Confirm Delete
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {selectedComplianceTemplateId && isComplianceTemplateLoading && (
                <div className="fixed inset-0 z-9999 flex items-center justify-center bg-slate-900/20 backdrop-blur-[1px]">
                    <div className="flex items-center gap-2 rounded-xl bg-white px-4 py-3 shadow-lg">
                        <Loader2 size={16} className="animate-spin text-[hsl(var(--brand))]" />
                        <span className="text-xs font-bold text-slate-600">Loading compliance form...</span>
                    </div>
                </div>
            )}

            {selectedComplianceTemplateId && complianceTemplate && (() => {
                const selectedTask = detailsChecklist.find((t: any) => t.checklist_item_id === selectedChecklistItemId);
                const submissionId = selectedTask?.compliance_submission_id || null;
                return (
                    <FormRunner
                        template={complianceTemplate}
                        shiftId={selectedShiftDetails?.shift_id}
                        checklistItemId={selectedChecklistItemId}
                        submissionId={submissionId}
                        open={!!selectedComplianceTemplateId}
                        onClose={() => {
                            setSelectedComplianceTemplateId(null);
                            setSelectedChecklistItemId(null);
                        }}
                        onComplete={() => {
                            queryClient.invalidateQueries({ queryKey: ["shift-checklist", selectedShiftDetails?.shift_id] });
                        }}
                    />
                );
            })()}
        </DashboardLayout>
    );
}
