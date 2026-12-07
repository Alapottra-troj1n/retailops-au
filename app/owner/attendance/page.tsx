"use client";

import React, { useState, useMemo, useCallback, useEffect } from "react";
import { SalesEntryChip, SALES_ENTRY_ROW_CLASS } from "@/components/sales-entry/sales-entry-badges";
import { SalesEntryCompact } from "@/components/sales-entry/sales-entry-compact";
import { OrderReportDetailDialog, findOrderReportForTask, isOrderTaskItem, type OrderReportRow } from "@/components/order-guide/order-report-detail-dialog";
import { OrderTaskCompact } from "@/components/order-guide/order-task-compact";
import { ComplianceLogCompact } from "@/components/compliance/compliance-log-compact";
import { ComplianceReportDetailDialog } from "@/components/compliance/compliance-report-detail-dialog";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { DashboardLayout } from "@/components/layout";
import { DataTable, Column } from "@/components/ui/data-table";
import { StatusBadge } from "@/components/ui/badge";
import { apiGet } from "@/lib/api-client";
import {
    groupAttendanceIntoSessions,
    GroupedAttendanceSession,
    WorkSession,
    calculateTotalHours
} from "@/lib/attendance-grouper";
import { ManualEntryModal } from "@/components/attendance/manual-entry-modal";
import { AttendanceCalendar, getStartOfWeek, getStartOfMonth, getPeriodRange } from "@/components/attendance/attendance-calendar";
import { shiftDateKey } from "@/lib/calendar-period";
import {
    Clock,
    ArrowDownCircle,
    ArrowUpCircle,
    AlertCircle,
    Monitor,
    X,
    Layers,
    PackageCheck,
    Timer,
    ChevronLeft,
    ChevronRight,
    ChevronDown,
    ChevronUp,
    Plus,
    Edit2,
    Coffee,
    ArrowRight,
    List,
    CalendarDays,
    Search,
    ClipboardList,
    CheckCircle2,
    XCircle,
    MinusCircle,
    UserX,
    Filter
} from "lucide-react";
import { Button } from "@/components/ui/button";
import type { AttendanceLog } from "@/types/database";
import { cn } from "@/lib/utils";
import { createClient } from "@/lib/supabase/client";
import { EditAttendanceModal } from "@/components/attendance/edit-attendance-modal";
import { useBusinessTimezone } from "@/lib/timezone-context";
import { getDateInTimezone, createBusinessTimestamp } from "@/lib/timezone-utils";
import { identifyAbsentShifts, mergeAttendanceWithAbsences } from "@/lib/attendance-absent";
import {
    Dialog,
    DialogContent,
    DialogTitle
} from "@/components/ui/dialog";

/* ===== Types ===== */

interface AttendanceRecord extends AttendanceLog {
    Employee?: {
        first_name: string;
        last_name: string;
        role_title: string;
    } | null;
}

/** A single clock-in → clock-out pair */
interface Session {
    breaks: any;
    clock_in: string | null;
    clock_out: string | null;
    duration_minutes: number | null; // null when session is still open
    break_minutes: number;
    is_manual: boolean;
    device_info: string;
    raw_logs: any[];
}

interface GroupedAttendance {
    rostered_minutes: number;
    id: string;
    employee_id: string;
    Employee?: {
        first_name: string;
        last_name: string;
        role_title: string;
    } | null;
    date: string;
    searchDate?: string; // For search: formatted + ISO date
    first_in: string | null;
    last_out: string | null;
    sessions: Session[];
    total_hours: number; // sum of completed session durations
    total_break_minutes: number;
    is_manual: boolean;
    device_info: string;
    override_reason?: string;
    raw_logs: AttendanceRecord[];
    is_absent?: boolean;
    shift?: any;
}

/* ===== Helpers ===== */

function todayDateString(timezone: string): string {
    return getDateInTimezone(new Date().toISOString(), timezone);
}

function formatDuration(totalMinutes: number): string {
    // Round the TOTAL first: rounding only the remainder turned 119.6
    // minutes into "1h 60m".
    const total = Math.round(totalMinutes);
    if (total <= 0) return "0h 0m";
    const h = Math.floor(total / 60);
    const m = total % 60;
    return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

function formatTime(iso: string | null, timezone: string) {
    if (!iso) return "--:--";
    const date = new Date(iso);
    if (isNaN(date.getTime())) return "--:--";

    return new Intl.DateTimeFormat("en-AU", {
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
        timeZone: timezone
    }).format(date);
}

import { useAuth } from "@/hooks/use-auth";
import { useSearchParams } from "next/navigation";

/* ===== Component ===== */

export default function OwnerAttendancePage() {
    return (
        <React.Suspense fallback={<div className="p-8 text-center text-sm text-[hsl(var(--muted-foreground))] animate-pulse">Loading Attendance...</div>}>
            <OwnerAttendanceContent />
        </React.Suspense>
    );
}

function OwnerAttendanceContent() {
    const { user } = useAuth();
    const { businessTimezone } = useBusinessTimezone();

    const parseShiftTime = useCallback((isoStr: string): Date => {
        if (!isoStr) return new Date(0);
        if (isoStr.endsWith('Z') || /[+-]\d{2}:\d{2}$/.test(isoStr)) {
            return new Date(isoStr);
        }
        const [datePart, timePart] = isoStr.split('T');
        const hhmm = (timePart || '00:00').substring(0, 5);
        const utcIso = createBusinessTimestamp(datePart, hhmm, businessTimezone);
        return new Date(utcIso);
    }, [businessTimezone]);
    const [fromDate, setFromDate] = useState<string>("");
    const [toDate, setToDate] = useState<string>("");

    // Initialize dates once timezone is available
    useEffect(() => {
        if (businessTimezone && !fromDate && !toDate) {
            const today = todayDateString(businessTimezone);
            setFromDate(today);
            setToDate(today);
        }
    }, [businessTimezone]);

    const today = useMemo(() => todayDateString(businessTimezone), [businessTimezone]);

    /**
     * Step the list-view window a day at a time.
     *
     * Moves BOTH ends together, so a range keeps its width — a week-long window
     * stepped forward is the next week, not a window that grows a day per click.
     * With From and To both on today (the default), that is exactly "previous
     * day / next day".
     *
     * Disabled while the filter is cleared to All Time: there is no anchor to
     * step from, and picking one arbitrarily would silently narrow the list.
     */
    const canStepDays = !!fromDate || !!toDate;

    const stepDays = (direction: 1 | -1) => {
        if (!canStepDays) return;
        if (fromDate) setFromDate(shiftDateKey(fromDate, direction));
        if (toDate) setToDate(shiftDateKey(toDate, direction));
    };

    const [detailRow, setDetailRow] = useState<GroupedAttendance | null>(null);
    const [isManualEntryModalOpen, setIsManualEntryModalOpen] = useState(false);
    const [editingLog, setEditingLog] = useState<any | null>(null);
    const [isEditModalOpen, setIsEditModalOpen] = useState(false);
    const [activeImageUrl, setActiveImageUrl] = useState<string | null>(null);
    const [searchQuery, setSearchQuery] = useState("");
    const [viewMode, setViewMode] = useState<"list" | "calendar">("list");
    const [listPeriod, setListPeriod] = useState<"week" | "fortnight" | "month" | "custom">("week");
    const [calendarAnchor, setCalendarAnchor] = useState<Date>(() => getStartOfWeek(new Date()));
    const [calendarPeriod, setCalendarPeriod] = useState<"week" | "fortnight" | "month">("week");
    const [selectedManualEntry, setSelectedManualEntry] = useState<{ employeeId: string; date: string; inTime?: string; outTime?: string } | null>(null);
    const [statusFilter, setStatusFilter] = useState<"all" | "present" | "absent" | "incomplete" | "manual">("all");
    const queryClient = useQueryClient();

    const currentPeriodRange = useMemo(() => {
        if (listPeriod === "custom") return null;
        return getPeriodRange(calendarAnchor, listPeriod);
    }, [calendarAnchor, listPeriod]);

    // Keep fromDate & toDate synced with current period when not in custom mode
    useEffect(() => {
        if (listPeriod !== "custom" && currentPeriodRange) {
            setFromDate(currentPeriodRange.from);
            setToDate(currentPeriodRange.to);
        }
    }, [listPeriod, currentPeriodRange]);

    const navigatePeriod = (dir: 1 | -1) => {
        const d = new Date(calendarAnchor);
        if (listPeriod === "week") d.setDate(d.getDate() + 7 * dir);
        else if (listPeriod === "fortnight") d.setDate(d.getDate() + 14 * dir);
        else if (listPeriod === "month") d.setMonth(d.getMonth() + dir);
        setCalendarAnchor(d);
    };

    const goToCurrentPeriod = () => {
        if (listPeriod === "month") {
            setCalendarAnchor(getStartOfMonth(new Date()));
        } else {
            setCalendarAnchor(getStartOfWeek(new Date()));
        }
    };

    const isCurrentPeriod = useMemo(() => {
        if (listPeriod === "custom") return false;
        const nowAnchor = listPeriod === "month" ? getStartOfMonth(new Date()) : getStartOfWeek(new Date());
        return calendarAnchor.getFullYear() === nowAnchor.getFullYear() &&
               calendarAnchor.getMonth() === nowAnchor.getMonth() &&
               calendarAnchor.getDate() === nowAnchor.getDate();
    }, [calendarAnchor, listPeriod]);

    // Supabase Realtime Subscription for live updates
    useEffect(() => {
        const supabase = createClient();
        const channel = supabase
            .channel('attendance-updates')
            .on(
                'postgres_changes',
                {
                    event: '*',
                    schema: 'public',
                    table: 'AttendanceLog'
                },
                () => {
                    // Invalidate both current and broader query keys
                    queryClient.invalidateQueries({ queryKey: ["attendance-raw"] });
                }
            )
            .subscribe();

        return () => {
            supabase.removeChannel(channel);
        };
    }, [queryClient]);

    const { data: employees = [] } = useQuery({
        queryKey: ["employees-active"],
        queryFn: () => apiGet<any[]>("/employees?status=active"),
    });

    const queryParams: Record<string, string> = {};
    if (fromDate) queryParams.from = fromDate;
    if (toDate) queryParams.to = toDate;

    const { data: records = [], isLoading: isLoadingAttendance } = useQuery({
        queryKey: ["attendance-raw", fromDate, toDate],
        queryFn: () =>
            apiGet<AttendanceRecord[]>("/attendance", queryParams),
    });

    const { data: shifts = [], isLoading: isLoadingShifts } = useQuery({
        queryKey: ["attendance-shifts", fromDate, toDate],
        queryFn: () => apiGet<any[]>("/shift", queryParams),
        enabled: !!fromDate && !!toDate
    });

    const searchParams = useSearchParams();
    const queryShiftId = searchParams?.get("shift_id");
    const [pendingEmployeeId, setPendingEmployeeId] = useState<string | null>(null);

    const { data: targetShift } = useQuery({
        queryKey: ["target-shift", queryShiftId],
        queryFn: () => apiGet<any>(`/shift/${queryShiftId}`),
        enabled: !!queryShiftId
    });

    // If targetShift is fetched, automatically set filters to that shift's date to load the correct logs
    useEffect(() => {
        if (targetShift) {
            const cleanDate = targetShift.shift_date?.split('T')[0] || targetShift.shift_date;
            setListPeriod("custom");
            setFromDate(cleanDate);
            setToDate(cleanDate);
            setPendingEmployeeId(targetShift.employee_id);
        }
    }, [targetShift]);



    const { data: fallbackShifts = [] } = useQuery({
        queryKey: ["fallback-shift", detailRow?.employee_id, detailRow?.date],
        queryFn: () => apiGet<any[]>(`/shift`, {
            employee_id: detailRow?.employee_id,
            from: detailRow?.date,
            to: detailRow?.date
        }),
        enabled: !!detailRow
    });

    const activeShift = useMemo(() => {
        if (!detailRow) return null;
        if (detailRow.shift) return detailRow.shift;

        const cleanShiftDate = (sDate: string) => sDate?.split("T")[0] || sDate;

        // If we fetched a specific targetShift via query param, check if it matches the current detailRow
        if (targetShift && targetShift.employee_id === detailRow.employee_id && cleanShiftDate(targetShift.shift_date) === detailRow.date) {
            return targetShift;
        }

        // 1. Direct date match in main shifts list
        let match = shifts.find(
            (s: any) => s.employee_id === detailRow.employee_id && cleanShiftDate(s.shift_date) === detailRow.date
        );
        if (match) return match;

        // 2. Direct date match in fallback/targeted shift query
        match = (fallbackShifts || []).find(
            (s: any) => s.employee_id === detailRow.employee_id && cleanShiftDate(s.shift_date) === detailRow.date
        );
        if (match) return match;

        // 3. Time window overlap match (especially for cross-midnight shifts or timezone issues)
        if (detailRow.first_in) {
            const clockInTime = new Date(detailRow.first_in).getTime();
            const findOverlap = (list: any[]) => (list || []).find((s: any) => {
                if (s.employee_id !== detailRow.employee_id) return false;
                const shiftStart = new Date(s.start_time).getTime();
                const shiftEnd = new Date(s.end_time).getTime();
                const twoHours = 2 * 60 * 60 * 1000;
                return (clockInTime >= shiftStart - twoHours && clockInTime <= shiftEnd);
            });

            match = findOverlap(shifts);
            if (match) return match;

            match = findOverlap(fallbackShifts);
            if (match) return match;
        }

        return null;
    }, [detailRow, shifts, targetShift, fallbackShifts]);

    const { data: checklistItems = [], isLoading: isLoadingChecklist } = useQuery({
        queryKey: ["shift-checklist-attendance", activeShift?.shift_id],
        queryFn: () => apiGet<any[]>(`/shift/${activeShift?.shift_id}/checklist`),
        enabled: !!activeShift?.shift_id
    });

    const { data: templates = [] } = useQuery({
        queryKey: ["checklist-templates-active"],
        queryFn: () => apiGet<any[]>("/checklist-templates"),
        enabled: !!activeShift?.shift_id
    });

    /**
     * The orders placed from this shift, so an ordering task in the drawer can
     * show what was sent and open the full order — as the roster's Edit Shift
     * checklist does. Roles without Order Guide access get an error here; the
     * task rows then simply show no order line.
     */
    const {
        data: shiftOrderReports = [],
        isLoading: isLoadingOrderReports,
        isError: isOrderReportsError,
    } = useQuery({
        queryKey: ["order-reports", "shift", activeShift?.shift_id],
        queryFn: () => apiGet<OrderReportRow[]>("/order-reports", { shift_id: activeShift!.shift_id }),
        enabled: !!activeShift?.shift_id,
        retry: false,
    });
    // The order open in the details window, with what kind of order it is
    // ("Task order" / "Manual order") so the window says which one you opened.
    const [viewingOrder, setViewingOrder] = useState<{ report: OrderReportRow; kind: string } | null>(null);

    /**
     * The compliance logs that belong to this shift (GET /compliance-reports
     * ?for_shift): logs submitted against it, plus the rostered person's own
     * manual / app logs from that business day. A compliance task row shows its
     * log; the rest are listed under "Compliance logs without a task".
     */
    const {
        data: shiftComplianceData,
        isLoading: isLoadingComplianceLogs,
        isError: isComplianceLogsError,
    } = useQuery({
        queryKey: ["compliance-reports", "for-shift", activeShift?.shift_id],
        queryFn: () => apiGet<{ submissions: any[] }>("/compliance-reports", { for_shift: activeShift!.shift_id, limit: 200 }),
        enabled: !!activeShift?.shift_id,
        retry: false,
    });
    const shiftComplianceLogs = useMemo(() => shiftComplianceData?.submissions ?? [], [shiftComplianceData]);
    const [viewingComplianceLog, setViewingComplianceLog] = useState<any | null>(null);

    const complianceLogForTask = useCallback((item: any) => {
        if (item.compliance_submission_id) {
            return shiftComplianceLogs.find((l: any) => l.submission_id === item.compliance_submission_id) ?? null;
        }
        return null;
    }, [shiftComplianceLogs]);

    const unmatchedComplianceLogs = useMemo(() => {
        const linked = new Set(
            checklistItems
                .map((item: any) => item.compliance_submission_id)
                .filter(Boolean)
        );
        return shiftComplianceLogs.filter((l: any) => !linked.has(l.submission_id));
    }, [checklistItems, shiftComplianceLogs]);

    // The shift's orders, split the way the drawer shows them:
    //  - task orders: shown on their task row; any whose task row cannot be
    //    found are listed at the end of the Shift Checklist (still task orders);
    //  - manual orders: their own "Manually ordered" section, shown only when
    //    the employee actually placed one.
    const manualOrderReports = useMemo(
        () => shiftOrderReports.filter(r => r.manual),
        [shiftOrderReports]
    );
    const unlinkedTaskOrders = useMemo(() => {
        const linked = new Set(
            checklistItems
                .filter((item: any) => isOrderTaskItem(item))
                .map((item: any) => findOrderReportForTask(shiftOrderReports, item)?.id)
                .filter(Boolean)
        );
        return shiftOrderReports.filter(r => !r.manual && !linked.has(r.id));
    }, [checklistItems, shiftOrderReports]);

    const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});

    const groupedChecklist = useMemo(() => {
        const groups: { [key: string]: { name: string; items: any[] } } = {};

        checklistItems.forEach((item: any) => {
            const tempId = item.source_template_id || 'custom';
            if (!groups[tempId]) {
                let name = '🔧 Custom Tasks';
                if (tempId !== 'custom') {
                    const matchedTemplate = templates.find((t: any) => t.template_id === tempId);
                    name = matchedTemplate ? `📋 ${matchedTemplate.name}` : '📋 Attached Template Tasks';
                }
                groups[tempId] = { name, items: [] };
            }
            groups[tempId].items.push(item);
        });

        return Object.keys(groups).map((key) => ({
            id: key,
            name: groups[key].name,
            items: groups[key].items
        })).sort((a, b) => {
            if (a.id === 'custom') return 1;
            if (b.id === 'custom') return -1;
            return a.name.localeCompare(b.name);
        });
    }, [checklistItems, templates]);

    const isLoading = isLoadingAttendance || isLoadingShifts || isLoadingChecklist;

    /* ── Session-aware grouping ── */
    const groupedRecords = useMemo(() => {
        // Build roster map for lookup
        const rosterMap = new Map<string, number>();
        for (const shift of shifts) {
            if (!shift.employee_id || !shift.start_time || !shift.end_time) continue;
            const dateStr = shift.start_time.split('T')[0];
            const key = `${shift.employee_id}_${dateStr}`;
            const start = new Date(shift.start_time);
            const end = new Date(shift.end_time);
            const diffMinutes = Math.max(0, (end.getTime() - start.getTime()) / (1000 * 60));
            rosterMap.set(key, (rosterMap.get(key) || 0) + diffMinutes);
        }

        // Use the new cross-midnight aware grouping function
        const groupedSessions = groupAttendanceIntoSessions(records, businessTimezone);

        // Filter logic: only show records where clock_in_date is within the selected date range
        const filteredSessions = groupedSessions.filter((group) => {
            if (!fromDate && !toDate) return true; // No filter = show all

            // String comparison on YYYY-MM-DD format is reliable and timezone-safe
            if (fromDate && toDate) {
                return group.clock_in_date >= fromDate && group.clock_in_date <= toDate;
            }
            if (fromDate) {
                return group.clock_in_date >= fromDate;
            }
            if (toDate) {
                return group.clock_in_date <= toDate;
            }
            return true;
        });

        const attendedRecords = filteredSessions
            .flatMap((group) =>
                group.sessions.map((session) => {
                    // Build a Session object for each work session
                    const sessionObj: Session = {
                        clock_in: session.clock_in?.timestamp ?? null,
                        clock_out: session.clock_out?.timestamp ?? null,
                        duration_minutes: session.duration_minutes,
                        break_minutes: session.break_minutes,
                        is_manual: !!session.clock_in?.override_by || !!session.clock_out?.override_by,
                        device_info: [
                            session.clock_in?.device_info,
                            session.clock_out?.device_info,
                        ]
                            .filter(Boolean)
                            .join(", "),
                        breaks: session.breaks || [],
                        raw_logs: session.all_logs || []
                    };

                    const totalMinutes = session.duration_minutes ?? 0;
                    const totalBreakMinutes = session.break_minutes ?? 0;
                    const rosterMinutes = rosterMap.get(`${group.employee_id}_${group.clock_in_date}`) || 0;

                    return {
                        id: `${group.employee_id}_${group.clock_in_date}_${session.clock_in?.timestamp}`,
                        employee_id: group.employee_id,
                        Employee: group.Employee,
                        date: group.clock_in_date,
                        searchDate: `${group.clock_in_date} ${new Intl.DateTimeFormat("en-AU", {
                            day: "numeric",
                            month: "short",
                            year: "numeric",
                        }).format(new Date(group.clock_in_date))}`,
                        first_in: session.clock_in?.timestamp ?? null,
                        last_out: session.clock_out?.timestamp ?? null,
                        sessions: [sessionObj],
                        total_hours: totalMinutes,
                        total_break_minutes: totalBreakMinutes,
                        rostered_minutes: rosterMinutes,
                        is_manual:
                            !!session.clock_in?.override_by ||
                            !!session.clock_out?.override_by,
                        device_info: [
                            session.clock_in?.device_info,
                            session.clock_out?.device_info,
                        ]
                            .filter(Boolean)
                            .join(", "),
                        override_reason: [
                            session.clock_in?.override_reason,
                            session.clock_out?.override_reason,
                        ]
                            .filter(Boolean)
                            .join("; "),
                        raw_logs: session.all_logs as AttendanceRecord[],
                        is_absent: false,
                    } as GroupedAttendance;
                })
            );

        // Filter shifts to date range
        const scopedShifts = shifts.filter((s: any) => {
            const shiftDate = s.shift_date?.split('T')[0] || s.shift_date;
            if (fromDate && toDate) return shiftDate >= fromDate && shiftDate <= toDate;
            if (fromDate) return shiftDate >= fromDate;
            if (toDate) return shiftDate <= toDate;
            return true;
        });

        // Identify absent shifts
        const absentRecords = identifyAbsentShifts(
            scopedShifts,
            attendedRecords,
            businessTimezone
        );

        // Merge attended and absent records
        return mergeAttendanceWithAbsences(attendedRecords, absentRecords) as GroupedAttendance[];
    }, [records, shifts, fromDate, toDate, businessTimezone]);

    // Auto-open target attendance log when details are ready
    useEffect(() => {
        if (pendingEmployeeId && groupedRecords.length > 0 && targetShift) {
            const cleanShiftDate = targetShift.shift_date?.split('T')[0] || targetShift.shift_date;
            const matchingRecord = groupedRecords.find(
                (r) => r.employee_id === pendingEmployeeId && r.date === cleanShiftDate
            );
            if (matchingRecord) {
                setDetailRow(matchingRecord);
                setPendingEmployeeId(null); // Reset once opened
            }
        }
    }, [pendingEmployeeId, groupedRecords, targetShift]);

    // Extract unique employees for manual entry modal
    const uniqueEmployees = useMemo(() => {
        const employees = new Map<string, { employee_id: string; first_name: string; last_name: string }>();
        for (const record of groupedRecords) {
            if (record.Employee && !employees.has(record.employee_id)) {
                employees.set(record.employee_id, {
                    employee_id: record.employee_id,
                    first_name: record.Employee.first_name,
                    last_name: record.Employee.last_name,
                });
            }
        }
        return Array.from(employees.values()).sort((a, b) =>
            `${a.first_name} ${a.last_name}`.localeCompare(`${b.first_name} ${b.last_name}`)
        );
    }, [groupedRecords]);

    /*
      The records matching the search box, before the status filter. The
      summary cards are counted from THIS, so searching for one employee shows
      that employee's hours, absences and incomplete shifts. The cards used to
      count every record whatever was searched, so they never changed. The
      status filter is applied after: clicking "Absent" must not zero the
      Incomplete card.
    */
    const searchedRecords: GroupedAttendance[] = useMemo(() => {
        if (!searchQuery) return groupedRecords;

        const q = searchQuery.toLowerCase();
        return groupedRecords.filter(row => {
            const firstName = row.Employee?.first_name?.toLowerCase() || "";
            const lastName = row.Employee?.last_name?.toLowerCase() || "";
            const searchDate = row.searchDate?.toLowerCase() || row.date || "";
            const fullName = `${firstName} ${lastName}`;

            return fullName.includes(q) || firstName.includes(q) || lastName.includes(q) || searchDate.includes(q);
        });
    }, [groupedRecords, searchQuery]);

    const filteredData: GroupedAttendance[] = useMemo(() => {
        let list = searchedRecords;

        if (statusFilter === "present") {
            list = list.filter(r => !r.is_absent && r.sessions.every(s => s.clock_in && s.clock_out));
        } else if (statusFilter === "absent") {
            list = list.filter(r => r.is_absent);
        } else if (statusFilter === "incomplete") {
            list = list.filter(r => !r.is_absent && r.sessions.some(s => !s.clock_in || !s.clock_out));
        } else if (statusFilter === "manual") {
            list = list.filter(r => !r.is_absent && r.is_manual);
        }

        return list;
    }, [searchedRecords, statusFilter]);

    const filteredEmployees = useMemo(() => {
        if (!searchQuery) return employees;
        const q = searchQuery.toLowerCase();
        return employees.filter((e: any) => {
            const fullName = `${e.first_name} ${e.last_name}`.toLowerCase();
            const role = e.role_title?.toLowerCase() || "";
            return fullName.includes(q) || role.includes(q);
        });
    }, [employees, searchQuery]);

    const calendarEmployees = useMemo(() => {
        if (statusFilter === "all") return filteredEmployees;
        const matchingEmployeeIds = new Set(filteredData.map((r) => r.employee_id));
        return filteredEmployees.filter((e: any) => matchingEmployeeIds.has(e.employee_id));
    }, [filteredEmployees, filteredData, statusFilter]);

    /* ── Table columns ── */
    const columns: Column<GroupedAttendance>[] = [
        {
            key: "employee_name",
            label: "Employee",
            sortable: true,
            render: (row) => {
                const emp = row.Employee;
                return (
                    <div className="flex items-center gap-3">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))] text-xs font-bold shadow-sm">
                            {emp?.first_name?.[0] ?? ""}
                            {emp?.last_name?.[0] ?? ""}
                        </div>
                        <div>
                            <p className="font-semibold text-sm text-[hsl(var(--foreground))]">
                                {emp
                                    ? `${emp.first_name} ${emp.last_name}`
                                    : row.employee_id?.slice(0, 8) + "…"}
                            </p>
                            {emp?.role_title && (
                                <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                    {emp.role_title}
                                </p>
                            )}
                        </div>
                    </div>
                );
            },
        },
        {
            key: "date",
            label: "Date",
            sortable: true,
            render: (row) => (
                <div className="text-sm font-medium">
                    {new Date(row.date).toLocaleDateString("en-AU", {
                        weekday: "short",
                        day: "numeric",
                        month: "short",
                    })}
                </div>
            ),
        },
        {
            key: "first_in",
            label: "First In",
            render: (row) => {
                if (row.is_absent) {
                    return (
                        <span className="text-xs font-semibold text-rose-600 bg-rose-50 border border-rose-200/60 px-2 py-0.5 rounded">
                            No Clock In
                        </span>
                    );
                }
                return (
                    <div className="flex items-center gap-2">
                        <ArrowDownCircle
                            size={16}
                            className={cn(
                                row.first_in
                                    ? "text-[hsl(var(--success))]"
                                    : "text-[hsl(var(--muted-foreground))]/40"
                            )}
                        />
                        <span
                            className={cn(
                                "text-sm font-medium",
                                row.first_in
                                    ? "text-[hsl(var(--foreground))]"
                                    : "text-[hsl(var(--muted-foreground))]/50"
                            )}
                        >
                            {formatTime(row.first_in, businessTimezone)}
                        </span>
                    </div>
                );
            },
        },
        {
            key: "last_out",
            label: "Last Out",
            render: (row) => {
                if (row.is_absent) {
                    return <span className="text-xs text-[hsl(var(--muted-foreground))]/40">--:--</span>;
                }
                return (
                    <div className="flex items-center gap-2">
                        <ArrowUpCircle
                            size={16}
                            className={cn(
                                row.last_out
                                    ? "text-[hsl(var(--warning))]"
                                    : "text-[hsl(var(--muted-foreground))]/40"
                            )}
                        />
                        <span
                            className={cn(
                                "text-sm font-medium",
                                row.last_out
                                    ? "text-[hsl(var(--foreground))]"
                                    : "text-[hsl(var(--muted-foreground))]/50"
                            )}
                        >
                            {formatTime(row.last_out, businessTimezone)}
                        </span>
                    </div>
                );
            },
        },
        {
            key: "total_hours",
            label: "Total Hours",
            sortable: true,
            render: (row) => {
                if (row.is_absent) {
                    return (
                        <div className="flex items-center gap-1.5">
                            <span className="text-sm font-semibold text-[hsl(var(--muted-foreground))] tabular-nums">0h 0m</span>
                            <span className="text-[10px] font-medium text-rose-600 dark:text-rose-400 bg-rose-500/10 px-1.5 py-0.5 rounded-full">
                                absent
                            </span>
                        </div>
                    );
                }
                const hasIncomplete = row.sessions.some(
                    (s: Session) => !s.clock_in || !s.clock_out
                );
                return (
                    <div className="flex items-center gap-2">
                        <Timer size={14} className="text-[hsl(var(--brand))] shrink-0" />
                        <span className="text-sm font-semibold tabular-nums">
                            {formatDuration(row.total_hours)}
                        </span>
                        {hasIncomplete && (
                            <span
                                className="text-[10px] font-medium text-[hsl(var(--warning))] bg-[hsl(var(--warning-light))] px-1.5 py-0.5 rounded-full"
                                title="Incomplete session — missing clock in or out"
                            >
                                partial
                            </span>
                        )}
                    </div>
                );
            },
        },
        {
            key: "rostered_hours",
            label: "Rostered",
            render: (row) => (
                <div className="flex items-center gap-2">
                    <CalendarDays size={14} className="text-[hsl(var(--muted-foreground))] shrink-0" />
                    <span className={cn(
                        "text-sm font-medium tabular-nums",
                        row.rostered_minutes > 0 ? "text-[hsl(var(--foreground))]" : "text-[hsl(var(--muted-foreground))]/40"
                    )}>
                        {row.rostered_minutes > 0 ? formatDuration(row.rostered_minutes) : "—"}
                    </span>
                </div>
            ),
        },
        {
            key: "total_break",
            label: "Total Break",
            render: (row) => (
                <div className="flex items-center gap-2">
                    <Coffee size={14} className="text-amber-600 shrink-0" />
                    <span className="text-sm font-medium tabular-nums text-amber-700">
                        {formatDuration(row.total_break_minutes)}
                    </span>
                </div>
            ),
        },
        {
            key: "sessions_count",
            label: "Sessions",
            render: (row) => {
                if (row.is_absent) {
                    return (
                        <button
                            onClick={(e) => {
                                e.stopPropagation();
                                setDetailRow(row);
                            }}
                            className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-600 dark:text-rose-400 bg-rose-500/10 hover:bg-rose-500/20 border border-rose-200/60 dark:border-rose-900/40 px-2.5 py-1 rounded-full transition-colors"
                        >
                            <AlertCircle size={12} className="text-rose-500" />
                            Absent
                        </button>
                    );
                }
                return (
                    <button
                        onClick={(e) => {
                            e.stopPropagation();
                            setDetailRow(row);
                        }}
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-[hsl(var(--brand))] bg-[hsl(var(--brand-light))] hover:bg-[hsl(var(--brand))]/15 px-2.5 py-1 rounded-full transition-colors"
                    >
                        <Layers size={12} />
                        {row.sessions.length} {row.sessions.length === 1 ? "session" : "sessions"}
                    </button>
                );
            },
        },
        {
            key: "override",
            label: "Status",
            render: (row) => {
                if (row.is_absent) {
                    return <StatusBadge status="absent" label="Absent" />;
                }
                if (!row.is_manual) return <StatusBadge status="auto" label="Auto" ghost />;
                return (
                    <div className="flex flex-col gap-0.5">
                        <StatusBadge status="manual" label="Manual" ghost />
                        {row.override_reason && (
                            <p
                                className="text-[10px] text-[hsl(var(--muted-foreground))] italic truncate max-w-20"
                                title={row.override_reason}
                            >
                                {row.override_reason}
                            </p>
                        )}
                    </div>
                );
            },
        },
        {
            key: "actions",
            label: "Edit",
            render: (row) => {
                if (row.is_absent) {
                    return (
                        <button
                            onClick={(e) => {
                                e.stopPropagation();
                                const shift = row.shift;
                                setSelectedManualEntry({
                                    employeeId: row.employee_id,
                                    date: row.date,
                                    inTime: shift?.start_time ? formatTime(shift.start_time, businessTimezone) : undefined,
                                    outTime: shift?.end_time ? formatTime(shift.end_time, businessTimezone) : undefined,
                                });
                                setIsManualEntryModalOpen(true);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold rounded-lg bg-rose-50 text-rose-700 hover:bg-rose-100 border border-rose-200 transition-all"
                            title="Record Attendance for Missed Shift"
                        >
                            <Plus size={14} />
                            <span>Mark In</span>
                        </button>
                    );
                }
                return (
                    <button
                        onClick={(e) => {
                            e.stopPropagation();
                            // Open the session editor
                            setEditingLog({
                                ...row.raw_logs[0], // Start with the first log
                                all_logs: row.raw_logs,
                                Employee: row.Employee,
                                session_id: row.id
                            });
                            setIsEditModalOpen(true);
                        }}
                        className="p-2 rounded-lg bg-[hsl(var(--warning-light))] text-[hsl(var(--warning))] hover:bg-[hsl(var(--warning))] hover:text-white transition-all shadow-sm active:scale-90"
                        title="Edit Session"
                    >
                        <Edit2 size={14} />
                    </button>
                );
            },
        }
    ];

    /* ── Summary stats — for the records the search matches (see searchedRecords) ── */
    const totalRecords = searchedRecords.length;
    const totalAbsent = searchedRecords.filter((r: GroupedAttendance) => r.is_absent).length;
    const missingPunch = searchedRecords.filter(
        (r: GroupedAttendance) => !r.is_absent && r.sessions.some((s: Session) => !s.clock_in || !s.clock_out)
    ).length;
    const manualEntries = searchedRecords.filter((r: GroupedAttendance) => !r.is_absent && r.is_manual).length;
    const totalWorkedMinutes = searchedRecords
        .filter((r: GroupedAttendance) => !r.is_absent)
        .reduce((sum, r: GroupedAttendance) => sum + r.total_hours, 0);
    const totalBreakMinutesAll = searchedRecords
        .filter((r: GroupedAttendance) => !r.is_absent)
        .reduce((sum, r: GroupedAttendance) => sum + r.total_break_minutes, 0);

    const handleRowClick = useCallback((row: GroupedAttendance) => {
        setDetailRow(row);
    }, []);

    return (
        <DashboardLayout
            role="owner"
            pageTitle="Attendance"
            pageDescription="Review employee clock in/out records"
        >
            {/* Summary Cards */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5 sm:gap-4 mb-4 sm:mb-6">
                <div className="flex items-center gap-2.5 sm:gap-4 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-3 sm:p-5 shadow-sm">
                    <div className="flex h-9 w-9 sm:h-12 sm:w-12 shrink-0 items-center justify-center rounded-lg sm:rounded-xl bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))]">
                        <Clock size={18} className="sm:w-6 sm:h-6" />
                    </div>
                    <div className="min-w-0">
                        <p className="text-[10px] sm:text-xs font-semibold text-[hsl(var(--muted-foreground))] uppercase tracking-wider truncate">
                            Total Shifts
                        </p>
                        <p className="text-lg sm:text-2xl font-bold mt-0.5 truncate">{totalRecords}</p>
                    </div>
                </div>

                <div className="flex items-center gap-2.5 sm:gap-4 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-3 sm:p-5 shadow-sm">
                    <div className="flex h-9 w-9 sm:h-12 sm:w-12 shrink-0 items-center justify-center rounded-lg sm:rounded-xl bg-[hsl(var(--success-light))] text-[hsl(var(--success))]">
                        <Timer size={18} className="sm:w-6 sm:h-6" />
                    </div>
                    <div className="min-w-0">
                        <p className="text-[10px] sm:text-xs font-semibold text-[hsl(var(--muted-foreground))] uppercase tracking-wider truncate">
                            Total Hours
                        </p>
                        <p className="text-lg sm:text-2xl font-bold mt-0.5 truncate">
                            {formatDuration(totalWorkedMinutes)}
                        </p>
                    </div>
                </div>

                <button
                    type="button"
                    onClick={() => setStatusFilter((curr) => curr === "absent" ? "all" : "absent")}
                    className={cn(
                        "text-left flex items-center gap-2.5 sm:gap-4 rounded-xl border p-3 sm:p-5 shadow-sm transition-all cursor-pointer",
                        statusFilter === "absent"
                            ? "border-rose-300 dark:border-rose-800 bg-rose-50/30 dark:bg-rose-950/20 ring-2 ring-rose-400/20"
                            : "border-[hsl(var(--border))] bg-[hsl(var(--card))] hover:bg-[hsl(var(--muted))]/40"
                    )}
                    title={statusFilter === "absent" ? "Clear Absent filter" : "Filter by Absent"}
                >
                    <div className="flex h-9 w-9 sm:h-12 sm:w-12 shrink-0 items-center justify-center rounded-lg sm:rounded-xl bg-rose-500/10 text-rose-500 dark:text-rose-400">
                        <UserX size={18} className="sm:w-6 sm:h-6" />
                    </div>
                    <div className="min-w-0">
                        <p className="text-[10px] sm:text-xs font-semibold text-[hsl(var(--muted-foreground))] uppercase tracking-wider truncate">
                            Absent
                        </p>
                        <p className="text-lg sm:text-2xl font-bold mt-0.5 truncate text-[hsl(var(--foreground))]">{totalAbsent}</p>
                    </div>
                </button>

                <button
                    type="button"
                    onClick={() => setStatusFilter((curr) => curr === "incomplete" ? "all" : "incomplete")}
                    className={cn(
                        "text-left flex items-center gap-2.5 sm:gap-4 rounded-xl border p-3 sm:p-5 shadow-sm transition-all cursor-pointer",
                        statusFilter === "incomplete"
                            ? "border-[hsl(var(--warning))] bg-[hsl(var(--warning-light))]/40 ring-2 ring-[hsl(var(--warning))]/40"
                            : "border-[hsl(var(--border))] bg-[hsl(var(--card))] hover:border-[hsl(var(--warning))]/50"
                    )}
                    title={statusFilter === "incomplete" ? "Clear Incomplete filter" : "Filter by Incomplete"}
                >
                    <div className="flex h-9 w-9 sm:h-12 sm:w-12 shrink-0 items-center justify-center rounded-lg sm:rounded-xl bg-[hsl(var(--warning-light))] text-[hsl(var(--warning))]">
                        <AlertCircle size={18} className="sm:w-6 sm:h-6" />
                    </div>
                    <div className="min-w-0">
                        <p className="text-[10px] sm:text-xs font-semibold text-[hsl(var(--warning))] uppercase tracking-wider truncate">
                            Incomplete
                        </p>
                        <p className="text-lg sm:text-2xl font-bold mt-0.5 truncate">{missingPunch}</p>
                    </div>
                </button>

                <div className="flex items-center gap-2.5 sm:gap-4 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-3 sm:p-5 shadow-sm">
                    <div className="flex h-9 w-9 sm:h-12 sm:w-12 shrink-0 items-center justify-center rounded-lg sm:rounded-xl bg-amber-50 text-amber-600">
                        <Coffee size={18} className="sm:w-6 sm:h-6" />
                    </div>
                    <div className="min-w-0">
                        <p className="text-[10px] sm:text-xs font-semibold text-amber-600 uppercase tracking-wider truncate">
                            Total Breaks
                        </p>
                        <p className="text-lg sm:text-2xl font-bold mt-0.5 truncate">
                            {formatDuration(totalBreakMinutesAll)}
                        </p>
                    </div>
                </div>
            </div>

            {/* Top Toolbar: View Toggle & Status Filter on Left; Search & Manual Entry on Right */}
            <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
                <div className="flex items-center gap-3">
                    {/* View Toggle */}
                    <div className="flex items-center bg-[hsl(var(--muted))] rounded-lg p-0.5">
                        <button
                            onClick={() => setViewMode("list")}
                            className={cn(
                                "p-2 rounded-md transition-all",
                                viewMode === "list"
                                    ? "bg-[hsl(var(--card))] text-[hsl(var(--foreground))] shadow-sm"
                                    : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                            )}
                            title="List View"
                        >
                            <List size={16} />
                        </button>
                        <button
                            onClick={() => setViewMode("calendar")}
                            className={cn(
                                "p-2 rounded-md transition-all",
                                viewMode === "calendar"
                                    ? "bg-[hsl(var(--card))] text-[hsl(var(--foreground))] shadow-sm"
                                    : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                            )}
                            title="Calendar View"
                        >
                            <CalendarDays size={16} />
                        </button>
                    </div>

                    {/* Status Filter Dropdown */}
                    <div className="flex items-center gap-2 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-3 py-1.5 shadow-sm">
                        <Filter size={14} className="text-[hsl(var(--muted-foreground))] shrink-0" />
                        <span className="text-xs font-medium text-[hsl(var(--muted-foreground))]">
                            Status:
                        </span>
                        <select
                            value={statusFilter}
                            onChange={(e) => setStatusFilter(e.target.value as any)}
                            className="bg-transparent text-xs font-semibold text-[hsl(var(--foreground))] focus:outline-none cursor-pointer pr-1"
                        >
                            <option value="all" className="bg-[hsl(var(--card))] text-[hsl(var(--foreground))]">All Statuses</option>
                            <option value="present" className="bg-[hsl(var(--card))] text-[hsl(var(--foreground))]">Present</option>
                            <option value="absent" className="bg-[hsl(var(--card))] text-[hsl(var(--foreground))]">Absent {totalAbsent > 0 ? `(${totalAbsent})` : ""}</option>
                            <option value="incomplete" className="bg-[hsl(var(--card))] text-[hsl(var(--foreground))]">Incomplete {missingPunch > 0 ? `(${missingPunch})` : ""}</option>
                            <option value="manual" className="bg-[hsl(var(--card))] text-[hsl(var(--foreground))]">Manual {manualEntries > 0 ? `(${manualEntries})` : ""}</option>
                        </select>
                    </div>
                </div>

                <div className="flex items-center gap-3 w-full lg:w-auto">
                    <div className="relative flex-1 lg:w-64">
                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[hsl(var(--muted-foreground))]" />
                        <input
                            type="text"
                            placeholder="Search employee or role..."
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            className="w-full pl-9 pr-4 py-2 text-sm rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] focus:outline-none focus:ring-2 focus:ring-[hsl(var(--brand))]/20 focus:border-[hsl(var(--brand))] transition-all"
                        />
                        {searchQuery && (
                            <button
                                onClick={() => setSearchQuery("")}
                                className="absolute right-3 top-1/2 -translate-y-1/2 text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                            >
                                <X size={14} />
                            </button>
                        )}
                    </div>

                    <Button
                        onClick={() => setIsManualEntryModalOpen(true)}
                        className="fixed bottom-24 right-6 size-10 lg:h-9 lg:w-auto p-0 lg:px-4 lg:py-2 gap-2 shadow-2xl shadow-[hsl(var(--brand))]/40 lg:shadow-md hover:shadow-lg transition-all lg:ml-2 rounded-full lg:rounded-lg z-50 lg:static shrink-0"
                    >
                        <Plus size={24} className="lg:w-4 lg:h-4" />
                        <span className="hidden lg:inline">Manual Entry</span>
                    </Button>
                </div>
            </div>

            {/* Row 2: List View Controls (Period Tabs on Left below Status, Date Range with Prev/Next on Right — Same as Calendar View) */}
            {viewMode === "list" && (
                <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                    {/* Period selector on Left */}
                    <div className="flex items-center bg-[hsl(var(--muted))] rounded-lg p-0.5">
                        {(
                            [
                                { id: "week", label: "Weekly" },
                                { id: "fortnight", label: "Fortnightly" },
                                { id: "month", label: "Monthly" },
                                { id: "custom", label: "Custom" },
                            ] as const
                        ).map((p) => (
                            <button
                                key={p.id}
                                type="button"
                                onClick={() => {
                                    setListPeriod(p.id);
                                    if (p.id !== "custom") {
                                        setCalendarPeriod(p.id);
                                    }
                                }}
                                className={cn(
                                    "px-3 py-1.5 text-xs font-semibold rounded-md transition-all",
                                    listPeriod === p.id
                                        ? "bg-[hsl(var(--card))] text-[hsl(var(--foreground))] shadow-sm"
                                        : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                                )}
                            >
                                {p.label}
                            </button>
                        ))}
                    </div>

                    {/* Date Navigation on Right (Same layout as Calendar view) */}
                    {listPeriod !== "custom" && currentPeriodRange && (
                        <div className="flex items-center gap-2">
                            <button
                                type="button"
                                onClick={() => navigatePeriod(-1)}
                                className="p-1.5 rounded-lg hover:bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] transition-colors"
                                aria-label="Previous period"
                            >
                                <ChevronLeft size={18} />
                            </button>
                            <span className="text-sm font-semibold min-w-45 text-center text-[hsl(var(--foreground))]">
                                {currentPeriodRange.label}
                            </span>
                            <button
                                type="button"
                                onClick={() => navigatePeriod(1)}
                                className="p-1.5 rounded-lg hover:bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] transition-colors"
                                aria-label="Next period"
                            >
                                <ChevronRight size={18} />
                            </button>
                            <button
                                type="button"
                                onClick={goToCurrentPeriod}
                                className="text-xs font-medium px-3 py-1.5 rounded-lg bg-[hsl(var(--brand))] text-white hover:bg-[hsl(var(--brand))]/90 transition-colors shadow-sm"
                            >
                                Today
                            </button>
                        </div>
                    )}

                    {/* Custom Date Range Picker (Opens on Right when Custom is selected) */}
                    {listPeriod === "custom" && (
                        <div className="flex items-center gap-2 flex-wrap animate-in fade-in">
                            <button
                                type="button"
                                onClick={() => stepDays(-1)}
                                disabled={!canStepDays}
                                aria-label="Previous day"
                                title={canStepDays ? "Previous day" : "Pick a date first"}
                                className="p-1.5 rounded-lg hover:bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                            >
                                <ChevronLeft size={18} />
                            </button>

                            <div className="flex items-center gap-1.5 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-2.5 py-1.5 shadow-sm text-xs">
                                <span className="font-medium text-[hsl(var(--muted-foreground))]">From</span>
                                <input
                                    type="date"
                                    value={fromDate}
                                    onChange={(e) => setFromDate(e.target.value)}
                                    className="bg-transparent text-xs font-semibold focus:outline-none"
                                />
                            </div>

                            <div className="flex items-center gap-1.5 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-2.5 py-1.5 shadow-sm text-xs">
                                <span className="font-medium text-[hsl(var(--muted-foreground))]">To</span>
                                <input
                                    type="date"
                                    value={toDate}
                                    onChange={(e) => setToDate(e.target.value)}
                                    className="bg-transparent text-xs font-semibold focus:outline-none"
                                />
                            </div>

                            <button
                                type="button"
                                onClick={() => stepDays(1)}
                                disabled={!canStepDays}
                                aria-label="Next day"
                                title={canStepDays ? "Next day" : "Pick a date first"}
                                className="p-1.5 rounded-lg hover:bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                            >
                                <ChevronRight size={18} />
                            </button>

                            <button
                                type="button"
                                onClick={() => {
                                    setFromDate(today);
                                    setToDate(today);
                                }}
                                className="text-xs font-medium px-3 py-1.5 rounded-lg bg-[hsl(var(--brand))] text-white hover:bg-[hsl(var(--brand))]/90 transition-colors shadow-sm"
                            >
                                Today
                            </button>
                            {(fromDate !== today || toDate !== today) && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        setFromDate("");
                                        setToDate("");
                                    }}
                                    className="text-xs font-medium text-[hsl(var(--brand))] hover:underline underline-offset-4 ml-1"
                                >
                                    All Time
                                </button>
                            )}
                        </div>
                    )}
                </div>
            )}

            {/* View: List or Calendar */}
            {viewMode === "list" ? (
                <DataTable
                    columns={columns}
                    data={filteredData}
                    emptyMessage="No attendance records found for this period"
                    emptyIcon={<Clock size={40} />}
                    loading={isLoading}
                    onRowClick={handleRowClick}
                    pageSize={10}
                    maxHeight="calc(100vh - 430px)"
                    mobileCardRender={(row) => {
                        if (row.is_absent) {
                            return (
                                <div className="p-4 flex flex-col gap-3 active:bg-[hsl(var(--muted))]/30 transition-colors">
                                    <div className="flex items-center justify-between">
                                        <div className="flex items-center gap-3">
                                            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 text-sm font-bold shadow-sm">
                                                {row.Employee?.first_name?.[0] ?? ""}{row.Employee?.last_name?.[0] ?? ""}
                                            </div>
                                            <div className="flex flex-col">
                                                <span className="font-bold text-[hsl(var(--foreground))]">
                                                    {row.Employee ? `${row.Employee.first_name} ${row.Employee.last_name}` : "Unknown"}
                                                </span>
                                                <span className="text-[10px] uppercase font-bold text-[hsl(var(--muted-foreground))] tracking-wider">
                                                    {new Date(row.date).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" })}
                                                </span>
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-2">
                                            <StatusBadge status="absent" label="Absent" />
                                            <button
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    const shift = row.shift;
                                                    setSelectedManualEntry({
                                                        employeeId: row.employee_id,
                                                        date: row.date,
                                                        inTime: shift?.start_time ? formatTime(shift.start_time, businessTimezone) : undefined,
                                                        outTime: shift?.end_time ? formatTime(shift.end_time, businessTimezone) : undefined,
                                                    });
                                                    setIsManualEntryModalOpen(true);
                                                }}
                                                className="p-1.5 rounded-lg bg-rose-50 text-rose-700 hover:bg-rose-100 transition-colors"
                                                title="Record Attendance"
                                            >
                                                <Plus size={16} />
                                            </button>
                                        </div>
                                    </div>
                                    <div className="flex items-center justify-between text-xs text-rose-600 font-semibold bg-rose-50/70 dark:bg-rose-950/30 border border-rose-200/60 dark:border-rose-900 px-3 py-1.5 rounded-lg">
                                        <span>No Attendance Recorded</span>
                                        <span className="text-[11px] font-normal text-rose-700 dark:text-rose-300">Rostered: {formatDuration(row.rostered_minutes)}</span>
                                    </div>
                                </div>
                            );
                        }
                        return (
                            <div className="p-4 flex flex-col gap-3 active:bg-[hsl(var(--muted))]/30 transition-colors">
                                <div className="flex items-center justify-between">
                                    <div className="flex items-center gap-3">
                                        <div className="flex h-10 w-10 items-center justify-center rounded-full bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))] text-sm font-bold shadow-sm">
                                            {row.Employee?.first_name?.[0] ?? ""}{row.Employee?.last_name?.[0] ?? ""}
                                        </div>
                                        <div className="flex flex-col">
                                            <span className="font-bold text-[hsl(var(--foreground))]">
                                                {row.Employee ? `${row.Employee.first_name} ${row.Employee.last_name}` : "Unknown"}
                                            </span>
                                            <span className="text-[10px] uppercase font-bold text-[hsl(var(--muted-foreground))] tracking-wider">
                                                {new Date(row.date).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" })}
                                            </span>
                                        </div>
                                    </div>
                                    <div className="flex items-center gap-3">
                                        <div className="flex flex-col items-end">
                                            <span className="text-sm font-black text-[hsl(var(--brand))]">{formatDuration(row.total_hours)}</span>
                                            <span className="text-[10px] text-[hsl(var(--muted-foreground))] uppercase font-bold">{row.sessions.length} {row.sessions.length === 1 ? 'session' : 'sessions'}</span>
                                        </div>
                                        <button
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                setEditingLog({ ...row.raw_logs[0], all_logs: row.raw_logs, Employee: row.Employee });
                                                setIsEditModalOpen(true);
                                            }}
                                            className="p-2 -mr-2 rounded-full hover:bg-[hsl(var(--brand-light))]/50 transition-colors"
                                        >
                                            <Edit2 size={16} className="text-[hsl(var(--brand))]" />
                                        </button>
                                    </div>
                                </div>

                                <div className="flex items-center gap-4">
                                    <div className="flex items-center gap-1.5 text-xs text-[hsl(var(--success))] font-bold bg-[hsl(var(--success-light))]/20 px-2 py-1 rounded-lg">
                                        <ArrowDownCircle size={12} />
                                        {formatTime(row.first_in, businessTimezone)}
                                    </div>
                                    <div className="flex items-center gap-1.5 text-xs text-[hsl(var(--warning))] font-bold bg-[hsl(var(--warning-light))]/20 px-2 py-1 rounded-lg">
                                        <ArrowUpCircle size={12} />
                                        {formatTime(row.last_out, businessTimezone)}
                                    </div>
                                    {row.is_manual && <StatusBadge status="manual" className="scale-75 origin-left" />}
                                </div>
                            </div>
                        );
                    }}
                />
            ) : (
                <AttendanceCalendar
                    data={filteredData}
                    employees={calendarEmployees.map((e: any) => ({
                        employee_id: e.employee_id,
                        first_name: e.first_name,
                        last_name: e.last_name,
                        role_title: e.role_title,
                    }))}
                    shifts={shifts}
                    timezone={businessTimezone}
                    loading={isLoading}
                    anchor={calendarAnchor}
                    onAnchorChange={setCalendarAnchor}
                    period={calendarPeriod}
                    onPeriodChange={(p) => {
                        setCalendarPeriod(p);
                        setListPeriod(p);
                    }}
                    statusFilter={statusFilter}
                    onCellClick={(records, employee, date) => {
                        if (records.length > 0) {
                            setDetailRow(records[0] as GroupedAttendance);
                        } else {
                            // Pre-fill manual entry for empty/absent cells
                            const shift = shifts.find((s: any) => s.employee_id === employee.employee_id && s.start_time?.startsWith(date));
                            setSelectedManualEntry({
                                employeeId: employee.employee_id,
                                date: date,
                                inTime: shift ? formatTime(shift.start_time, businessTimezone) : undefined,
                                outTime: shift ? formatTime(shift.end_time, businessTimezone) : undefined
                            });
                            setIsManualEntryModalOpen(true);
                        }
                    }}
                    onDateRangeChange={(from, to) => {
                        setFromDate(from);
                        setToDate(to);
                    }}
                />
            )}

            {/* ── Slide-Over Detail Panel ── */}
            {detailRow && (
                <>
                    <div
                        className="fixed inset-0 z-50 bg-black/30 backdrop-blur-sm animate-in fade-in"
                        onClick={() => setDetailRow(null)}
                    />
                    <div className="fixed inset-y-0 right-0 z-55 w-full max-w-lg flex flex-col bg-[hsl(var(--card))] border-l border-[hsl(var(--border))] shadow-2xl animate-in slide-in-from-right">
                        {/* Header */}
                        <div className="flex items-center justify-between gap-4 px-6 py-5 border-b border-[hsl(var(--border))] bg-[hsl(var(--muted))]/20">
                            <div className="flex items-center gap-3 min-w-0">
                                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))] text-sm font-bold">
                                    {detailRow.Employee?.first_name?.[0]}{detailRow.Employee?.last_name?.[0]}
                                </div>
                                <div className="min-w-0">
                                    <h3 className="text-base font-bold text-[hsl(var(--foreground))] truncate">
                                        {detailRow.Employee
                                            ? `${detailRow.Employee.first_name} ${detailRow.Employee.last_name}`
                                            : "Unknown"}
                                    </h3>
                                    <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                        {new Date(detailRow.date).toLocaleDateString("en-AU", {
                                            weekday: "long", day: "numeric", month: "long", year: "numeric",
                                        })}
                                    </p>
                                </div>
                            </div>
                            <button
                                onClick={() => setDetailRow(null)}
                                className="p-2 rounded-lg hover:bg-[hsl(var(--muted))] transition-colors"
                            >
                                <X size={18} />
                            </button>
                        </div>

                        {/* Summary Cards */}
                        <div className="grid grid-cols-3 gap-3 px-6 py-4 border-b border-[hsl(var(--border))]">
                            <div className="flex flex-col items-center gap-1 p-3 rounded-xl bg-[hsl(var(--brand-light))]/30 border border-[hsl(var(--brand))]/10">
                                <Timer size={16} className="text-[hsl(var(--brand))]" />
                                <span className="text-[10px] uppercase font-bold text-[hsl(var(--muted-foreground))] tracking-wider">Worked</span>
                                <span className="text-lg font-black text-[hsl(var(--brand))] tabular-nums">{formatDuration(detailRow.total_hours)}</span>
                            </div>
                            <div className="flex flex-col items-center gap-1 p-3 rounded-xl bg-[hsl(var(--muted))]/30 border border-[hsl(var(--border))]">
                                <CalendarDays size={16} className="text-[hsl(var(--muted-foreground))]" />
                                <span className="text-[10px] uppercase font-bold text-[hsl(var(--muted-foreground))] tracking-wider">Rostered</span>
                                <span className="text-lg font-black text-[hsl(var(--foreground))] tabular-nums">{formatDuration(detailRow.rostered_minutes)}</span>
                            </div>
                            <div className="flex flex-col items-center gap-1 p-3 rounded-xl bg-amber-50 border border-amber-200/30">
                                <Coffee size={16} className="text-amber-600" />
                                <span className="text-[10px] uppercase font-bold text-amber-600 tracking-wider">Breaks</span>
                                <span className="text-lg font-black text-amber-700 tabular-nums">{formatDuration(detailRow.total_break_minutes)}</span>
                            </div>
                        </div>

                        {/* Sessions */}
                        <div className="flex-1 overflow-y-auto px-6 py-4 [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden">
                            {/* Scheduled Shift Info */}
                            {activeShift && (
                                <div className="mb-4 p-3.5 rounded-xl border border-[hsl(var(--brand))]/20 bg-[hsl(var(--brand-light))]/5 text-xs animate-in fade-in">
                                    <div className="flex items-start gap-2.5">
                                        <Clock size={14} className="text-[hsl(var(--brand))] shrink-0 mt-0.5" />
                                        <div className="min-w-0">
                                            <p className="font-semibold text-[hsl(var(--foreground))] mb-0.5">Scheduled Shift</p>
                                            <p className="text-[hsl(var(--muted-foreground))]">
                                                {formatTime(parseShiftTime(activeShift.start_time).toISOString(), businessTimezone)} – {formatTime(parseShiftTime(activeShift.end_time).toISOString(), businessTimezone)} ({(() => {
                                                    const start = parseShiftTime(activeShift.start_time);
                                                    const end = parseShiftTime(activeShift.end_time);
                                                    const diff = Math.max(0, (end.getTime() - start.getTime()) / (1000 * 60));
                                                    return formatDuration(diff);
                                                })()})
                                            </p>
                                        </div>
                                    </div>
                                </div>
                            )}
                            {detailRow.override_reason && (
                                <div className="mb-4 p-3.5 rounded-xl border border-amber-200/50 bg-amber-50/40 text-xs text-amber-800 animate-in fade-in">
                                    <div className="flex items-start gap-2">
                                        <AlertCircle size={14} className="text-amber-600 shrink-0 mt-0.5" />
                                        <div className="min-w-0">
                                            <p className="font-bold text-amber-900 mb-0.5">Manual Entry / Override Reason</p>
                                            <p className="italic">"{detailRow.override_reason}"</p>
                                        </div>
                                    </div>
                                </div>
                            )}

                            {detailRow.is_absent ? (
                                <div className="space-y-4 mb-4 animate-in fade-in">
                                    <div className="p-4 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] shadow-sm text-[hsl(var(--foreground))]">
                                        <div className="flex items-start gap-3">
                                            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-rose-500/10 text-rose-500 dark:text-rose-400 mt-0.5">
                                                <UserX size={16} />
                                            </div>
                                            <div className="space-y-1 min-w-0">
                                                <p className="font-semibold text-sm text-[hsl(var(--foreground))]">Absent from Rostered Shift</p>
                                                <p className="text-xs text-[hsl(var(--muted-foreground))] leading-relaxed">
                                                    Employee was scheduled for this shift but did not clock in or clock out. No attendance logs were captured by the system.
                                                </p>
                                            </div>
                                        </div>
                                        <div className="mt-4 pt-3 border-t border-[hsl(var(--border))] flex flex-wrap items-center justify-between gap-2">
                                            <span className="text-xs text-[hsl(var(--muted-foreground))] font-medium">Was the employee actually present?</span>
                                            <Button
                                                size="sm"
                                                onClick={() => {
                                                    const shift = detailRow.shift || activeShift;
                                                    setSelectedManualEntry({
                                                        employeeId: detailRow.employee_id,
                                                        date: detailRow.date,
                                                        inTime: shift?.start_time ? formatTime(shift.start_time, businessTimezone) : undefined,
                                                        outTime: shift?.end_time ? formatTime(shift.end_time, businessTimezone) : undefined,
                                                    });
                                                    setIsManualEntryModalOpen(true);
                                                }}
                                                className="bg-[hsl(var(--brand))] hover:bg-[hsl(var(--brand))]/90 text-white text-xs h-8 shadow-sm font-medium"
                                            >
                                                <Plus size={14} className="mr-1" />
                                                Record Manual Entry
                                            </Button>
                                        </div>
                                    </div>
                                </div>
                            ) : (
                                <>
                                    <p className="text-[10px] uppercase font-bold text-[hsl(var(--muted-foreground))] tracking-wider mb-3 flex items-center gap-1.5">
                                        <Layers size={12} />
                                        {detailRow.sessions.length} {detailRow.sessions.length === 1 ? "Session" : "Sessions"}
                                    </p>
                                    <div className="space-y-3">
                                        {detailRow.sessions.map((s, i) => {
                                            const isIncomplete = !s.clock_in || !s.clock_out;
                                            return (
                                                <div
                                                    key={i}
                                                    className={cn(
                                                        "flex flex-col gap-4 p-4 rounded-xl border transition-colors",
                                                        isIncomplete
                                                            ? "border-[hsl(var(--warning))]/30 bg-[hsl(var(--warning-light))]/10"
                                                            : "border-[hsl(var(--border))] bg-[hsl(var(--muted))]/30"
                                                    )}
                                                >
                                                    <div className="flex items-center gap-4">
                                                        {/* Session number */}
                                                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))] text-xs font-bold">
                                                            {i + 1}
                                                        </div>

                                                        {/* Times */}
                                                        <div className="flex-1 grid grid-cols-3 gap-2 text-sm">
                                                            <div>
                                                                <p className="text-[10px] uppercase tracking-wider text-[hsl(var(--muted-foreground))] font-medium">
                                                                    In
                                                                </p>
                                                                <p className="font-semibold flex items-center gap-1">
                                                                    <ArrowDownCircle
                                                                        size={12}
                                                                        className={cn(
                                                                            s.clock_in
                                                                                ? "text-[hsl(var(--success))]"
                                                                                : "text-[hsl(var(--muted-foreground))]/40"
                                                                        )}
                                                                    />
                                                                    {formatTime(s.clock_in, businessTimezone)}
                                                                </p>
                                                            </div>
                                                            <div>
                                                                <p className="text-[10px] uppercase tracking-wider text-[hsl(var(--muted-foreground))] font-medium">
                                                                    Out
                                                                </p>
                                                                <div className="flex items-center gap-1">
                                                                    <ArrowUpCircle
                                                                        size={12}
                                                                        className={cn(
                                                                            s.clock_out
                                                                                ? "text-[hsl(var(--warning))]"
                                                                                : "text-[hsl(var(--muted-foreground))]/40"
                                                                        )}
                                                                    />
                                                                    <span className="font-semibold text-sm">
                                                                        {formatTime(s.clock_out, businessTimezone)}
                                                                    </span>
                                                                </div>
                                                            </div>
                                                            <div>
                                                                <p className="text-[10px] uppercase tracking-wider text-[hsl(var(--muted-foreground))] font-medium">
                                                                    Duration
                                                                </p>
                                                                <p className="font-semibold tabular-nums">
                                                                    {s.duration_minutes != null
                                                                        ? formatDuration(s.duration_minutes)
                                                                        : "—"}
                                                                </p>
                                                            </div>
                                                        </div>

                                                        {/* Edit Button - Mobile Only */}
                                                        <button
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                // Pass only logs for this specific session
                                                                setEditingLog({
                                                                    ...s.raw_logs[0],
                                                                    all_logs: s.raw_logs,
                                                                    Employee: detailRow.Employee
                                                                });
                                                                setIsEditModalOpen(true);
                                                            }}
                                                            className="flex sm:hidden h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[hsl(var(--warning-light))]/50 text-[hsl(var(--warning-foreground))] hover:bg-[hsl(var(--warning))] hover:text-white transition-all shadow-sm"
                                                            title="Edit this session"
                                                        >
                                                            <Edit2 size={14} />
                                                        </button>
                                                    </div>

                                                    {/* Breaks Section */}
                                                    {s.breaks && s.breaks.length > 0 && (
                                                        <div className="mt-2 pt-3 border-t border-[hsl(var(--border))]/50">
                                                            <p className="text-[10px] uppercase tracking-wider text-[hsl(var(--muted-foreground))] font-bold mb-2 flex items-center gap-1.5">
                                                                <Coffee size={12} className="text-[hsl(var(--brand))]" />
                                                                Breaks ({s.breaks.length / 2 | 0})
                                                            </p>
                                                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2">
                                                                {(() => {
                                                                    const pairs = [];
                                                                    for (let b = 0; b < s.breaks.length; b++) {
                                                                        if (s.breaks[b].event_type === 'BREAK_START') {
                                                                            const end = s.breaks.find((bx: any, idx: number) => idx > b && bx.event_type === 'BREAK_END');
                                                                            pairs.push({ start: s.breaks[b], end });
                                                                        }
                                                                    }
                                                                    return pairs.map((pair, idx) => (
                                                                        <div key={idx} className="flex items-center justify-between text-xs bg-[hsl(var(--background))] px-2.5 py-1.5 rounded-lg border border-[hsl(var(--border))]/50">
                                                                            <div className="flex items-center gap-3">
                                                                                <span className="text-[hsl(var(--muted-foreground))] font-medium">#{idx + 1}</span>
                                                                                <div className="flex items-center gap-2">
                                                                                    <span className="font-semibold text-[hsl(var(--foreground))]">{formatTime(pair.start.timestamp, businessTimezone)}</span>
                                                                                    <ArrowRight size={10} className="text-[hsl(var(--muted-foreground))]" />
                                                                                    <span className="font-semibold text-[hsl(var(--foreground))]">{pair.end ? formatTime(pair.end.timestamp, businessTimezone) : '—'}</span>
                                                                                </div>
                                                                            </div>
                                                                            {pair.start && (
                                                                                <button
                                                                                    onClick={(e) => {
                                                                                        e.stopPropagation();
                                                                                        setEditingLog({ ...pair.start, Employee: detailRow.Employee });
                                                                                        setIsEditModalOpen(true);
                                                                                    }}
                                                                                    className="p-1 rounded hover:bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--brand))]"
                                                                                >
                                                                                    <Edit2 size={10} />
                                                                                </button>
                                                                            )}
                                                                        </div>
                                                                    ));
                                                                })()}
                                                            </div>
                                                        </div>
                                                    )}
                                                </div>
                                            );
                                        })}
                                    </div>
                                </>
                            )}

                            {/* Manual Entry / Override History Section (Owner Only) */}
                            {detailRow.is_manual && user?.role === 'owner' && (
                                <div className="mt-6 pt-6 border-t border-[hsl(var(--border))]">
                                    <p className="text-[10px] uppercase font-bold text-[hsl(var(--muted-foreground))] tracking-wider mb-3 flex items-center gap-1.5">
                                        <AlertCircle size={12} className="text-amber-500" />
                                        Manual Audit History (Owner Only)
                                    </p>
                                    <div className="space-y-3">
                                        {detailRow.raw_logs
                                            .filter((log: any) => log.override_by)
                                            .map((log: any, idx: number) => {
                                                const overrideDate = new Date(log.created_at);
                                                const formattedOverrideTime = isNaN(overrideDate.getTime())
                                                    ? "Unknown"
                                                    : new Intl.DateTimeFormat("en-AU", {
                                                        day: "2-digit",
                                                        month: "2-digit",
                                                        year: "numeric",
                                                        hour: "2-digit",
                                                        minute: "2-digit",
                                                        hour12: false,
                                                        timeZone: businessTimezone
                                                    }).format(overrideDate);

                                                const logTime = new Date(log.timestamp);
                                                const formattedLogTime = isNaN(logTime.getTime())
                                                    ? "Unknown"
                                                    : new Intl.DateTimeFormat("en-AU", {
                                                        hour: "2-digit",
                                                        minute: "2-digit",
                                                        hour12: false,
                                                        timeZone: businessTimezone
                                                    }).format(logTime);

                                                return (
                                                    <div key={idx} className="p-3.5 rounded-xl border border-amber-200/40 bg-amber-50/20 text-xs space-y-2">
                                                        <div className="flex items-center justify-between font-bold text-[hsl(var(--foreground))]">
                                                            <span className="text-[10px] uppercase bg-amber-100 text-amber-800 px-1.5 py-0.5 rounded">
                                                                {log.event_type.replace('_', ' ')}
                                                            </span>
                                                            <span className="text-amber-600">
                                                                Set to {formattedLogTime}
                                                            </span>
                                                        </div>
                                                        <div className="grid grid-cols-2 gap-2 text-[11px] text-[hsl(var(--muted-foreground))] pt-1 border-t border-dashed border-[hsl(var(--border))]">
                                                            <div>
                                                                <span className="font-semibold text-[hsl(var(--foreground))]">Submitted At:</span>
                                                                <p className="mt-0.5">{formattedOverrideTime}</p>
                                                            </div>
                                                            <div>
                                                                <span className="font-semibold text-[hsl(var(--foreground))]">Submitted By:</span>
                                                                <p className="mt-0.5 font-bold text-amber-900">
                                                                    {log.override_user
                                                                        ? `${log.override_user.first_name} ${log.override_user.last_name} (${log.override_user.role ? log.override_user.role.charAt(0).toUpperCase() + log.override_user.role.slice(1) : 'User'})`
                                                                        : "Unknown"}
                                                                </p>
                                                            </div>
                                                        </div>
                                                        <div className="pt-1.5">
                                                            <span className="font-semibold text-[hsl(var(--foreground))] text-[11px]">Reason:</span>
                                                            <p className="italic text-slate-600 mt-0.5">"{log.override_reason || "No reason provided"}"</p>
                                                        </div>
                                                    </div>
                                                );
                                            })}
                                    </div>
                                </div>
                            )}

                            {/* Checklist Section */}
                            <div className="mt-6 pt-6 border-t border-[hsl(var(--border))]">
                                <p className="text-[10px] uppercase font-bold text-[hsl(var(--muted-foreground))] tracking-wider mb-3 flex items-center gap-1.5">
                                    <ClipboardList size={12} />
                                    Shift Checklist
                                </p>

                                {!activeShift ? (
                                    <div className="p-4 rounded-xl bg-[hsl(var(--muted))]/20 border border-[hsl(var(--border))]/50 text-center text-xs text-[hsl(var(--muted-foreground))] font-medium">
                                        No scheduled shift found on this date.
                                    </div>
                                ) : isLoadingChecklist ? (
                                    <div className="space-y-2">
                                        <div className="h-10 bg-[hsl(var(--muted))]/30 animate-pulse rounded-xl" />
                                        <div className="h-10 bg-[hsl(var(--muted))]/30 animate-pulse rounded-xl" />
                                    </div>
                                ) : !checklistItems || checklistItems.length === 0 ? (
                                    <div className="p-4 rounded-xl bg-[hsl(var(--muted))]/20 border border-[hsl(var(--border))]/50 text-center text-xs text-[hsl(var(--muted-foreground))] font-medium">
                                        No checklist tasks assigned to this shift.
                                    </div>
                                ) : (
                                    <div className="space-y-3">
                                        {/* Progress Bar */}
                                        {(() => {
                                            const total = checklistItems.length;
                                            const completed = checklistItems.filter((item: any) => item.status === 'done').length;
                                            const percent = total > 0 ? Math.round((completed / total) * 100) : 0;
                                            return (
                                                <div className="p-4 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--muted))]/10 space-y-2">
                                                    <div className="flex justify-between items-center text-xs font-bold text-[hsl(var(--foreground))]">
                                                        <span>Task Completion</span>
                                                        <span>{completed}/{total} Tasks ({percent}%)</span>
                                                    </div>
                                                    <div className="h-2 w-full bg-[hsl(var(--border))] rounded-full overflow-hidden">
                                                        <div
                                                            className="h-full bg-[hsl(var(--brand))] rounded-full transition-all duration-500 ease-out"
                                                            style={{ width: `${percent}%` }}
                                                        />
                                                    </div>
                                                </div>
                                            );
                                        })()}

                                        {/* Tasks List grouped by template, collapsible, and scrollable */}
                                        <div className="max-h-87.5 overflow-y-auto pr-1.5 space-y-3">
                                            {groupedChecklist.map((group) => {
                                                const isCollapsed = collapsedGroups[group.id] === true;
                                                return (
                                                    <div key={group.id} className="border border-[hsl(var(--border))] rounded-xl overflow-hidden bg-[hsl(var(--card))]">
                                                        {/* Header */}
                                                        <button
                                                            type="button"
                                                            onClick={() => setCollapsedGroups(prev => ({ ...prev, [group.id]: !prev[group.id] }))}
                                                            className="w-full flex items-center justify-between px-3 py-2.5 bg-[hsl(var(--muted))]/10 hover:bg-[hsl(var(--muted))]/20 transition-colors text-left focus:outline-none"
                                                        >
                                                            <div className="flex items-center gap-2">
                                                                <span className="text-xs font-bold text-[hsl(var(--foreground))] uppercase tracking-wider">
                                                                    {group.name}
                                                                </span>
                                                                <span className="bg-[hsl(var(--muted))]/50 text-[hsl(var(--muted-foreground))] text-[10px] font-bold px-1.5 py-0.5 rounded-full">
                                                                    {group.items.length}
                                                                </span>
                                                            </div>
                                                            {isCollapsed ? <ChevronDown size={14} className="text-[hsl(var(--muted-foreground))]" /> : <ChevronUp size={14} className="text-[hsl(var(--muted-foreground))]" />}
                                                        </button>

                                                        {/* Collapsible Content */}
                                                        {!isCollapsed && (
                                                            <div className="p-3 space-y-2 border-t border-[hsl(var(--border))]">
                                                                {group.items.map((item: any) => {
                                                                    const isDone = item.status === 'done';
                                                                    const isNotDone = item.status === 'not_done';
                                                                    const isNa = item.status === 'not_applicable';
                                                                    const isPending = item.status === 'pending';

                                                                    return (
                                                                        <div
                                                                            key={item.checklist_item_id}
                                                                            className={cn(
                                                                                "flex flex-col gap-2 p-3 rounded-lg border text-xs transition-colors",
                                                                                isDone
                                                                                    ? "border-[hsl(var(--success))]/25 bg-[hsl(var(--success-light))]/5"
                                                                                    : "border-[hsl(var(--border))] bg-[hsl(var(--muted))]/20",
                                                                                item.item_type === 'sales_entry' && SALES_ENTRY_ROW_CLASS
                                                                            )}
                                                                        >
                                                                            <div className="flex items-start justify-between gap-3">
                                                                                <div className="flex flex-1 flex-col gap-1 min-w-0">
                                                                                    <div className="flex items-center gap-1.5 flex-wrap">
                                                                                        <span className={cn(
                                                                                            "font-semibold text-[hsl(var(--foreground))]",
                                                                                            isDone && "line-through opacity-70"
                                                                                        )}>
                                                                                            {item.task_text}
                                                                                        </span>
                                                                                        {item.item_type === 'sales_entry' && <SalesEntryChip />}
                                                                                        {item.is_required && (
                                                                                            <span className="text-[9px] uppercase font-black tracking-wider text-[hsl(var(--danger))] bg-[hsl(var(--danger-light))]/30 px-1.5 py-0.5 rounded">
                                                                                                Required
                                                                                            </span>
                                                                                        )}
                                                                                        {item.proof_image_required && (
                                                                                            <span className="text-[9px] uppercase font-black tracking-wider text-rose-600 bg-rose-50 border border-rose-200 px-1.5 py-0.5 rounded">
                                                                                                Photo Required
                                                                                            </span>
                                                                                        )}
                                                                                    </div>
                                                                                    {item.instructions && (() => {
                                                                                        const display = item.instructions.replace(/\s*\[category_id:[^\]]+\]\s*/gi, '').trim();
                                                                                        return display ? (
                                                                                            <p className="text-[10px] text-[hsl(var(--muted-foreground))]">
                                                                                                {display}
                                                                                            </p>
                                                                                        ) : null;
                                                                                    })()}

                                                                                    {/* Proof Image in Attendance Drawer */}
                                                                                    {item.proof_image_url && (
                                                                                        <div className="mt-2.5">
                                                                                            <div className="flex flex-wrap gap-2">
                                                                                                {item.proof_image_url.split(',').map((url: string, index: number) => (
                                                                                                    <div key={index} className="shrink-0 border border-slate-200 rounded-lg overflow-hidden w-11 h-11 bg-slate-50 shadow-sm hover:scale-105 transition-transform">
                                                                                                        <img
                                                                                                            src={url}
                                                                                                            alt={`proof-${index}`}
                                                                                                            className="w-full h-full object-cover cursor-zoom-in"
                                                                                                            onClick={(e) => {
                                                                                                                e.stopPropagation();
                                                                                                                setActiveImageUrl(url);
                                                                                                            }}
                                                                                                        />
                                                                                                    </div>
                                                                                                ))}
                                                                                            </div>
                                                                                            {(() => {
                                                                                                const uploadTime = item.completed_at || item.updated_at;
                                                                                                if (!uploadTime) return null;
                                                                                                const completedDate = new Date(uploadTime);
                                                                                                const now = new Date();
                                                                                                const diffTime = Math.max(0, now.getTime() - completedDate.getTime());
                                                                                                const diffDays = Math.floor(diffTime / (1000 * 60 * 60 * 24));
                                                                                                const remainingDays = Math.max(0, 30 - diffDays);

                                                                                                return (
                                                                                                    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[9px] text-slate-550 font-bold">
                                                                                                        <span className="text-slate-500">
                                                                                                            Uploaded: {diffDays === 0 ? "today" : `${diffDays} ${diffDays === 1 ? "day" : "days"} ago`}
                                                                                                        </span>
                                                                                                        <span className="text-slate-300 font-normal">•</span>
                                                                                                        <span className={remainingDays <= 3 ? "text-rose-500 font-bold" : "text-amber-600 font-bold"}>
                                                                                                            Auto-deletes in: {remainingDays === 0 ? "today" : `${remainingDays} ${remainingDays === 1 ? "day" : "days"}`}
                                                                                                        </span>
                                                                                                    </div>
                                                                                                );
                                                                                            })()}
                                                                                        </div>
                                                                                    )}
                                                                                </div>

                                                                                {/* Status Badge */}
                                                                                <div className="shrink-0">
                                                                                    {isDone && (
                                                                                        <span className="flex items-center gap-1 text-[10px] font-bold text-[hsl(var(--success))] bg-[hsl(var(--success-light))]/25 px-2 py-0.5 rounded-lg border border-[hsl(var(--success))]/15">
                                                                                            <CheckCircle2 size={10} />
                                                                                            Done
                                                                                        </span>
                                                                                    )}
                                                                                    {isNotDone && (
                                                                                        <span className="flex items-center gap-1 text-[10px] font-bold text-[hsl(var(--danger))] bg-[hsl(var(--danger-light))]/20 px-2 py-0.5 rounded-lg border border-[hsl(var(--danger))]/10">
                                                                                            <XCircle size={10} />
                                                                                            Not Done
                                                                                        </span>
                                                                                    )}
                                                                                    {isNa && (
                                                                                        <span className="flex items-center gap-1 text-[10px] font-bold text-[hsl(var(--muted-foreground))] bg-[hsl(var(--muted))]/50 px-2 py-0.5 rounded-lg border border-[hsl(var(--border))]">
                                                                                            <MinusCircle size={10} />
                                                                                            N/A
                                                                                        </span>
                                                                                    )}
                                                                                    {isPending && (
                                                                                        <span className="flex items-center gap-1 text-[10px] font-bold text-amber-600 bg-amber-50 px-2 py-0.5 rounded-lg border border-amber-200">
                                                                                            <Clock size={10} className="text-amber-500" />
                                                                                            Pending
                                                                                        </span>
                                                                                    )}
                                                                                </div>
                                                                            </div>

                                                                            {/* Sales Entry: full width under the task, not squeezed beside the status */}
                                                                            {item.item_type === 'sales_entry' && (
                                                                                <SalesEntryCompact
                                                                                    shiftId={item.shift_id}
                                                                                    itemId={item.checklist_item_id}
                                                                                    onOpenImage={setActiveImageUrl}
                                                                                />
                                                                            )}

                                                                            {/* Ordering task: what was sent, with View details */}
                                                                            {isOrderTaskItem(item) && (!isNa || !!findOrderReportForTask(shiftOrderReports, item)) && (
                                                                                <OrderTaskCompact
                                                                                    report={findOrderReportForTask(shiftOrderReports, item)}
                                                                                    isLoading={isLoadingOrderReports}
                                                                                    isError={isOrderReportsError}
                                                                                    onView={(r) => setViewingOrder({ report: r, kind: "Task order" })}
                                                                                    badge="Task order"
                                                                                />
                                                                            )}

                                                                            {/* Compliance task: the submitted log, with View details */}
                                                                            {item.item_type === 'compliance_log' && (!isNa || !!complianceLogForTask(item)) && (
                                                                                <ComplianceLogCompact
                                                                                    report={complianceLogForTask(item)}
                                                                                    isLoading={isLoadingComplianceLogs}
                                                                                    isError={isComplianceLogsError}
                                                                                    onView={setViewingComplianceLog}
                                                                                />
                                                                            )}

                                                                            {/* Audit Reason Callout */}
                                                                            {item.reason && (
                                                                                <div className="flex items-start gap-1.5 p-2 rounded-lg bg-orange-500/5 border border-orange-500/10 text-[11px] text-orange-800 mt-1">
                                                                                    <AlertCircle size={13} className="text-orange-600 shrink-0 mt-0.5" />
                                                                                    <div className="min-w-0">
                                                                                        <span className="font-semibold text-orange-950">Reason: </span>
                                                                                        <span className="italic">"{item.reason}"</span>
                                                                                    </div>
                                                                                </div>
                                                                            )}
                                                                        </div>
                                                                    );
                                                                })}
                                                            </div>
                                                        )}
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    </div>
                                )}

                                {/* Task orders that no task row could be linked to (e.g. the task was
                                    removed after the order). Still shift-task orders, so they stay in
                                    the Shift Checklist, never under "Manually ordered". */}
                                {activeShift && unlinkedTaskOrders.length > 0 && (
                                    <div className="mt-3 space-y-2">
                                        {unlinkedTaskOrders.map((r) => (
                                            <OrderTaskCompact
                                                key={r.id}
                                                report={r}
                                                onView={(rep) => setViewingOrder({ report: rep, kind: "Task order" })}
                                                title={`${r.categoryName} order`}
                                                badge="Task order"
                                                className="mt-0"
                                            />
                                        ))}
                                    </div>
                                )}

                                {/* Manually ordered: only when the employee placed a manual order
                                    (a category that was not a task on their shift). Hidden otherwise. */}
                                {activeShift && manualOrderReports.length > 0 && (
                                    <div className="mt-6 pt-6 border-t border-[hsl(var(--border))]">
                                        <p className="text-[10px] uppercase font-bold text-[hsl(var(--muted-foreground))] tracking-wider flex items-center gap-1.5">
                                            <PackageCheck size={12} />
                                            Manually ordered
                                            <span className="bg-[hsl(var(--muted))]/50 text-[hsl(var(--muted-foreground))] text-[10px] font-bold px-1.5 py-0.5 rounded-full normal-case tracking-normal">
                                                {manualOrderReports.length}
                                            </span>
                                        </p>
                                        <p className="mt-1 text-[11px] text-[hsl(var(--muted-foreground))]">
                                            Orders the employee placed by hand, not from a shift checklist task.
                                        </p>
                                        <div className="mt-2 space-y-2">
                                            {manualOrderReports.map((r) => (
                                                <OrderTaskCompact
                                                    key={r.id}
                                                    report={r}
                                                    onView={(rep) => setViewingOrder({ report: rep, kind: "Manual order" })}
                                                    title={`${r.categoryName} order`}
                                                    badge="Manual order"
                                                    className="mt-0"
                                                />
                                            ))}
                                        </div>
                                    </div>
                                )}

                                {/* Compliance logs on this shift that no task covers (entered by hand,
                                    or filled in from the app). Hidden when there are none. Sales
                                    entries are always made through a Sales Entry task. */}
                                {activeShift && unmatchedComplianceLogs.length > 0 && (
                                    <div className="mt-6 pt-6 border-t border-[hsl(var(--border))]">
                                        <p className="text-[10px] uppercase font-bold text-[hsl(var(--muted-foreground))] tracking-wider flex items-center gap-1.5">
                                            <Layers size={12} />
                                            Compliance logs without a task
                                            <span className="bg-[hsl(var(--muted))]/50 text-[hsl(var(--muted-foreground))] text-[10px] font-bold px-1.5 py-0.5 rounded-full normal-case tracking-normal">
                                                {unmatchedComplianceLogs.length}
                                            </span>
                                        </p>
                                        <div className="mt-2 space-y-2">
                                            {unmatchedComplianceLogs.map((log: any) => (
                                                <ComplianceLogCompact
                                                    key={log.submission_id}
                                                    report={log}
                                                    onView={setViewingComplianceLog}
                                                    title={log.template?.name || "Compliance log"}
                                                    badge={log.is_manual ? "Manual entry" : "From the app"}
                                                    className="mt-0"
                                                />
                                            ))}
                                        </div>
                                    </div>
                                )}
                            </div>
                        </div>

                        {/* Footer */}
                        <div className="flex items-center justify-between px-6 pt-4 pb-10 sm:pb-4 border-t border-[hsl(var(--border))] bg-[hsl(var(--muted))]/20">
                            <div className="flex items-center gap-2 text-sm text-[hsl(var(--muted-foreground))]">
                                {detailRow.is_manual && <StatusBadge status="manual" label="Manual Entry" />}
                            </div>
                            <button
                                onClick={() => {
                                    setEditingLog({ ...detailRow.raw_logs[0], all_logs: detailRow.raw_logs, Employee: detailRow.Employee });
                                    setIsEditModalOpen(true);
                                }}
                                className="flex items-center gap-1.5 text-xs font-bold text-[hsl(var(--brand))] bg-[hsl(var(--brand-light))] hover:bg-[hsl(var(--brand))]/15 px-4 py-3 rounded-xl transition-colors shadow-sm"
                            >
                                <Edit2 size={14} /> Edit Session
                            </button>
                        </div>
                    </div>
                </>
            )}

            {/* ── Manual Entry Modal ── */}
            <ManualEntryModal
                isOpen={isManualEntryModalOpen}
                onClose={() => {
                    setIsManualEntryModalOpen(false);
                    setSelectedManualEntry(null);
                }}
                employees={employees.map((e: any) => ({
                    employee_id: e.employee_id,
                    first_name: e.first_name,
                    last_name: e.last_name,
                }))}
                fromDate={fromDate}
                toDate={toDate}
                defaultEmployeeId={selectedManualEntry?.employeeId}
                defaultDate={selectedManualEntry?.date}
                defaultInTime={selectedManualEntry?.inTime}
                defaultOutTime={selectedManualEntry?.outTime}
            />

            {/* ── Edit Entry Modal ── */}
            {editingLog && (
                <EditAttendanceModal
                    isOpen={isEditModalOpen}
                    onClose={() => {
                        setIsEditModalOpen(false);
                        setEditingLog(null);
                        // Also close detail row to refresh the view
                        setDetailRow(null);
                    }}
                    log={editingLog}
                    role="owner"
                />
            )}

            <OrderReportDetailDialog report={viewingOrder?.report ?? null} kindLabel={viewingOrder?.kind} onClose={() => setViewingOrder(null)} />
            <ComplianceReportDetailDialog report={viewingComplianceLog} onClose={() => setViewingComplianceLog(null)} />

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
        </DashboardLayout>
    );
}
