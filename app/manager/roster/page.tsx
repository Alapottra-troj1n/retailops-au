"use client";

import React, { useState, useMemo, useCallback, useRef } from "react";
import { NewFeatureBadge, SalesEntryChip, SALES_ENTRY_ROW_CLASS } from "@/components/sales-entry/sales-entry-badges";
import { isNewFeature } from "@/lib/new-features";
import { withLateReason } from "@/components/shifts/late-reason-prompt";
import { SALES_ENTRY_DEFAULT_INSTRUCTIONS, SALES_ENTRY_DEFAULT_TEXT } from "@/lib/sales-entry";
import { SalesEntryCompact } from "@/components/sales-entry/sales-entry-compact";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { DashboardLayout } from "@/components/layout";
import { Button } from "@/components/ui/button";
import Link from "next/link";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
    Dialog, DialogContent, DialogBody, DialogHeader, DialogDescription, DialogFooter,
    DialogTitle, sheetHeaderClass
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Switch } from "@/components/ui/switch";
import { useSearchParams } from "next/navigation";
import { apiGet, apiPost, apiPut, apiPatch, apiDelete } from "@/lib/api-client";
import { getShiftTypeFromTime, calculateShiftDuration, formatDurationHours, describeTaskSync } from "@/lib/shift-utils";
import { TaskCompletedBy } from "@/components/shifts/task-completed-by";
import { EmployeeSearchPicker } from "@/components/roster/employee-search-picker";
import { ShiftSelectionBar } from "@/components/roster/shift-selection-bar";
import { CopySelectedDialog } from "@/components/roster/copy-selected-dialog";
import { BulkDeleteDialog } from "@/components/roster/bulk-delete-dialog";
import { BulkPublishDialog } from "@/components/roster/bulk-publish-dialog";
import { useApprovedLeave, LeaveCellMarker, leaveBlockMessage } from "@/components/roster/leave-marker";
import { ShiftConflictDialog, isConflictResponse, type ShiftConflict } from "@/components/roster/shift-conflict-dialog";
import { PastShiftCorrectionDialog, PastShiftNotice, usePastShiftCorrectionPolicy, type PastShiftCorrectionTarget } from "@/components/roster/past-shift-correction-dialog";
import { RosterConfirmDialog, type RosterConfirmRequest } from "@/components/roster/roster-confirm-dialog";
import { usePublicHolidays, HolidayMarker } from "@/components/roster/holiday-marker";
import { setShiftDragData, getShiftDragId, isCopyDrop } from "@/lib/shift-dnd";
import { businessNow, businessToday, buildShiftTimes, hasShiftEnded, localDateOf, moveShiftToDate, normalizeLocalTimestamp } from "@/lib/business-time";
import { useBusinessTimezone } from "@/lib/timezone-context";
import {
    type RosterPeriod, rosterDateKeys, toLocalDate, dateKeyOfLocalDate, offsetForDate, fortnightAnchor, periodOptions as buildPeriodOptions,
    weekBounds, copyPeriodPayload, normalizeCopyResult, refusedShifts, describeRefused, shiftHours, isOvernightTimes, isOvernightShift, defaultNewShiftTimes,
    isOutsideAvailableHours, canMoveShift, rostersOverlapping, singleRosterForRange, timeOfDay,
    normRole, roleOptionLabel, employeeRoleLabel, employeeName, employeeInitials,
} from "@/lib/roster-view";
import { describeSkipReasons } from "@/lib/roster-rules";
import { useEffect } from "react";
import { toast } from "sonner";
import { showErrorToast } from "@/components/ui/error-toast";
import { useConfirm } from "@/components/ui/use-confirm";
import { FormRunner } from "@/components/compliance/form-runner";
import { OrderReportDetailDialog, findOrderReportForTask, isOrderTaskItem, type OrderReportRow } from "@/components/order-guide/order-report-detail-dialog";
import { ShiftOrdersPanel } from "@/components/order-guide/shift-orders-panel";
import { Plus, ChevronLeft, ChevronRight, Clock, Trash2, CheckCircle2, FileText, RefreshCcw, Copy, Bell, CalendarDays, Search, Filter, ChevronsLeft, ChevronsRight, GripVertical, MoreHorizontal, Users, ChevronDown, ArrowUpDown, Settings2, ChevronUp, Info, X, ClipboardList, Check, AlertTriangle, RefreshCw, Receipt } from "lucide-react";
import { Reorder, AnimatePresence, motion } from "framer-motion";
import { cn } from "@/lib/utils";
import { useIsMobile } from "@/hooks/use-mobile";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useModulePermissions } from "@/hooks/use-permissions";
import {
    Popover, PopoverTrigger, PopoverContent
} from "@/components/ui/popover";
import {
    DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator
} from "@/components/ui/dropdown-menu";
import {
    format, addMonths, subMonths, startOfMonth, endOfMonth,
    startOfWeek, endOfWeek, eachDayOfInterval, isSameMonth,
    isSameDay, addDays, differenceInWeeks, differenceInDays
} from "date-fns";

const TIME_OPTIONS = [
    "00:00", "00:15", "00:30", "00:45",
    "01:00", "01:15", "01:30", "01:45",
    "02:00", "02:15", "02:30", "02:45",
    "03:00", "03:15", "03:30", "03:45",
    "04:00", "04:15", "04:30", "04:45",
    "05:00", "05:15", "05:30", "05:45",
    "06:00", "06:15", "06:30", "06:45",
    "07:00", "07:15", "07:30", "07:45",
    "08:00", "08:15", "08:30", "08:45",
    "09:00", "09:15", "09:30", "09:45",
    "10:00", "10:15", "10:30", "10:45",
    "11:00", "11:15", "11:30", "11:45",
    "12:00", "12:15", "12:30", "12:45",
    "13:00", "13:15", "13:30", "13:45",
    "14:00", "14:15", "14:30", "14:45",
    "15:00", "15:15", "15:30", "15:45",
    "16:00", "16:15", "16:30", "16:45",
    "17:00", "17:15", "17:30", "17:45",
    "18:00", "18:15", "18:30", "18:45",
    "19:00", "19:15", "19:30", "19:45",
    "20:00", "20:15", "20:30", "20:45",
    "21:00", "21:15", "21:30", "21:45",
    "22:00", "22:15", "22:30", "22:45",
    "23:00", "23:15", "23:30", "23:45"
];

/** Pseudo-row id for shifts nobody holds (the API returns employee_id null). */
const OPEN_ROW_ID = "unassigned";

/** Lower-case with runs of whitespace collapsed, for search matching. */
const normText = (v: string) => v.replace(/\s+/g, " ").trim().toLowerCase();

/** The grid row a shift sits in. */
const rowIdOf = (s: { employee_id?: string | null }) => s.employee_id || OPEN_ROW_ID;

/** A grid row: an employee, or the "Open shifts" / inactive-staff pseudo rows (9.1). */
interface GridRow {
    employee_id: string;
    first_name?: string | null;
    last_name?: string | null;
    role?: string | null;
    role_title?: string | null;
    __open?: boolean;
    __inactive?: boolean;
}

interface RosterLike { roster_id: string; start_date: string; end_date: string; status?: string | null }

type ShiftTimesLike = { start_time?: string | null; end_time?: string | null };

/** The body a create/edit/move sends, kept for a "Continue anyway" retry. */
type ShiftPayload = Record<string, unknown> & { employee_id?: string | null; __move?: boolean };

/**
 * A date key from a stored date/timestamp string, or from a local Date that
 * was built from a date key (roster days, calendar picks). Every "which day"
 * question on this page is a date key on the business's calendar; see
 * lib/roster-view.ts.
 */
function formatDate(d: Date | string) {
    if (!d) return "";
    if (typeof d === "string") {
        const match = d.match(/^\d{4}-\d{2}-\d{2}/);
        if (match) return match[0];
    }
    const dateObj = d instanceof Date ? d : new Date(d);
    if (isNaN(dateObj.getTime())) return "";
    return `${dateObj.getFullYear()}-${String(dateObj.getMonth() + 1).padStart(2, "0")}-${String(dateObj.getDate()).padStart(2, "0")}`;
}

/* Role labels (roleOptionLabel, employeeRoleLabel) live in lib/roster-view.ts,
   shared with the owner roster and the employee picker. */

const CATEGORIES = [
    { id: 'morning', label: '☀️ Morning' },
    { id: 'afternoon', label: '⛅ Afternoon' },
    { id: 'closing', label: '🔒 Closing' },
    { id: 'delivery', label: '📦 Delivery' },
    { id: 'ordering', label: '📝 Ordering' },
    { id: 'manager', label: '💼 Manager' },
    { id: 'daily', label: '📅 Daily' },
    { id: 'other', label: '🔧 Other' },
];

const getDayName = (dateStr: string) => {
    if (!dateStr) return "";
    const parts = dateStr.split('-');
    if (parts.length !== 3) return "";
    const date = new Date(parseInt(parts[0]), parseInt(parts[1]) - 1, parseInt(parts[2]));
    const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
    return days[date.getDay()];
};

export default function ManagerRosterPage() {
    const [confirm, confirmDialog] = useConfirm();
    const queryClient = useQueryClient();
    const searchParams = useSearchParams();
    const [activeDialogTab, setActiveDialogTab] = useState("details");
    const [highlightedItemId, setHighlightedItemId] = useState<string | null>(null);
    const [offset, setOffset] = useState(0);
    const [isSavingDraft, setIsSavingDraft] = useState(false);
    const [isSavingPublish, setIsSavingPublish] = useState(false);
    const [isSavingUpdate, setIsSavingUpdate] = useState(false);
    const [rosterPeriod, setRosterPeriod] = useState<RosterPeriod>("weekly");
    const [addShiftOpen, setAddShiftOpen] = useState(false);
    const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
    const [selectedDate, setSelectedDate] = useState("");
    const [editingShiftId, setEditingShiftId] = useState<string | null>(null);
    const [localChecklist, setLocalChecklist] = useState<any[]>([]);
    const [isChecklistDirty, setIsChecklistDirty] = useState(false);

    // Auto-open shift checklist editor if query parameters are present
    useEffect(() => {
        const shiftId = searchParams.get('shift_id');
        const openChecklist = searchParams.get('open_checklist');
        const itemId = searchParams.get('item_id');

        if (shiftId && openChecklist === 'true') {
            setEditingShiftId(shiftId);
            setAddShiftOpen(true);
            setActiveDialogTab("checklist");
            if (itemId) {
                setHighlightedItemId(itemId);
            }
        }
    }, [searchParams]);
    const [duplicateOpen, setDuplicateOpen] = useState(false);
    const [sourceOffset, setSourceOffset] = useState(0);
    const [targetOffset, setTargetOffset] = useState(1);
    // Overlap "Continue anyway?" — the manager page used to ignore the API's
    // {status:'conflict'} reply, toast "Shift created" and lose the shift (7.1).
    const [conflictOpen, setConflictOpen] = useState(false);
    const [conflictData, setConflictData] = useState<ShiftConflict | null>(null);
    const [pendingForcePayload, setPendingForcePayload] = useState<ShiftPayload | null>(null);
    const [isConflictEditing, setIsConflictEditing] = useState(false);
    // "Are you sure?" for warnings that are not refusals (outside available hours).
    const [confirmRequest, setConfirmRequest] = useState<RosterConfirmRequest | null>(null);

    // Mobile specific state
    const isMobile = useIsMobile();
    const [selectedDayIndex, setSelectedDayIndex] = useState(0);
    const [isCalendarExpanded, setIsCalendarExpanded] = useState(false);
    const [viewDate, setViewDate] = useState(new Date());

    // The desktop toolbar header. (Its measured height fed the old in-place
    // mobile day view, which could never render — the phone returns its own
    // view early — so that measurement is gone.)
    const mobileHeaderRef = useRef<HTMLDivElement>(null);

    // "Today", "past", "started" and "ended" are all on the BUSINESS's clock:
    // shift times are its wall-clock time, not the viewer's (ROSTER_AUDIT.md §6).
    const { businessTimezone } = useBusinessTimezone();
    const todayStr = businessToday(businessTimezone);

    const { data: rosters = [], isFetching: isFetchingRosters } = useQuery({
        queryKey: ["rosters"],
        queryFn: () => apiGet<any[]>("/rosters"),
    });
    // Fortnights follow the business's fortnightly roster (or a fixed epoch),
    // so the fortnight view does not slide a week every Monday (9.9).
    const anchor = useMemo(() => fortnightAnchor(rosters), [rosters]);
    const datesFor = useCallback(
        (off: number) => rosterDateKeys(todayStr, rosterPeriod, off, anchor),
        [todayStr, rosterPeriod, anchor]
    );

    const rosterDateKeyList = useMemo(() => datesFor(offset), [datesFor, offset]);
    // Local Dates built from the date keys, for display only (format, getDate).
    const rosterDates = useMemo(() => rosterDateKeyList.map(toLocalDate), [rosterDateKeyList]);
    const rangeStart = rosterDateKeyList[0];
    const rangeEnd = rosterDateKeyList[rosterDateKeyList.length - 1];

    const { data: shifts = [], isLoading, isFetching } = useQuery({
        queryKey: ["shifts", rangeStart, rangeEnd],
        queryFn: () => apiGet<any[]>("/shift", { from: rangeStart, to: rangeEnd }),
        staleTime: 0,
    });

    // Public holidays on the day headers (9.25).
    const { holidayOn } = usePublicHolidays(rangeStart, rangeEnd);

    // Default mobile day view to today when the roster period changes
    useEffect(() => {
        if (isMobile) {
            const index = rosterDateKeyList.indexOf(todayStr);
            setSelectedDayIndex(index !== -1 ? index : 0);
        }
    }, [isMobile, rosterDateKeyList, todayStr]);

    // Shift form
    const [shiftEmployee, setShiftEmployee] = useState("");
    const [shiftStart, setShiftStart] = useState("09:00");
    const [shiftEnd, setShiftEnd] = useState("17:00");
    const [shiftType, setShiftType] = useState("morning");
    const [isShiftTypeOverridden, setIsShiftTypeOverridden] = useState(false);
    const [isShiftTypeModalOpen, setIsShiftTypeModalOpen] = useState(false);
    const [shiftTypeSearch, setShiftTypeSearch] = useState("");
    const [initialFormState, setInitialFormState] = useState<any>(null);
    const [isStartDropdownOpen, setIsStartDropdownOpen] = useState(false);
    const [isEndDropdownOpen, setIsEndDropdownOpen] = useState(false);
    const [timeSearch, setTimeSearch] = useState("");

    // Auto-detect shift type when start time changes (works for both new and editing shifts)
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(() => {
        if (shiftStart && !isShiftTypeOverridden) {
            const detectedType = getShiftTypeFromTime(shiftStart);
            setShiftType(detectedType);
        }
    }, [shiftStart, isShiftTypeOverridden]);

    // Reset form when dialog closes
    useEffect(() => {
        if (!addShiftOpen) {
            setEditingShiftId(null);
            setShiftEmployee("");
            setShiftStart("09:00");
            setShiftEnd("17:00");
            setShiftType("morning");
            setIsShiftTypeOverridden(false);
            setIsShiftTypeModalOpen(false);
            setShiftTypeSearch("");
            setInitialFormState(null);
            setIsStartDropdownOpen(false);
            setIsEndDropdownOpen(false);
            setTimeSearch("");
            setIsTemplatesPanelOpen(false);
            setTemplateSearchQuery("");
            setIsAutoFilterEnabled(true);
            setCollapsedTemplateCategories({});
            setIsDraggingOverChecklist(false);
            setIsAddTaskOpen(false);
            setAdHocTaskText("");
            setAdHocTaskInstructions("");
            setAdHocTaskRequired(false);
            setCollapsedGroups({});
        }
    }, [addShiftOpen]);

    // Expansion confirmation state
    const [expansionOpen, setExpansionOpen] = useState(false);
    const [pendingShiftData, setPendingShiftData] = useState<any>(null);
    // The roster a new shift's week would stretch, named in the dialog.
    const [expansionRoster, setExpansionRoster] = useState<RosterLike | null>(null);

    // Copy Shifts state

    const [copyOption, setCopyOption] = useState<'next_week' | 'prev_week' | 'specific' | 'advanced'>('next_week');
    const [isAdvancedCopy, setIsAdvancedCopy] = useState(false);

    // Initialize advanced config when dialog opens
    useEffect(() => {
        if (duplicateOpen) {
            setSourceOffset(offset);
            setTargetOffset(offset + 1);
        }
    }, [duplicateOpen, offset]);

    // Copy Review & Undo state
    const [copyResult, setCopyResult] = useState<{
        copiedCount: number, overlapCount: number, overlapDetails: string[]
    } | null>(null);
    const [resultModalOpen, setResultModalOpen] = useState(false);
    const [lastNewShiftIds, setLastNewShiftIds] = useState<string[]>([]);
    // Which copy the result modal's Undo refers to: the period copy jumps the
    // view to the target period, a selection copy stays put.
    const [lastCopyKind, setLastCopyKind] = useState<'period' | 'selection'>('period');
    // Where the view was before a period copy jumped to its target, so Undo
    // brings the user back to where they started (7.5).
    const [copyReturnOffset, setCopyReturnOffset] = useState<number | null>(null);

    // ── Bulk selection + drag-and-drop ──
    const [selectedShiftIds, setSelectedShiftIds] = useState<string[]>([]);
    const [copySelectedOpen, setCopySelectedOpen] = useState(false);
    const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
    const [bulkPublishOpen, setBulkPublishOpen] = useState(false);
    // Which shifts the publish dialog is about: null = the selection; a list =
    // the drafts of the visible range or of one day (7.3, 9.2).
    const [publishScopeIds, setPublishScopeIds] = useState<string[] | null>(null);
    const [dragShiftId, setDragShiftId] = useState<string | null>(null);
    const [dropTarget, setDropTarget] = useState<{ empId: string; date: string } | null>(null);
    const [undoConfirmOpen, setUndoConfirmOpen] = useState(false);

    // A selection belongs to the period it was made in. Kept across a week
    // change it was acted on unseen: select 3, change week, select 1, delete
    // → 4 deleted (7.4).
    useEffect(() => {
        setSelectedShiftIds([]);
    }, [rangeStart, rangeEnd]);

    // Checklist States
    const [isTemplatesPanelOpen, setIsTemplatesPanelOpen] = useState(false);
    const [templateSearchQuery, setTemplateSearchQuery] = useState("");
    const [isAutoFilterEnabled, setIsAutoFilterEnabled] = useState(true);
    const [collapsedTemplateCategories, setCollapsedTemplateCategories] = useState<{ [key: string]: boolean }>({});
    const [isDraggingOverChecklist, setIsDraggingOverChecklist] = useState(false);
    const [isAddTaskOpen, setIsAddTaskOpen] = useState(false);
    const [adHocTaskText, setAdHocTaskText] = useState("");
    const [adHocTaskInstructions, setAdHocTaskInstructions] = useState("");
    const [adHocTaskRequired, setAdHocTaskRequired] = useState(false);
    const [collapsedGroups, setCollapsedGroups] = useState<{ [key: string]: boolean }>({});

    useEffect(() => {
        setIsAutoFilterEnabled(true);
        setCollapsedTemplateCategories({});
        setCollapsedGroups({});
    }, [editingShiftId]);

    const periodOptions = useMemo(
        () => buildPeriodOptions(todayStr, rosterPeriod, anchor),
        [todayStr, rosterPeriod, anchor]
    );

    // Search, Filter & Scroll-Pagination State
    const [searchQuery, setSearchQuery] = useState("");
    const [isSearchExpanded, setIsSearchExpanded] = useState(false);
    const [roleFilter, setRoleFilter] = useState("all");
    const ROSTER_PAGE_SIZE = 20;
    const [visibleCount, setVisibleCount] = useState(ROSTER_PAGE_SIZE);
    const sentinelRef = React.useRef<HTMLDivElement>(null);
    const resetPagination = useCallback(() => setVisibleCount(ROSTER_PAGE_SIZE), []);
    const setCurrentPage = (_p: number) => resetPagination();

    const { data: employees = [] } = useQuery({
        queryKey: ["employees"],
        queryFn: () => apiGet<any[]>("/employees"),
    });

    // Local order for drag-and-drop reordering
    const [orderedEmployeeIds, setOrderedEmployeeIds] = useState<string[]>([]);

    useEffect(() => {
        if (employees.length > 0 && orderedEmployeeIds.length === 0) {
            const activeEmpIds = employees.filter((e: any) => e.status === "active").map((e: any) => e.employee_id);
            try {
                const savedOrderStr = localStorage.getItem("roster_employee_order");
                if (savedOrderStr) {
                    const savedOrder = JSON.parse(savedOrderStr);
                    if (Array.isArray(savedOrder)) {
                        // Filter to keep only existing active employee IDs
                        const filteredSaved = savedOrder.filter(id => activeEmpIds.includes(id));
                        // Find any new active employees that weren't in the saved order and append them
                        const newActive = activeEmpIds.filter(id => !savedOrder.includes(id));
                        const finalOrder = [...filteredSaved, ...newActive];
                        setOrderedEmployeeIds(finalOrder);
                        return;
                    }
                }
            } catch (e) {
                console.error("Failed to load employee order from localStorage:", e);
            }
            setOrderedEmployeeIds(activeEmpIds);
        }
    }, [employees, orderedEmployeeIds.length]);

    /** Does this person pass the search box and the role filter? `dayKey` narrows "Rostered Only" to one day. */
    const passesFilters = useCallback((e: GridRow, dayKey: string | null) => {
        // Collapse runs of spaces on both sides: stored names carry stray
        // double spaces ("JASMIN  ckz"), so "jasmin c" found nobody.
        const term = normText(searchQuery);
        const matchesSearch = !term
            || normText(employeeName(e)).includes(term)
            || normText(`${e.role_title ?? ""}`).includes(term)
            || normText(employeeRoleLabel(e)).includes(term);
        const matchesRole = roleFilter === "all"
            || (roleFilter === "rostered"
                ? shifts.some((s) => s.employee_id === e.employee_id && (!dayKey || localDateOf(s.shift_date) === dayKey))
                : roleFilter.startsWith("custom:")
                    ? e.role === "custom" && `custom:${normRole(e.role_title)}` === roleFilter
                    : String(e.role ?? "").toLowerCase() === roleFilter);
        return matchesSearch && matchesRole;
    }, [searchQuery, roleFilter, shifts]);

    /**
     * The grid's rows: an "Open shifts" row for shifts nobody holds, then the
     * active staff who pass the filters, then inactive staff — only while they
     * still hold shifts in view, labelled "(inactive)". Before, only active
     * staff had rows, so unassigned shifts (which leave approval creates) and
     * shifts of deactivated staff could not be seen, reassigned, published or
     * deleted from the roster (ROSTER_AUDIT.md 9.1).
     */
    const buildRows = useCallback((dayKey: string | null) => {
        const inView = (s: { shift_date?: string | null }) => !dayKey || localDateOf(s.shift_date) === dayKey;
        const byName = (a: GridRow, b: GridRow) => employeeName(a).toLowerCase().localeCompare(employeeName(b).toLowerCase());
        const active = employees.filter((e) => e.status === "active");

        // Sort by the local ordered list
        const sorted = [...active].sort((a, b) => {
            const indexA = orderedEmployeeIds.indexOf(a.employee_id);
            const indexB = orderedEmployeeIds.indexOf(b.employee_id);
            if (indexA === -1 && indexB === -1) return 0;
            if (indexA === -1) return 1;
            if (indexB === -1) return -1;
            return indexA - indexB;
        });
        let people: GridRow[] = sorted.filter((e) => passesFilters(e, dayKey));
        if (roleFilter === "rostered") people = [...people].sort(byName);

        const activeIds = new Set(active.map((e) => e.employee_id));
        const seen = new Set<string>();
        const inactive: GridRow[] = [];
        for (const s of shifts) {
            const id = s.employee_id;
            if (!id || activeIds.has(id) || seen.has(id) || !inView(s)) continue;
            seen.add(id);
            const known = employees.find((e) => e.employee_id === id);
            const row: GridRow = {
                ...(known ?? { employee_id: id, first_name: s.Employee?.first_name, last_name: s.Employee?.last_name, role_title: s.Employee?.role_title }),
                __inactive: true,
            };
            if (passesFilters(row, dayKey)) inactive.push(row);
        }
        inactive.sort(byName);

        // Open shifts belong to nobody, so the name search does not apply to them.
        const hasOpen = !normText(searchQuery) && shifts.some((s) => !s.employee_id && inView(s));
        const open: GridRow[] = hasOpen ? [{ employee_id: OPEN_ROW_ID, first_name: "Open", last_name: "shifts", __open: true }] : [];
        const rows: GridRow[] = [...open, ...people, ...inactive];
        return { people, rows };
    }, [employees, orderedEmployeeIds, passesFilters, roleFilter, shifts, searchQuery]);

    // On the phone the roster is one day at a time, so "Rostered Only"
    // means rostered on THAT day; the desktop grid shows the whole range.
    const mobileDayKey = isMobile ? (rosterDateKeyList[selectedDayIndex] ?? null) : null;
    const { people: filteredEmployees, rows: gridRows } = useMemo(() => buildRows(mobileDayKey), [buildRows, mobileDayKey]);
    // What the totals and the Publish button cover: the whole visible period,
    // never just the phone's selected day, so they do not jump as the day changes (9.9).
    const summaryRowIds = useMemo(() => new Set(buildRows(null).rows.map((r) => r.employee_id)), [buildRows]);

    // Progressive scroll loading slice (20 employees per page on scroll)
    const visibleEmployees = useMemo(() => {
        return gridRows.slice(0, visibleCount);
    }, [gridRows, visibleCount]);
    const paginatedEmployees = visibleEmployees;

    // Reset visible count when search filter or date interval changes
    useEffect(() => {
        setVisibleCount(ROSTER_PAGE_SIZE);
    }, [searchQuery, roleFilter, rosterDates]);

    const handleRosterScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
        const { scrollTop, scrollHeight, clientHeight } = e.currentTarget;
        if (scrollHeight - scrollTop - clientHeight < 160) {
            setVisibleCount((prev) => {
                if (prev < gridRows.length) {
                    return Math.min(prev + ROSTER_PAGE_SIZE, gridRows.length);
                }
                return prev;
            });
        }
    }, [gridRows.length]);

    useEffect(() => {
        const el = sentinelRef.current;
        if (!el) return;
        const observer = new IntersectionObserver(
            (entries) => {
                if (entries[0]?.isIntersecting) {
                    setVisibleCount((prev) => {
                        if (prev < gridRows.length) {
                            return Math.min(prev + ROSTER_PAGE_SIZE, gridRows.length);
                        }
                        return prev;
                    });
                }
            },
            { root: null, rootMargin: "160px" }
        );
        observer.observe(el);
        return () => observer.disconnect();
    }, [gridRows.length, visibleCount]);



    const dynamicRosterShiftTypes = useMemo(() => {
        const baseTypes = ['morning', 'day', 'afternoon', 'evening', 'night', 'closing', 'delivery', 'ordering', 'manager', 'daily'];
        const activeTypes = shifts.map((s: any) => s.shift_type?.toLowerCase()).filter(Boolean);
        return Array.from(new Set([...baseTypes, ...activeTypes]));
    }, [shifts]);

    const { user, isLoading: isAuthLoading } = useAuth();
    const isSupervisor = user?.role === 'supervisor';

    /*
      Attaching tasks to a shift is Task Management's job, not the roster's.
      "Roster: Full access" staffs and publishes the roster; deciding what those
      people must DO on a shift needs Task Management granted as well, and
      /api/shift/[id]/checklist enforces exactly that.

      So the checklist queries below are not merely hidden — they are never
      fired without the grant. Left enabled they would 401 on every roster load,
      filling the console with failures and leaving a task panel that renders
      empty for a reason the page never explains.
    */
    const { canRead: canSeeShiftTasks } = useModulePermissions('checklists');

    /*
      Deleting, mirrored from the routes so a button cannot offer what the API
      will refuse:

        DELETE /api/shift/[id]   requireAnyPermission(['roster','shifts'], 'delete')
        DELETE /api/rosters/[id] requirePermission('roster', 'delete')

      Both are 'delete', not 'write', so the "Add & edit" level builds and
      publishes a roster and removes nothing from it — which is the level's
      whole point. Creating and editing shifts stay ungated here; they are
      'write', which that level already clears.
    */
    const rosterAccess = useModulePermissions('roster');
    const shiftAccess = useModulePermissions('shifts');

    /*
      Read-only: supervisors share this page to browse the roster and open a
      shift's details + checklist, but cannot create, edit, move, copy,
      select, delete, publish or assign tasks. Also read-only while the user
      is still loading — `role` is unknown then, and treating "unknown" as
      "may edit" flashed every edit control at a supervisor (7.7) — and for a
      custom role granted Roster read without write.
    */
    const readOnly = isAuthLoading || !user || isSupervisor || !(rosterAccess.canWrite || shiftAccess.canWrite);
    const canDeleteShift = !readOnly && (rosterAccess.canDelete || shiftAccess.canDelete);
    const canDeleteRoster = !readOnly && rosterAccess.canDelete;
    const layoutRole: "manager" | "supervisor" = isSupervisor ? 'supervisor' : 'manager';

    // "View Profile" opens /manager/team/:id, which middleware refuses to
    // supervisors (no /supervisor profile page exists) — so it is only offered
    // to those who can open it (7.7).
    const employeesAccess = useModulePermissions('employees');
    const canViewProfiles = !isSupervisor && employeesAccess.canRead;

    // Task progress rings read /api/checklist-review, which needs Approvals
    // (owner/manager by default). A supervisor got a silent 401 on every
    // roster load; never call it for someone it will refuse (7.7).
    const approvalsAccess = useModulePermissions('approvals');
    const canSeeTaskCounts = !isSupervisor && !!user && canSeeShiftTasks && approvalsAccess.canRead;

    const isEditingShiftLocked = useMemo(() => {
        if (readOnly) return true; // Supervisors view shifts read-only.
        if (!editingShiftId) return false;
        const shift = shifts.find((s: any) => s.shift_id === editingShiftId);
        if (!shift) return false;
        // Draft shifts are NEVER locked by time
        if (shift.shift_status === 'draft') return false;
        // Published shifts are locked once they have ended — on the business's clock.
        return hasShiftEnded(shift, businessNow(businessTimezone));
    }, [editingShiftId, shifts, readOnly, businessTimezone]);

    const currentEditingShift = useMemo(() => {
        if (!editingShiftId) return null;
        return shifts.find((s: any) => s.shift_id === editingShiftId);
    }, [editingShiftId, shifts]);

    // ── Past shift corrections (lib/past-shift-correction.ts) ──
    // The owner always; a manager only when the owner switched it on for them.
    // The API enforces every rule — this only decides what to offer.
    const { data: correctionPolicy, isError: correctionPolicyFailed } = usePastShiftCorrectionPolicy(!readOnly);
    const [pastCorrection, setPastCorrection] = useState<PastShiftCorrectionTarget | null>(null);
    const canCorrectOn = useCallback(
        (date: string) => !!correctionPolicy?.allowed && date >= correctionPolicy.window_start && date <= todayStr,
        [correctionPolicy, todayStr]
    );
    const openPastCorrection = (target: PastShiftCorrectionTarget) => {
        setAddShiftOpen(false);
        setPastCorrection(target);
    };

    const isCurrentShiftDraft = currentEditingShift && currentEditingShift.shift_status !== 'published';

    // Get unique roles for filter
    // The built-in roles present, plus one option per custom role TITLE.
    const roles = useMemo(() => {
        const keys = new Set<string>();
        for (const e of employees as any[]) {
            if (!e.role) continue;
            keys.add(e.role === "custom" ? `custom:${normRole(e.role_title)}` : String(e.role).toLowerCase());
        }
        return [...keys].sort((a, b) => roleOptionLabel(a).localeCompare(roleOptionLabel(b)));
    }, [employees]);

    // Approved leave, marked on the grid so a manager sees it before trying
    // to roster over it (the API would refuse anyway — this is the warning).
    const { leaveOn } = useApprovedLeave();

    const { data: availability = [] } = useQuery({
        queryKey: ["availability", rangeStart, rangeEnd],
        queryFn: () => apiGet<any[]>("/availability", { from: rangeStart, to: rangeEnd }),
        // Availability is changed on other people's phones; never serve it
        // from the app-wide 2-minute cache.
        staleTime: 0,
        refetchOnWindowFocus: true,
    });

    const { data: shiftChecklist = [], isLoading: isLoadingChecklist } = useQuery({
        queryKey: ["shift-checklist", editingShiftId],
        queryFn: () => apiGet<any[]>(`/shift/${editingShiftId}/checklist`),
        enabled: !!editingShiftId && addShiftOpen && canSeeShiftTasks,
        staleTime: 0,
    });

    /**
     * A submitted compliance log, opened from its task in this dialog.
     *
     * The employee fills the form from their shift; until now the only way a
     * manager could read what they logged was the Compliance module's report
     * list, with no path back from the shift it belonged to. The same runner
     * renders it read-only here.
     */
    const [viewingLog, setViewingLog] = useState<{ templateId: string; itemId: string; submissionId: string } | null>(null);
    const { data: viewingLogTemplate } = useQuery({
        queryKey: ["compliance-template-details", viewingLog?.templateId],
        queryFn: () => apiGet<any>(`/compliance-templates/${viewingLog!.templateId}`),
        enabled: !!viewingLog?.templateId,
    });

    /**
     * The orders placed from this shift, so an ordering task can open the
     * report it produced — the same "view what was submitted" the compliance
     * tasks have. One read per open dialog, matched to tasks by category.
     */
    const { data: shiftOrderReports = [] } = useQuery({
        queryKey: ["order-reports", "shift", editingShiftId],
        queryFn: () => apiGet<OrderReportRow[]>("/order-reports", { shift_id: editingShiftId }),
        enabled: !!editingShiftId && addShiftOpen,
    });
    const [viewingOrder, setViewingOrder] = useState<OrderReportRow | null>(null);
    // Shared rule (also the attendance drawer): by category, never a manual order.
    const orderReportForTask = (item: { order_category_id?: string | null; task_text?: string }) =>
        findOrderReportForTask(shiftOrderReports, item);

    const displayChecklist = useMemo(() => {
        if (editingShiftId) {
            return shiftChecklist;
        }
        return localChecklist;
    }, [editingShiftId, shiftChecklist, localChecklist]);

    // Auto-scroll to highlighted checklist item once loaded
    useEffect(() => {
        if (highlightedItemId && shiftChecklist.length > 0) {
            const timer = setTimeout(() => {
                const el = document.getElementById(`checklist-item-${highlightedItemId}`);
                if (el) {
                    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }
            }, 800);
            return () => clearTimeout(timer);
        }
    }, [highlightedItemId, shiftChecklist]);

    const { data: templates = [] } = useQuery({
        queryKey: ["checklist-templates"],
        queryFn: () => apiGet<any[]>("/checklist-templates", { is_active: 'true' }),
        enabled: addShiftOpen && canSeeShiftTasks,
    });

    const CATEGORY_ORDER = ['morning', 'afternoon', 'closing', 'delivery', 'ordering', 'manager', 'daily'];

    const sortedTemplates = useMemo(() => {
        if (!templates) return [];
        return [...templates].sort((a: any, b: any) => {
            const catA = a.category?.toLowerCase() || "";
            const catB = b.category?.toLowerCase() || "";

            let indexA = CATEGORY_ORDER.indexOf(catA);
            let indexB = CATEGORY_ORDER.indexOf(catB);

            if (indexA === -1) indexA = 999;
            if (indexB === -1) indexB = 999;

            if (indexA !== indexB) {
                return indexA - indexB;
            }

            return (a.sort_order ?? 0) - (b.sort_order ?? 0);
        });
    }, [templates]);

    const filteredTemplates = useMemo(() => {
        if (!sortedTemplates) return [];
        let list = sortedTemplates;

        if (isAutoFilterEnabled) {
            const dayName = getDayName(selectedDate); // e.g. "monday"
            const dayAbbrev = dayName ? dayName.substring(0, 3) : ""; // e.g. "mon"

            list = list.filter((t: any) => {
                const categoryLower = t.category?.toLowerCase() || "";
                const nameLower = t.name?.toLowerCase() || "";
                const descLower = t.description?.toLowerCase() || "";

                // Ordering checklists are always visible to allow manual assignment
                if (categoryLower === "ordering") return true;

                // Match if category is the shift type
                const matchesShiftType = shiftType && categoryLower === shiftType.toLowerCase();

                // Match if template mentions the day name (e.g. "monday" or "mon")
                const dayWordRegex = dayAbbrev ? new RegExp(`\\b${dayAbbrev}\\b`, 'i') : null;
                const matchesDayName = dayName && (
                    categoryLower === dayName ||
                    nameLower.includes(dayName) ||
                    descLower.includes(dayName) ||
                    (dayWordRegex && (dayWordRegex.test(nameLower) || dayWordRegex.test(descLower)))
                );

                return matchesShiftType || matchesDayName;
            });
        }

        return list.filter((t: any) =>
            t.name.toLowerCase().includes(templateSearchQuery.toLowerCase()) ||
            (t.description && t.description.toLowerCase().includes(templateSearchQuery.toLowerCase()))
        );
    }, [sortedTemplates, templateSearchQuery, isAutoFilterEnabled, shiftType, selectedDate]);

    const templatesByCategory = useMemo(() => {
        const grouped: Record<string, any[]> = {};
        filteredTemplates.forEach((t: any) => {
            const cat = t.category?.toLowerCase() || 'other';
            const standardCategoryIds = ['morning', 'afternoon', 'closing', 'delivery', 'ordering', 'manager', 'daily'];
            const key = standardCategoryIds.includes(cat) ? cat : 'other';
            if (!grouped[key]) grouped[key] = [];
            grouped[key].push(t);
        });
        return grouped;
    }, [filteredTemplates]);

    const groupedChecklist = useMemo(() => {
        const groups: { [key: string]: { name: string, items: any[] } } = {};

        displayChecklist.forEach((item: any) => {
            const tempId = item.source_template_id || 'custom';
            if (!groups[tempId]) {
                let name = '🔧 Custom Tasks';
                if (tempId !== 'custom') {
                    const matchedTemplate = sortedTemplates.find((t: any) => t.template_id === tempId);
                    name = matchedTemplate ? `📋 ${matchedTemplate.name}` : '📋 Attached Template Tasks';
                }
                groups[tempId] = { name, items: [] };
            }
            groups[tempId].items.push(item);
        });

        // Convert to array and sort groups: templates first (according to template list sequence), then custom tasks at the end
        const finalGroups = Object.keys(groups).map(key => ({
            id: key,
            name: groups[key].name,
            items: groups[key].items
        }));

        finalGroups.sort((a, b) => {
            if (a.id === 'custom') return 1;
            if (b.id === 'custom') return -1;
            const indexA = sortedTemplates.findIndex((t: any) => t.template_id === a.id);
            const indexB = sortedTemplates.findIndex((t: any) => t.template_id === b.id);
            if (indexA === -1) return 1;
            if (indexB === -1) return -1;
            return indexA - indexB;
        });

        // Sort items inside groups by sort_order
        finalGroups.forEach(g => {
            g.items.sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
        });

        return finalGroups;
    }, [displayChecklist, sortedTemplates]);

    const { data: checklistSummary = [] } = useQuery({
        queryKey: ["checklist-review", rangeStart, rangeEnd],
        queryFn: () => apiGet<any[]>("/checklist-review", { from: rangeStart, to: rangeEnd }),
        enabled: !!rangeStart && !!rangeEnd && canSeeTaskCounts,
        staleTime: 0,
    });

    // Helper to calculate progress for a specific shift
    const getShiftProgress = useCallback((shiftId: string) => {
        const items = checklistSummary.filter((item: any) => item.shift_id === shiftId);
        if (items.length === 0) return null;

        const total = items.length;
        const completed = items.filter((item: any) => item.status === 'done').length;
        const completedRequired = items.filter((item: any) => item.status === 'done' && item.is_required).length;
        const requiredTotal = items.filter((item: any) => item.is_required).length;
        const allRequiredDone = requiredTotal === completedRequired;

        return {
            total,
            completed,
            requiredTotal,
            completedRequired,
            allRequiredDone,
            percent: Math.round((completed / total) * 100)
        };
    }, [checklistSummary]);

    const toggleGroup = useCallback((groupId: string) => {
        setCollapsedGroups(prev => ({ ...prev, [groupId]: !prev[groupId] }));
    }, []);

    const toggleTemplateCategory = useCallback((catId: string) => {
        setCollapsedTemplateCategories(prev => ({ ...prev, [catId]: prev[catId] === false ? true : false }));
    }, []);

    // Real-time listener
    useEffect(() => {
        const supabase = createClient();
        let shiftDebounceTimer: NodeJS.Timeout | null = null;
        let checklistDebounceTimer: NodeJS.Timeout | null = null;

        const debouncedInvalidateRoster = () => {
            if (shiftDebounceTimer) clearTimeout(shiftDebounceTimer);
            shiftDebounceTimer = setTimeout(() => {
                queryClient.invalidateQueries({ queryKey: ["shifts"] });
                queryClient.invalidateQueries({ queryKey: ["rosters"] });
            }, 300);
        };

        const debouncedInvalidateChecklist = () => {
            if (checklistDebounceTimer) clearTimeout(checklistDebounceTimer);
            checklistDebounceTimer = setTimeout(() => {
                queryClient.invalidateQueries({ queryKey: ["shifts"] });
                queryClient.invalidateQueries({ queryKey: ["shift-checklist"] });
                queryClient.invalidateQueries({ queryKey: ["checklist-review"] });
            }, 300);
        };

        const channel = supabase
            .channel('manager-roster-realtime')
            .on(
                'postgres_changes',
                {
                    event: '*',
                    schema: 'public',
                    table: 'Shift'
                },
                () => debouncedInvalidateRoster()
            )
            .on(
                'postgres_changes',
                {
                    event: '*',
                    schema: 'public',
                    table: 'Roster'
                },
                () => debouncedInvalidateRoster()
            )
            .on(
                'postgres_changes',
                {
                    event: '*',
                    schema: 'public',
                    table: 'ShiftChecklistItem'
                },
                () => debouncedInvalidateChecklist()
            )
            // An employee marking a day unavailable on their phone must show
            // here without a refresh. This table was never subscribed to, so
            // the calendar showed the 2-minute-old cache until reloaded.
            .on(
                'postgres_changes',
                {
                    event: '*',
                    schema: 'public',
                    table: 'employee_availability'
                },
                () => queryClient.invalidateQueries({ queryKey: ["availability"] })
            )
            .subscribe();

        return () => {
            if (shiftDebounceTimer) clearTimeout(shiftDebounceTimer);
            if (checklistDebounceTimer) clearTimeout(checklistDebounceTimer);
            supabase.removeChannel(channel);
        };
    }, [queryClient]);

    // Auto-detect roster period from data on load
    const [hasAutoSet, setHasAutoSet] = useState(false);
    useEffect(() => {
        if (!hasAutoSet && rosters.length > 0) {
            // Find the most recent roster
            const latest = rosters[0]; // Roster API usually returns newest first
            if (latest) {
                const start = new Date(latest.start_date);
                const end = new Date(latest.end_date);
                const diffDays = Math.ceil((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24)) + 1;

                if (diffDays > 20) setRosterPeriod("monthly");
                else if (diffDays > 10) setRosterPeriod("fortnightly");
                else setRosterPeriod("weekly");

                setHasAutoSet(true);
            }
        }
    }, [rosters, hasAutoSet]);

    const createShiftMutation = useMutation({
        mutationFn: (data: any) => apiPost("/shift", data),
        onMutate: async (newShift) => {
            await queryClient.cancelQueries({ queryKey: ["shifts", rangeStart, rangeEnd] });
            const previousShifts = queryClient.getQueryData(["shifts", rangeStart, rangeEnd]);
            // shift_status is what the grid reads (7.8); the API sets it from `notify`.
            queryClient.setQueryData(["shifts", rangeStart, rangeEnd], (old: any[] = []) => [
                ...old,
                { ...newShift, shift_id: `temp_${Date.now()}`, shift_status: newShift?.notify ? 'published' : 'draft' }
            ]);
            return { previousShifts };
        },
        onSuccess: async (data: unknown, variables: ShiftPayload, context: { previousShifts?: unknown } | undefined) => {
            // An overlap is a 200 with {status:'conflict'} — nothing was saved.
            // Offer "Continue anyway" like the owner roster, and keep the
            // dialog (and any pre-save checklist) for the retry (7.1).
            if (isConflictResponse(data)) {
                if (context?.previousShifts) {
                    queryClient.setQueryData(["shifts", rangeStart, rangeEnd], context.previousShifts);
                }
                setConflictData(data.conflict ?? null);
                setPendingForcePayload(variables);
                setIsConflictEditing(false);
                setConflictOpen(true);
                return;
            }
            const newShiftId = (data as any)?.shift_id;
            if (newShiftId && isChecklistDirty && localChecklist.length > 0) {
                // The checklist route takes one hand-typed task per POST and
                // whole templates via PUT. Sending the whole list as one POST
                // was always rejected, so every task built here was lost.
                // Templates that are already the shift type's defaults were
                // added by the server on create; "already attached" is fine.
                const templateIds = Array.from(new Set(
                    localChecklist.map((item: { source_template_id?: string | null }) => item.source_template_id).filter(Boolean)
                )) as string[];
                const adHoc = localChecklist.filter((item: { source_template_id?: string | null }) => !item.source_template_id);
                const failures: string[] = [];
                for (const templateId of templateIds) {
                    try {
                        await apiPut(`/shift/${newShiftId}/checklist`, { template_ids: [templateId] });
                    } catch (err) {
                        const message = err instanceof Error ? err.message : String(err);
                        if (!/already attached/i.test(message)) failures.push(message);
                    }
                }
                for (const item of adHoc) {
                    try {
                        await apiPost(`/shift/${newShiftId}/checklist`, {
                            task_text: item.task_text,
                            instructions: item.instructions || null,
                            is_required: item.is_required === true,
                        });
                    } catch (err) {
                        failures.push(err instanceof Error ? err.message : String(err));
                    }
                }
                queryClient.invalidateQueries({ queryKey: ["shift-checklist", newShiftId] });
                if (failures.length > 0) {
                    toast.error(`Shift created, but ${failures.length} checklist change(s) failed: ${failures[0]}`);
                } else {
                    toast.success("Shift created with custom checklist");
                }
            } else {
                toast.success("Shift created");
            }
            setAddShiftOpen(false);
        },
        onError: (err: Error, newShift, context: any) => {
            toast.error(err.message);
            if (context?.previousShifts) {
                queryClient.setQueryData(["shifts", rangeStart, rangeEnd], context.previousShifts);
            }
        },
        onSettled: () => {
            setIsSavingDraft(false);
            setIsSavingPublish(false);
            setIsSavingUpdate(false);
            queryClient.invalidateQueries({ queryKey: ["shifts"] });
            queryClient.invalidateQueries({ queryKey: ["rosters"] });
        },
    });

    const deleteShiftMutation = useMutation({
        mutationFn: (shiftId: string) => apiDelete(`/shift/${shiftId}`),
        onMutate: async (shiftId) => {
            await queryClient.cancelQueries({ queryKey: ["shifts", rangeStart, rangeEnd] });
            const previousShifts = queryClient.getQueryData(["shifts", rangeStart, rangeEnd]);
            queryClient.setQueryData(["shifts", rangeStart, rangeEnd], (old: any[] = []) =>
                old.filter((s: any) => s.shift_id !== shiftId)
            );
            return { previousShifts };
        },
        onSuccess: () => {
            toast.success("Shift deleted");
            setDeleteConfirmOpen(false);
            setAddShiftOpen(false);
        },
        onError: (err: Error, shiftId, context: any) => {
            toast.error(err.message);
            if (context?.previousShifts) {
                queryClient.setQueryData(["shifts", rangeStart, rangeEnd], context.previousShifts);
            }
        },
        onSettled: () => {
            queryClient.invalidateQueries({ queryKey: ["shifts"] });
            queryClient.invalidateQueries({ queryKey: ["rosters"] });
        },
    });

    const [deleteRosterConfirmOpen, setDeleteRosterConfirmOpen] = useState(false);
    const deleteRosterMutation = useMutation({
        mutationFn: (rosterId: string) => apiDelete(`/rosters/${rosterId}`),
        onMutate: async (rosterId) => {
            await queryClient.cancelQueries({ queryKey: ["shifts", rangeStart, rangeEnd] });
            await queryClient.cancelQueries({ queryKey: ["rosters"] });
            const previousShifts = queryClient.getQueryData(["shifts", rangeStart, rangeEnd]);
            const previousRosters = queryClient.getQueryData(["rosters"]);

            // Optimistic update: instantly remove deleted roster and its shifts from the UI
            queryClient.setQueryData(["shifts", rangeStart, rangeEnd], (old: any[] = []) =>
                old.filter((s: any) => s.roster_id !== rosterId)
            );
            queryClient.setQueryData(["rosters"], (old: any[] = []) =>
                old.filter((r: any) => r.roster_id !== rosterId)
            );
            setDeleteRosterConfirmOpen(false);

            return { previousShifts, previousRosters };
        },
        onSuccess: async () => {
            await Promise.all([
                queryClient.invalidateQueries({ queryKey: ["rosters"] }),
                queryClient.invalidateQueries({ queryKey: ["shifts"] })
            ]);
            toast.success("Roster deleted successfully");
        },
        onError: (err: Error, rosterId, context: any) => {
            toast.error(err.message);
            if (context?.previousShifts) {
                queryClient.setQueryData(["shifts", rangeStart, rangeEnd], context.previousShifts);
            }
            if (context?.previousRosters) {
                queryClient.setQueryData(["rosters"], context.previousRosters);
            }
        },
    });

    const notifyShiftMutation = useMutation({
        mutationFn: (shiftId: string) => apiPost(`/shift/${shiftId}/notify`, {}),
        onMutate: async (shiftId) => {
            await queryClient.cancelQueries({ queryKey: ["shifts", rangeStart, rangeEnd] });
            const previousShifts = queryClient.getQueryData(["shifts", rangeStart, rangeEnd]);
            queryClient.setQueryData(["shifts", rangeStart, rangeEnd], (old: any[] = []) =>
                old.map((s: any) => s.shift_id === shiftId ? { ...s, shift_status: 'published' } : s)
            );
            return { previousShifts };
        },
        onSuccess: () => {
            toast.success("Shift published & employee notified!", { icon: "🔔" });
        },
        onError: (err: Error, shiftId, context: any) => {
            toast.error(err.message);
            if (context?.previousShifts) {
                queryClient.setQueryData(["shifts", rangeStart, rangeEnd], context.previousShifts);
            }
        },
        onSettled: () => {
            queryClient.invalidateQueries({ queryKey: ["shifts"] });
        },
    });


    const duplicateRosterMutation = useMutation({
        mutationFn: (data: { source_from: string; source_to: string; target_start: string }) =>
            apiPost(`/rosters/copy-shifts`, data),
        onSuccess: (res: any, variables) => {
            queryClient.invalidateQueries({ queryKey: ["rosters"] });
            queryClient.invalidateQueries({ queryKey: ["shifts"] });

            // Old and new API replies alike: overlaps plus (newer API) shifts
            // skipped for approved leave or an inactive employee.
            const outcome = normalizeCopyResult(res);
            setCopyResult({
                copiedCount: outcome.copiedCount,
                overlapCount: outcome.issueCount,
                overlapDetails: outcome.issueDetails
            });
            setLastNewShiftIds(outcome.newShiftIds);
            setLastCopyKind('period');
            setResultModalOpen(true);
            setDuplicateOpen(false);

            // Show the period the copies went to — worked out from the target
            // date, not "one period on", which was wrong for Prev and for
            // Advanced copies (7.5).
            setCopyReturnOffset(offset);
            setOffset(offsetForDate(todayStr, rosterPeriod, variables.target_start, anchor));
        },
        onError: (err: Error) => toast.error(err.message),
    });

    const undoLastCopyMutation = useMutation({
        mutationFn: () => apiPost("/shift/delete-many", { ids: lastNewShiftIds }),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["shifts"] });
            queryClient.invalidateQueries({ queryKey: ["rosters"] });
            toast.success("Last copy operation undone successfully");
            setLastNewShiftIds([]);
            setUndoConfirmOpen(false);
            setResultModalOpen(false);
            // Back to where the user was before the copy jumped the view.
            if (lastCopyKind === 'period' && copyReturnOffset !== null) setOffset(copyReturnOffset);
            setCopyReturnOffset(null);
        },
        // e.g. delete-many needs Roster delete permission: say so, keep the copies.
        onError: (err: Error) => toast.error(err.message),
    });

    const updateShiftMutation = useMutation({
        mutationFn: (data: ShiftPayload) => apiPut<{ task_sync?: { added: number; removed: number } | null; refused?: unknown }>(`/shift/${editingShiftId}`, data),
        onMutate: async (updatedShift) => {
            await queryClient.cancelQueries({ queryKey: ["shifts", rangeStart, rangeEnd] });
            const previousShifts = queryClient.getQueryData(["shifts", rangeStart, rangeEnd]);
            queryClient.setQueryData(["shifts", rangeStart, rangeEnd], (old: any[] = []) =>
                old.map((s: any) => s.shift_id === editingShiftId ? { ...s, ...updatedShift } : s)
            );
            return { previousShifts };
        },
        onSuccess: (data, variables, context) => {
            // Overlap on edit: same "Continue anyway?" as create (7.1).
            if (isConflictResponse(data)) {
                if (context?.previousShifts) {
                    queryClient.setQueryData(["shifts", rangeStart, rangeEnd], context.previousShifts);
                }
                setConflictData(data.conflict ?? null);
                setPendingForcePayload(variables);
                setIsConflictEditing(true);
                setConflictOpen(true);
                return;
            }
            const refused = refusedShifts(data);
            if (refused.length > 0) {
                toast.error(`Saved, but not published: ${refused[0].reason}`);
            } else {
                toast.success(variables?.notify ? "Shift updated & employee notified" : "Shift updated", { description: describeTaskSync(data?.task_sync) ?? undefined });
            }
            queryClient.invalidateQueries({ queryKey: ["shift-checklist"] });
            setAddShiftOpen(false);
        },
        onError: (err: Error, updatedShift, context: any) => {
            toast.error(err.message);
            if (context?.previousShifts) {
                queryClient.setQueryData(["shifts", rangeStart, rangeEnd], context.previousShifts);
            }
        },
        onSettled: () => {
            setIsSavingDraft(false);
            setIsSavingPublish(false);
            setIsSavingUpdate(false);
            queryClient.invalidateQueries({ queryKey: ["shifts"] });
            queryClient.invalidateQueries({ queryKey: ["rosters"] });
        },
    });

    // Checklist Mutations
    const addTaskMutation = useMutation({
        mutationFn: (data: any) => apiPost(`/shift/${editingShiftId}/checklist`, data),
        onSuccess: () => {
            toast.success("Task added to shift");
            queryClient.invalidateQueries({ queryKey: ["shift-checklist", editingShiftId] });
            queryClient.invalidateQueries({ queryKey: ["shifts"] });
            queryClient.invalidateQueries({ queryKey: ["checklist-review"] });
            setIsAddTaskOpen(false);
            setAdHocTaskText("");
            setAdHocTaskInstructions("");
            setAdHocTaskRequired(false);
        },
        onError: (err: any) => toast.error(err.message),
    });

    const updateTaskMutation = useMutation({
        mutationFn: ({ itemId, data }: { itemId: string, data: any }) =>
            // A shared check ticked more than an hour late asks for a reason first (migration 069).
            withLateReason((late_reason) => apiPatch(`/shift/${editingShiftId}/checklist/${itemId}`, late_reason ? { ...data, late_reason } : data)),
        onMutate: async ({ itemId, data }) => {
            const shiftId = editingShiftId;
            if (!shiftId) return;

            await queryClient.cancelQueries({ queryKey: ["shift-checklist", shiftId] });
            const previousChecklist = queryClient.getQueryData(["shift-checklist", shiftId]);

            queryClient.setQueryData(["shift-checklist", shiftId], (old: any[] = []) =>
                old.map((item: any) =>
                    item.checklist_item_id === itemId ? { ...item, ...data } : item
                )
            );

            return { previousChecklist, shiftId };
        },
        onError: (err: any, variables, context: any) => {
            if (context?.previousChecklist && context?.shiftId) {
                queryClient.setQueryData(["shift-checklist", context.shiftId], context.previousChecklist);
            }
            toast.error(err.message || "Failed to update task");
        },
        onSettled: (data, error, variables, context: any) => {
            const targetShiftId = context?.shiftId || editingShiftId;
            if (targetShiftId) {
                queryClient.invalidateQueries({ queryKey: ["shift-checklist", targetShiftId] });
            }
            queryClient.invalidateQueries({ queryKey: ["checklist-review"] });
        },
    });

    const deleteTaskMutation = useMutation({
        mutationFn: (itemId: string) => apiDelete(`/shift/${editingShiftId}/checklist/${itemId}`),
        onMutate: async (itemId: string) => {
            const shiftId = editingShiftId;
            if (!shiftId) return;

            await queryClient.cancelQueries({ queryKey: ["shift-checklist", shiftId] });
            const previousChecklist = queryClient.getQueryData(["shift-checklist", shiftId]);

            queryClient.setQueryData(["shift-checklist", shiftId], (old: any[] = []) =>
                old.filter((item: any) => item.checklist_item_id !== itemId)
            );

            return { previousChecklist, shiftId };
        },
        onError: (err: any, itemId, context: any) => {
            if (context?.previousChecklist && context?.shiftId) {
                queryClient.setQueryData(["shift-checklist", context.shiftId], context.previousChecklist);
            }
            toast.error(err.message || "Failed to remove task");
        },
        onSuccess: () => {
            toast.success("Task removed");
        },
        onSettled: (data, error, itemId, context: any) => {
            const targetShiftId = context?.shiftId || editingShiftId;
            if (targetShiftId) {
                queryClient.invalidateQueries({ queryKey: ["shift-checklist", targetShiftId] });
            }
            queryClient.invalidateQueries({ queryKey: ["shifts"] });
            queryClient.invalidateQueries({ queryKey: ["checklist-review"] });
        },
    });

    const attachTemplateMutation = useMutation({
        mutationFn: (templateIds: string[]) => {
            console.log('[RosterPage] attachTemplateMutation mutationFn executing with templateIds:', templateIds, 'and editingShiftId:', editingShiftId);
            return apiPut(`/shift/${editingShiftId}/checklist`, { template_ids: templateIds });
        },
        onSuccess: () => {
            console.log('[RosterPage] attachTemplateMutation onSuccess called');
            toast.success("Template tasks attached");
            queryClient.invalidateQueries({ queryKey: ["shift-checklist", editingShiftId] });
            queryClient.invalidateQueries({ queryKey: ["shifts"] });
            queryClient.invalidateQueries({ queryKey: ["checklist-review"] });
        },
        onError: (err: any) => {
            console.error('[RosterPage] attachTemplateMutation onError called:', err);
            showErrorToast(err);
        },
    });

    const removeTemplateTasksMutation = useMutation({
        mutationFn: (templateId: string) => {
            console.log('[RosterPage] removeTemplateTasksMutation executing with templateId:', templateId, 'and editingShiftId:', editingShiftId);
            return apiDelete(`/shift/${editingShiftId}/checklist/template/${templateId}`);
        },
        onSuccess: () => {
            toast.success("Template tasks removed");
            queryClient.invalidateQueries({ queryKey: ["shift-checklist", editingShiftId] });
            queryClient.invalidateQueries({ queryKey: ["shifts"] });
            queryClient.invalidateQueries({ queryKey: ["checklist-review"] });
        },
        onError: (err: any) => {
            console.error('[RosterPage] removeTemplateTasksMutation onError called:', err);
            toast.error(err.message);
        },
    });

    /** "Jo Smith, Mon 6 Oct" — names a shift in a toast. */
    const shiftLabel = (shiftId: string) => {
        const s = shifts.find((x) => x.shift_id === shiftId);
        if (!s) return "A shift";
        const who = s.employee_id ? employeeName(s.Employee ?? employees.find((e) => e.employee_id === s.employee_id)) : "Open shift";
        return `${who}, ${format(toLocalDate(localDateOf(s.shift_date)), "EEE d MMM")}`;
    };

    // ── Bulk copy / delete of selected shifts, and drag-and-drop moves ──
    const copyShiftsMutation = useMutation({
        mutationFn: (data: { ids: string[]; target_start: string; employee_id?: string | null }) =>
            apiPost<any>("/shift/copy-many", data),
        onSuccess: (res: any) => {
            queryClient.invalidateQueries({ queryKey: ["shifts"] });
            queryClient.invalidateQueries({ queryKey: ["rosters"] });
            setCopySelectedOpen(false);
            setSelectedShiftIds([]);
            const outcome = normalizeCopyResult(res);
            setLastNewShiftIds(outcome.newShiftIds);
            setLastCopyKind('selection');
            // A clean single copy (a drag with Alt held) only needs a toast; anything
            // bigger, or anything skipped, gets the summary with its Undo button.
            if (outcome.copiedCount === 1 && outcome.issueCount === 0) {
                toast.success("Shift copied as a draft");
                return;
            }
            setCopyResult({
                copiedCount: outcome.copiedCount,
                overlapCount: outcome.issueCount,
                overlapDetails: outcome.issueDetails,
            });
            setResultModalOpen(true);
        },
        onError: (err: Error) => toast.error(err.message),
    });

    const bulkDeleteMutation = useMutation({
        mutationFn: (ids: string[]) => apiPost<any>("/shift/delete-many", { ids }),
        onMutate: async (ids) => {
            await queryClient.cancelQueries({ queryKey: ["shifts", rangeStart, rangeEnd] });
            const previousShifts = queryClient.getQueryData(["shifts", rangeStart, rangeEnd]);
            queryClient.setQueryData(["shifts", rangeStart, rangeEnd], (old: any[] = []) =>
                old.filter((s: any) => !ids.includes(s.shift_id))
            );
            return { previousShifts };
        },
        onSuccess: (res: any) => {
            const deleted = res?.deletedCount ?? 0;
            const skipped = res?.skippedCount ?? 0;
            // Skips have different reasons (started, being worked, locked
            // roster): say which, grouped, rather than guessing.
            const why = describeSkipReasons(res?.skipped);
            if (deleted === 0 && skipped > 0) {
                toast.error(`Nothing deleted: ${why || `${skipped} shift${skipped === 1 ? "" : "s"} could not be deleted`}`);
            } else if (skipped > 0) {
                toast.success(`${deleted} shift${deleted === 1 ? "" : "s"} deleted, ${skipped} skipped${why ? ` (${why})` : ""}`);
            } else {
                toast.success(`${deleted} shift${deleted === 1 ? "" : "s"} deleted`);
            }
            setBulkDeleteOpen(false);
            setSelectedShiftIds([]);
        },
        onError: (err: Error, _ids, context: any) => {
            toast.error(err.message);
            if (context?.previousShifts) queryClient.setQueryData(["shifts", rangeStart, rangeEnd], context.previousShifts);
        },
        onSettled: () => {
            queryClient.invalidateQueries({ queryKey: ["shifts"] });
            queryClient.invalidateQueries({ queryKey: ["rosters"] });
        },
    });

    const bulkPublishMutation = useMutation({
        mutationFn: (ids: string[]) => apiPost<any>("/shift/publish-many", { ids }),
        onMutate: async (ids) => {
            await queryClient.cancelQueries({ queryKey: ["shifts", rangeStart, rangeEnd] });
            const previousShifts = queryClient.getQueryData(["shifts", rangeStart, rangeEnd]);
            queryClient.setQueryData(["shifts", rangeStart, rangeEnd], (old: any[] = []) =>
                old.map((s: any) => ids.includes(s.shift_id) ? { ...s, shift_status: 'published' } : s)
            );
            return { previousShifts };
        },
        onSuccess: (res: any) => {
            const published = res?.publishedCount ?? 0;
            // People, not shifts: it used to say "19 employees notified" for 19 shifts.
            const notified = res?.notifiedEmployeeCount ?? 0;
            const noDevice: string[] = Array.isArray(res?.noDevice) ? res.noDevice : [];
            // Shifts the API would not publish (on approved leave, inactive…) — say which and why.
            const refused = refusedShifts(res);
            if (published === 0 && refused.length > 0) {
                toast.error(`Nothing published. ${describeRefused(refused, shiftLabel)}`);
            } else {
                toast.success(published === 0
                    ? "Those shifts were already published"
                    : `${published} shift${published === 1 ? "" : "s"} published${notified > 0 ? `, ${notified} employee${notified === 1 ? "" : "s"} notified` : ""}`);
                if (refused.length > 0) {
                    toast.error(`${refused.length} not published: ${describeRefused(refused, shiftLabel)}`);
                }
if (noDevice.length > 0) {
                    toast.warning(`No phone alert for ${noDevice.join(", ")}`, {
                        description: "Notifications are not turned on on their phone, so they will only see the shift when they open the app. Ask them to open the app and tap \"Turn on notifications\".",
                        duration: 15000,
                    });
                }
            }
            setBulkPublishOpen(false);
            // Publishing the selection clears it; publishing the period or a
            // day leaves a selection the user made alone.
            if (publishScopeIds === null) setSelectedShiftIds([]);
            setPublishScopeIds(null);
        },
        onError: (err: Error, _ids, context: any) => {
            toast.error(err.message);
            if (context?.previousShifts) queryClient.setQueryData(["shifts", rangeStart, rangeEnd], context.previousShifts);
        },
        onSettled: () => {
            queryClient.invalidateQueries({ queryKey: ["shifts"] });
            queryClient.invalidateQueries({ queryKey: ["rosters"] });
        },
    });

    const moveShiftMutation = useMutation({
        mutationFn: ({ shiftId, ...data }: any) => apiPut<any>(`/shift/${shiftId}`, data),
        onMutate: async ({ shiftId, ...data }: any) => {
            await queryClient.cancelQueries({ queryKey: ["shifts", rangeStart, rangeEnd] });
            const previousShifts = queryClient.getQueryData(["shifts", rangeStart, rangeEnd]);
            queryClient.setQueryData(["shifts", rangeStart, rangeEnd], (old: any[] = []) =>
                old.map((s: any) => s.shift_id === shiftId
                    ? { ...s, employee_id: data.employee_id, shift_date: data.shift_date, start_time: data.start_time, end_time: data.end_time }
                    : s)
            );
            return { previousShifts };
        },
        onSuccess: (data: any, variables: any, context: any) => {
            // A drag onto an overlap asks "Continue anyway?", same as the
            // owner roster and the edit dialog (7.9).
            if (isConflictResponse(data)) {
                if (context?.previousShifts) queryClient.setQueryData(["shifts", rangeStart, rangeEnd], context.previousShifts);
                setConflictData(data.conflict ?? null);
                setPendingForcePayload({ ...variables, __move: true });
                setIsConflictEditing(false);
                setConflictOpen(true);
                return;
            }
            toast.success("Shift moved", { description: describeTaskSync(data?.task_sync) ?? undefined });
        },
        onError: (err: Error, _vars, context: any) => {
            toast.error(err.message);
            if (context?.previousShifts) queryClient.setQueryData(["shifts", rangeStart, rangeEnd], context.previousShifts);
        },
        onSettled: () => {
            queryClient.invalidateQueries({ queryKey: ["shifts"] });
            queryClient.invalidateQueries({ queryKey: ["rosters"] });
        },
    });

    // Roster-level publishing goes through publish-many with the exact drafts
    // on screen (see openPublish below). POST /rosters/:id/publish acted on
    // ONE roster — the newest overlapping the view — while the button counted
    // the whole view, and the phone's "Publish N shifts" for one day
    // published and notified the entire roster (ROSTER_AUDIT.md 7.3, 9.2).

    const handleAddTaskClick = () => {
        if (!adHocTaskText.trim()) {
            toast.error("Please enter a task name");
            return;
        }

        const taskData = {
            task_text: adHocTaskText.trim(),
            instructions: adHocTaskInstructions.trim() || null,
            is_required: adHocTaskRequired
        };

        if (editingShiftId) {
            addTaskMutation.mutate(taskData);
        } else {
            const newItem = {
                checklist_item_id: `temp_${Date.now()}`,
                task_text: taskData.task_text,
                instructions: taskData.instructions,
                is_required: taskData.is_required,
                status: 'pending',
                source_template_id: null,
                source_item_id: null
            };
            setLocalChecklist((prev: any[]) => [...prev, newItem]);
            setIsChecklistDirty(true);
            toast.success("Task added locally");
            setIsAddTaskOpen(false);
            setAdHocTaskText("");
            setAdHocTaskInstructions("");
            setAdHocTaskRequired(false);
        }
    };

    const handleAttachTemplate = async (templateId: string) => {
        if (editingShiftId) {
            attachTemplateMutation.mutate([templateId]);
        } else {
            try {
                const items = await apiGet<any[]>(`/checklist-templates/${templateId}/items`);
                const newItems = items.map((item: any, index: number) => ({
                    checklist_item_id: `temp_${item.item_id}_${Date.now()}`,
                    task_text: item.task_text,
                    instructions: item.instructions || null,
                    is_required: item.is_required === true,
                    status: 'pending',
                    source_template_id: templateId,
                    source_item_id: item.item_id,
                    // Carried for the same reason as the server-side attach —
                    // otherwise a compliance task is flattened into a plain one
                    // on its way onto the new shift.
                    item_type: item.item_type || 'task',
                    compliance_template_id: item.compliance_template_id || null
                }));
                const hasDuplicate = localChecklist.some((existing: any) => existing.source_template_id === templateId);
                if (hasDuplicate) {
                    toast.error("Template already attached");
                    return;
                }
                setLocalChecklist((prev: any[]) => [...prev, ...newItems]);
                setIsChecklistDirty(true);
                toast.success("Template tasks attached locally");
            } catch (err: any) {
                toast.error(err.message || "Failed to fetch template tasks");
            }
        }
    };

    const handleRemoveTemplateTasks = (templateId: string) => {
        if (editingShiftId) {
            removeTemplateTasksMutation.mutate(templateId);
        } else {
            setLocalChecklist((prev: any[]) => prev.filter((item: any) => item.source_template_id !== templateId));
            setIsChecklistDirty(true);
            toast.success("Template tasks removed locally");
        }
    };

    const handleUpdateTask = (itemId: string, updatedFields: any) => {
        if (editingShiftId) {
            updateTaskMutation.mutate({ itemId, data: updatedFields });
        } else {
            setLocalChecklist((prev: any[]) => prev.map((item: any) => {
                if (item.checklist_item_id === itemId) {
                    return { ...item, ...updatedFields };
                }
                return item;
            }));
            setIsChecklistDirty(true);
        }
    };

    const handleDeleteTask = (itemId: string) => {
        if (editingShiftId) {
            deleteTaskMutation.mutate(itemId);
        } else {
            setLocalChecklist((prev: any[]) => prev.filter((item: any) => item.checklist_item_id !== itemId));
            setIsChecklistDirty(true);
            toast.success("Task removed locally");
        }
    };

    const handleAddShift = (notify = false, status?: 'draft' | 'published', opts: { skipHoursCheck?: boolean } = {}) => {
        if (readOnly) return;
        if (!shiftEmployee || !selectedDate) {
            toast.error(shiftEmployee ? "Please pick a date" : "Please select an employee and date");
            return;
        }

        // Ensure time format has leading zeros and proper mm format
        const formatTimeForPayload = (timeStr: string): string => {
            if (!timeStr) return "09:00";
            const parts = timeStr.split(':');
            if (parts.length >= 2) {
                const hrs = String(parseInt(parts[0]) || 0).padStart(2, '0');
                const mins = String(parseInt(parts[1]) || 0).padStart(2, '0');
                return `${hrs}:${mins}`;
            }
            return timeStr;
        };

        const formattedStart = formatTimeForPayload(shiftStart);
        const formattedEnd = formatTimeForPayload(shiftEnd);
        if (formattedStart === formattedEnd) {
            toast.error("Start and end time can't be the same.");
            return;
        }
        // An end at or before the start runs past midnight into the next day
        // (22:00 → 06:00). The dialog used to put both on the same date, which
        // the API rejected, so overnight shifts could not be saved (2.2).
        const times = buildShiftTimes(selectedDate, formattedStart, formattedEnd);

        // Editing a shift under way: moving its START to before now rewrites
        // what already happened, so it goes through a correction (with a
        // reason) instead of failing with "start in the past". Changing only
        // the end or the person is ordinary rostering and saves as usual.
        if (
            editingShiftId && currentEditingShift &&
            times.start_time !== normalizeLocalTimestamp(currentEditingShift.start_time) &&
            times.start_time < businessNow(businessTimezone)
        ) {
            if (canCorrectOn(selectedDate)) {
                openPastCorrection({
                    kind: "edit",
                    shift: currentEditingShift,
                    draft: { employeeId: shiftEmployee, date: selectedDate, start: formattedStart, end: formattedEnd, shiftType },
                });
                return;
            }
            toast.error("Cannot move a shift to start in the past.");
            return;
        }

        if (!editingShiftId && times.start_time < businessNow(businessTimezone)) {
            // Someone worked a shift nobody rostered: record it as a correction.
            if (canCorrectOn(selectedDate)) {
                openPastCorrection({ kind: "create", date: selectedDate, employeeId: shiftEmployee, start: formattedStart, end: formattedEnd, shiftType });
                return;
            }
            toast.error("Cannot create a shift that starts in the past.");
            return;
        }

        // Check approved leave — on the start day and, for an overnight shift,
        // the day it ends — then availability.
        const endDay = localDateOf(times.end_time);
        const leaveThatDay = leaveOn(shiftEmployee, selectedDate) ?? (endDay !== selectedDate ? leaveOn(shiftEmployee, endDay) : null);
        if (leaveThatDay) {
            toast.error(leaveBlockMessage(leaveThatDay));
            return;
        }
        const availRecord = availability.find((a) => a.employee_id === shiftEmployee && a.date === selectedDate);
        if (availRecord?.is_available === false) {
            toast.error("Employee is unavailable on this date");
            return;
        }
        // Available, but only for some hours: warn, and let the manager decide (9.22).
        if (!opts.skipHoursCheck && isOutsideAvailableHours(formattedStart, formattedEnd, availRecord?.available_from, availRecord?.available_to)) {
            const who = employeeName(employees.find((e) => e.employee_id === shiftEmployee));
            setConfirmRequest({
                title: "Outside available hours",
                message: `${who} is only available ${timeOfDay(availRecord.available_from)}–${timeOfDay(availRecord.available_to)} on this day. Roster ${formattedStart}–${formattedEnd} anyway?`,
                confirmLabel: "Roster anyway",
                onConfirm: () => handleAddShift(notify, status, { skipHoursCheck: true }),
            });
            return;
        }

        // Only fields the API reads (7.8). roster_start/roster_end are not
        // sent: the API grows a roster to the shift's own week (9.3).
        const payload: Record<string, unknown> = {
            employee_id: shiftEmployee,
            shift_date: selectedDate,
            start_time: times.start_time,
            end_time: times.end_time,
            shift_type: shiftType,
            notify,
        };
        // Only PUT reads shift_status (draft ⇄ published on an existing shift);
        // POST derives it from `notify`.
        if (editingShiftId) {
            const nextStatus = notify ? 'published' : status;
            if (nextStatus) payload.shift_status = nextStatus;
        }

        // Would this stretch an existing roster? Only when no roster holds the
        // date yet but one already covers part of its week.
        const week = weekBounds(selectedDate);
        const holder = rosters.find((r) => formatDate(r.start_date) <= selectedDate && formatDate(r.end_date) >= selectedDate);
        const stretched = holder ? null : rostersOverlapping(rosters, week.start, week.end)[0] ?? null;
        if (stretched) {
            setPendingShiftData(payload);
            setExpansionRoster(stretched);
            setExpansionOpen(true);
            return;
        }

        if (status === 'draft') {
            setIsSavingDraft(true);
        } else if (status === 'published' && !notify) {
            setIsSavingUpdate(true);
        } else {
            setIsSavingPublish(true);
        }

        if (editingShiftId) {
            updateShiftMutation.mutate(payload);
        } else {
            createShiftMutation.mutate(payload);
        }
    };

    const confirmExpansion = () => {
        if (!pendingShiftData) return;
        if (editingShiftId) {
            updateShiftMutation.mutate(pendingShiftData);
        } else {
            createShiftMutation.mutate(pendingShiftData);
        }
        setExpansionOpen(false);
        setPendingShiftData(null);
    };

    /** "Continue anyway" on an overlap: resend with force. Approved leave is still refused by the API. */
    const handleForceSchedule = () => {
        if (!pendingForcePayload) return;
        const payload = {
            ...pendingForcePayload,
            force: true
        };
        if (pendingForcePayload.__move) {
            const moveVars = { ...payload };
            delete moveVars.__move;
            moveShiftMutation.mutate(moveVars);
        } else if (isConflictEditing && editingShiftId) {
            updateShiftMutation.mutate(payload);
        } else {
            createShiftMutation.mutate(payload);
        }
        setConflictOpen(false);
    };

    const openAddShift = (date: string, empId = "", shift: any = null) => {
        // Supervisors can OPEN an existing shift to view it (read-only), but cannot
        // open the blank "add shift" dialog.
        if (readOnly && !shift) return;
        setSelectedDate(date);
        setShiftEmployee(empId);
        setActiveDialogTab("details");

        if (shift) {
            setEditingShiftId(shift.shift_id);
            const parseTime = (timeStr: string) => {
                if (!timeStr) return "09:00";
                if (timeStr.includes("T")) {
                    // Extract time directly from ISO string to avoid timezone conversion
                    // Format: 2026-03-10T14:30:00 -> 14:30
                    const extracted = timeStr.split('T')[1]?.substring(0, 5) || "09:00";
                    return extracted;
                }
                // If it's already HH:mm or HH:mm:ss, return first 5 chars
                const result = timeStr.substring(0, 5);
                return result;
            };

            const startTime = parseTime(shift.start_time);
            const endTime = parseTime(shift.end_time);

            const savedType = shift.shift_type || getShiftTypeFromTime(startTime);
            const autoDetectedType = getShiftTypeFromTime(startTime);
            const overridden = savedType !== autoDetectedType;

            setShiftStart(startTime);
            setShiftEnd(endTime);
            setShiftType(savedType);
            setIsShiftTypeOverridden(overridden);

            setInitialFormState({
                employee_id: empId,
                shift_date: date,
                start_time: startTime,
                end_time: endTime,
                shift_type: savedType
            });
        } else {
            setEditingShiftId(null);
            setInitialFormState(null);
            // Same default on the owner and manager rosters: next full hour
            // today on the business clock (never 23:00–23:00 — it runs past
            // midnight instead), otherwise 09:00–17:00 (7.9, 2.2).
            const defaults = defaultNewShiftTimes(date, businessNow(businessTimezone));
            setShiftStart(defaults.start);
            setShiftEnd(defaults.end);
            setShiftType("morning");
            setIsShiftTypeOverridden(false);

            setLocalChecklist([]);
            setIsChecklistDirty(false);
        }
        setAddShiftOpen(true);
    };

    const isDirty = useMemo(() => {
        if (!editingShiftId || !initialFormState) return true;
        return (
            shiftEmployee !== initialFormState.employee_id ||
            selectedDate !== initialFormState.shift_date ||
            shiftStart !== initialFormState.start_time ||
            shiftEnd !== initialFormState.end_time ||
            shiftType !== initialFormState.shift_type
        );
    }, [editingShiftId, initialFormState, shiftEmployee, selectedDate, shiftStart, shiftEnd, shiftType]);

    const shiftGrid = useMemo(() => {
        const grid: Record<string, Record<string, any[]>> = {};
        for (const s of shifts) {
            const empId = rowIdOf(s);
            const date = localDateOf(s.shift_date);
            if (!grid[empId]) grid[empId] = {};
            if (!grid[empId][date]) grid[empId][date] = [];
            grid[empId][date].push(s);
        }
        return grid;
    }, [shifts]);

    const activeEmployees = employees.filter((e: any) => e.status === "active");

    const conflictEmployee = employees.find(
        (e) => e.employee_id === pendingForcePayload?.employee_id
    );
    const conflictEmployeeName = conflictEmployee ? employeeName(conflictEmployee) : "Employee";

    /*
      The roster the view is about — only when exactly ONE roster touches the
      visible range. With several (a month over four weekly rosters) there is
      no single roster to delete, and roster actions are not offered (9.2).
    */
    const viewRoster = useMemo(() => singleRosterForRange(rosters, rangeStart, rangeEnd), [rosters, rangeStart, rangeEnd]);
    const viewRosterStart = viewRoster ? formatDate(viewRoster.start_date) : "";
    const viewRosterEnd = viewRoster ? formatDate(viewRoster.end_date) : "";
    // Every shift in the roster's own dates, unfiltered — "Delete Empty
    // Roster" used to appear when the FILTERED view showed none, and deleted
    // a roster that still had shifts (7.6).
    const { data: viewRosterRangeShifts, isFetching: isFetchingRosterShifts } = useQuery({
        queryKey: ["shifts", viewRosterStart, viewRosterEnd],
        queryFn: () => apiGet<Array<{ shift_id: string; shift_date: string; roster_id?: string | null }>>("/shift", { from: viewRosterStart, to: viewRosterEnd }),
        enabled: !!viewRoster && canDeleteRoster,
        staleTime: 0,
    });
    const viewRosterShiftCount = useMemo(() => {
        if (!viewRoster) return 0;
        const ids = new Set<string>();
        for (const s of [...(viewRosterRangeShifts ?? []), ...shifts]) {
            if (s.roster_id === viewRoster.roster_id || (localDateOf(s.shift_date) >= viewRosterStart && localDateOf(s.shift_date) <= viewRosterEnd)) ids.add(s.shift_id);
        }
        return ids.size;
    }, [viewRoster, viewRosterRangeShifts, shifts, viewRosterStart, viewRosterEnd]);
    const viewRosterIsEmpty = !!viewRoster && viewRosterRangeShifts !== undefined && !isFetchingRosterShifts && viewRosterShiftCount === 0;

    // Use explicit shift_status field for published check
    const isShiftPublished = useCallback((shift: any) => {
        return shift.shift_status === 'published';
    }, []);

    // ── Bulk selection + drag-and-drop handlers ──
    const toggleShiftSelected = useCallback((shiftId: string) => {
        setSelectedShiftIds(prev => prev.includes(shiftId) ? prev.filter(id => id !== shiftId) : [...prev, shiftId]);
    }, []);
    const clearShiftSelection = useCallback(() => setSelectedShiftIds([]), []);
    const selectedShifts = useMemo(
        () => shifts.filter((s: any) => selectedShiftIds.includes(s.shift_id)),
        [shifts, selectedShiftIds]
    );
    const selectedDraftCount = useMemo(
        () => selectedShifts.filter((s: any) => s.shift_status !== 'published').length,
        [selectedShifts]
    );

    /** Drop of a dragged shift card onto a grid cell: plain drop moves, Alt/Ctrl drop copies. */
    const handleShiftDrop = (e: React.DragEvent, targetEmpId: string, targetDate: string) => {
        e.preventDefault();
        const shiftId = getShiftDragId(e) || dragShiftId;
        setDragShiftId(null);
        setDropTarget(null);
        if (readOnly) return;
        const shift = shifts.find((s: any) => s.shift_id === shiftId);
        if (!shift) return;
        const sourceDate = localDateOf(shift.shift_date);
        if (shift.employee_id === targetEmpId && sourceDate === targetDate) return;
        if (isCopyDrop(e)) {
            copyShiftsMutation.mutate({ ids: [shift.shift_id], target_start: targetDate, employee_id: targetEmpId });
            return;
        }
        if (!canMoveShift(shift, businessNow(businessTimezone))) {
            toast.error("This shift has already ended and can no longer be moved.");
            return;
        }
        // Keeps its times and overnight span. No roster_start/roster_end: the
        // API grows the roster to the target day's week itself (9.3).
        const move = () => moveShiftMutation.mutate({ shiftId: shift.shift_id, employee_id: targetEmpId, ...moveShiftToDate(shift, targetDate) });
        const avail = availability.find((a) => a.employee_id === targetEmpId && a.date === targetDate);
        if (isOutsideAvailableHours(timeOfDay(shift.start_time), timeOfDay(shift.end_time), avail?.available_from, avail?.available_to)) {
            const who = employeeName(employees.find((x) => x.employee_id === targetEmpId));
            setConfirmRequest({
                title: "Outside available hours",
                message: `${who} is only available ${timeOfDay(avail.available_from)}–${timeOfDay(avail.available_to)} on this day. Move the shift anyway?`,
                confirmLabel: "Move anyway",
                onConfirm: move,
            });
            return;
        }
        move();
    };

    const statusSummary = useMemo(() => {
        let published = 0;
        let drafts = 0;
        let total = 0;
        let hiddenByFilter = 0;
        let totalHours = 0;
        let totalPublishedHours = 0;
        let totalDraftHours = 0;
        // The drafts the Publish button acts on — exactly the ones counted.
        const draftIds: string[] = [];

        for (const s of shifts) {
            const d = localDateOf(s.shift_date);
            if (d < rangeStart || d > rangeEnd) continue;
            // Count only rows on screen (open shifts and inactive staff
            // holding shifts have rows now) — but count the ones a filter
            // leaves out, so an empty summary can say why.
            if (!summaryRowIds.has(rowIdOf(s))) {
                hiddenByFilter++;
                continue;
            }

            total++;

            // Rostered hours from the stored timestamps, overnight included.
            const hours = shiftHours(s.start_time, s.end_time);
            if (hours > 0) {
                totalHours += hours;
                if (s.shift_status === 'published') {
                    totalPublishedHours += hours;
                } else {
                    totalDraftHours += hours;
                }
            }

            if (s.shift_status === 'published') {
                published++;
            } else {
                drafts++;
                draftIds.push(s.shift_id);
            }
        }
        return {
            total,
            hiddenByFilter,
            published,
            drafts,
            draftIds,
            modified: 0,
            allPublished: total > 0 && total === published,
            totalHours,
            totalPublishedHours,
            totalDraftHours
        };
    }, [shifts, rangeStart, rangeEnd, summaryRowIds]);

    /** Open the publish confirmation for exactly these drafts (null = the selection). */
    const openPublish = useCallback((ids: string[] | null) => {
        setPublishScopeIds(ids);
        setBulkPublishOpen(true);
    }, []);
    const publishDialogShifts = useMemo(
        () => publishScopeIds ? shifts.filter((s) => publishScopeIds.includes(s.shift_id)) : selectedShifts,
        [publishScopeIds, shifts, selectedShifts]
    );

    const [calendarMonth, setCalendarMonth] = useState(new Date());
    const [isCalendarOpen, setIsCalendarOpen] = useState(false);

    // A day picked on the calendar → the period holding it, by date-string
    // maths on the business calendar (§6, 7.10).
    const handleDateSelect = (date: Date) => {
        setOffset(offsetForDate(todayStr, rosterPeriod, dateKeyOfLocalDate(date), anchor));
        setIsCalendarOpen(false);
    };

    const dialogsJSX = (
        <>
            {/* Every dialog below acts on exactly the shifts it lists (7.4).
                Read-only (supervisors): no selection, copy, publish or delete (7.7). */}
            {!readOnly && (
                <ShiftSelectionBar
                    count={selectedShifts.length}
                    busy={copyShiftsMutation.isPending || bulkDeleteMutation.isPending || bulkPublishMutation.isPending}
                    onCopy={() => setCopySelectedOpen(true)}
                    draftCount={selectedDraftCount}
                    onPublish={() => openPublish(null)}
                    onDelete={canDeleteShift ? () => setBulkDeleteOpen(true) : undefined}
                    onClear={clearShiftSelection}
                />
            )}
            <CopySelectedDialog
                open={copySelectedOpen && !readOnly}
                onOpenChange={setCopySelectedOpen}
                shifts={selectedShifts}
                employees={activeEmployees}
                periods={periodOptions}
                currentOffset={offset}
                rosterPeriod={rosterPeriod}
                busy={copyShiftsMutation.isPending}
                onConfirm={({ target_start, employee_id }) => copyShiftsMutation.mutate({ ids: selectedShifts.map((s) => s.shift_id), target_start, employee_id })}
            />
            <BulkPublishDialog
                open={bulkPublishOpen && !readOnly}
                onOpenChange={(o) => { setBulkPublishOpen(o); if (!o) setPublishScopeIds(null); }}
                shifts={publishDialogShifts}
                busy={bulkPublishMutation.isPending}
                onConfirm={(draftIds) => bulkPublishMutation.mutate(draftIds)}
            />
            <RosterConfirmDialog request={confirmRequest} onClose={() => setConfirmRequest(null)} />
            {confirmDialog}
            <PastShiftCorrectionDialog
                target={pastCorrection}
                onClose={() => setPastCorrection(null)}
                policy={correctionPolicy}
                employees={activeEmployees}
                shiftTypes={dynamicRosterShiftTypes}
                today={todayStr}
            />
            <ShiftConflictDialog
                open={conflictOpen}
                onOpenChange={setConflictOpen}
                employeeName={conflictEmployeeName}
                conflict={conflictData}
                busy={createShiftMutation.isPending || updateShiftMutation.isPending || moveShiftMutation.isPending}
                onContinue={handleForceSchedule}
            />
            <BulkDeleteDialog
                open={bulkDeleteOpen && canDeleteShift}
                onOpenChange={setBulkDeleteOpen}
                shifts={selectedShifts}
                busy={bulkDeleteMutation.isPending}
                onConfirm={(ids) => bulkDeleteMutation.mutate(ids)}
            />
            <Dialog open={addShiftOpen} onOpenChange={setAddShiftOpen}>
                <DialogContent variant="sheet" className="sm:max-w-xl">
                    <Tabs value={activeDialogTab} onValueChange={setActiveDialogTab} className="flex flex-col flex-1 min-h-0 w-full">
                        <DialogHeader className={cn(sheetHeaderClass, "shrink-0 space-y-3 px-4 sm:px-6 pt-5 sm:pt-6 pb-3 border-b border-[hsl(var(--border))]/40")}>
                            <div className="space-y-1 pr-8 sm:pr-6">
                                <DialogTitle className="text-lg sm:text-xl font-bold flex flex-wrap items-center gap-2 text-slate-800">
                                    <span>{readOnly ? "View Shift" : editingShiftId ? "Edit Shift" : "Add New Shift"}</span>
                                    {editingShiftId && (
                                        <Badge variant="secondary" className={cn(
                                            "text-[10px] font-black uppercase tracking-widest px-2 py-0.5",
                                            shifts.find((s: any) => s.shift_id === editingShiftId)?.shift_status === 'published'
                                                ? "bg-emerald-100 text-emerald-700"
                                                : "bg-amber-100 text-amber-700"
                                        )}>
                                            {shifts.find((s: any) => s.shift_id === editingShiftId)?.shift_status || 'Draft'}
                                        </Badge>
                                    )}
                                </DialogTitle>
                                <DialogDescription className="text-xs text-slate-500">
                                    {readOnly ? "Viewing shift details and checklist (read-only)." : editingShiftId ? "Update shift details or manage its checklist." : "Assign a shift to an employee."}
                                </DialogDescription>
                            </div>

                            <TabsList className="grid w-full grid-cols-2 h-10 p-1 bg-slate-200/50 rounded-xl">
                                <TabsTrigger value="details" className="rounded-lg font-bold text-xs data-[state=active]:bg-white data-[state=active]:shadow-sm">
                                    <Clock size={14} className="mr-2" />
                                    Details
                                </TabsTrigger>
                                <TabsTrigger value="checklist" className="rounded-lg font-bold text-xs data-[state=active]:bg-white data-[state=active]:shadow-sm">
                                    <ClipboardList size={14} className="mr-2" />
                                    Checklist
                                    {displayChecklist.length > 0 && (
                                        <span className="ml-1.5 px-1.5 py-0.5 rounded-full bg-[hsl(var(--brand))] text-white text-[9px]">
                                            {displayChecklist.length}
                                        </span>
                                    )}
                                </TabsTrigger>
                            </TabsList>
                        </DialogHeader>

                        <TabsContent value="details" className="m-0 flex flex-col flex-1 min-h-0">
                            <DialogBody className="space-y-4 px-4 sm:px-6 py-4">
                                {editingShiftId && (
                                    <PastShiftNotice
                                        shift={currentEditingShift}
                                        policy={correctionPolicy}
                                        policyFailed={correctionPolicyFailed}
                                        nowLocal={businessNow(businessTimezone)}
                                        hidden={readOnly}
                                        onCorrect={() => currentEditingShift && openPastCorrection({ kind: "edit", shift: currentEditingShift })}
                                    />
                                )}
                                <Input
                                    label="Shift Date"
                                    type="date"
                                    value={selectedDate}
                                    onChange={(e) => setSelectedDate(e.target.value)}
                                    disabled={isEditingShiftLocked}
                                />
                                <EmployeeSearchPicker
                                    employees={activeEmployees}
                                    value={shiftEmployee}
                                    onChange={(id) => setShiftEmployee(id)}
                                    disabled={isEditingShiftLocked}
                                />

                                <div className="grid grid-cols-2 gap-3">
                                    <div className="space-y-1.5 relative">
                                        <label className="text-sm font-medium">Start Time</label>
                                        <button
                                            type="button"
                                            onClick={() => !isEditingShiftLocked && setIsStartDropdownOpen(!isStartDropdownOpen)}
                                            disabled={isEditingShiftLocked}
                                            className={cn(
                                                "flex h-10 w-full rounded-lg border border-[hsl(var(--input))] bg-transparent px-3 py-2 text-sm items-center justify-between focus:outline-none focus:ring-2 focus:ring-[hsl(var(--ring))]/20 focus:border-[hsl(var(--brand))]",
                                                isEditingShiftLocked && "opacity-50 cursor-not-allowed"
                                            )}
                                        >
                                            <span>{shiftStart}</span>
                                            <Clock size={14} className="text-[hsl(var(--muted-foreground))]" />
                                        </button>

                                        {isStartDropdownOpen && (
                                            <>
                                                <div className="fixed inset-0 z-60" onClick={() => setIsStartDropdownOpen(false)} />
                                                <div className="absolute top-full mb-2 left-0 w-full bg-[hsl(var(--card))] border border-[hsl(var(--border))] rounded-xl shadow-2xl z-61 overflow-hidden flex flex-col animate-in slide-in-from-bottom-2 duration-200">
                                                    <div className="p-2 border-b bg-[hsl(var(--muted))]/30 sticky top-0">
                                                        <input
                                                            autoFocus
                                                            type="text"
                                                            placeholder="Search..."
                                                            value={timeSearch}
                                                            onChange={e => setTimeSearch(e.target.value)}
                                                            className="w-full h-8 px-2 text-[10px] rounded-md border bg-[hsl(var(--background))]"
                                                        />
                                                    </div>
                                                    <div className="max-h-48 overflow-y-auto p-1" ref={el => {
                                                        if (el && !el.dataset.scrolled) {
                                                            const selected = el.querySelector('[data-selected="true"]');
                                                            if (selected) {
                                                                selected.scrollIntoView({ block: "center" });
                                                                el.dataset.scrolled = "true";
                                                            }
                                                        }
                                                    }}>
                                                        {(() => {
                                                            const filtered = TIME_OPTIONS.filter(t => t.includes(timeSearch));

                                                            return filtered.map(time => (
                                                                <button
                                                                    key={time}
                                                                    type="button"
                                                                    onClick={() => {
                                                                        setShiftStart(time);
                                                                        setIsStartDropdownOpen(false);
                                                                        setTimeSearch("");
                                                                    }}
                                                                    data-selected={shiftStart === time}
                                                                    className={cn(
                                                                        "w-full text-left px-3 py-2 text-xs rounded-lg transition-colors",
                                                                        shiftStart === time
                                                                            ? "bg-[hsl(var(--brand))] text-white"
                                                                            : "hover:bg-[hsl(var(--muted))] text-[hsl(var(--foreground))]"
                                                                    )}
                                                                >
                                                                    {time}
                                                                </button>
                                                            ));
                                                        })()}
                                                    </div>
                                                </div>
                                            </>
                                        )}
                                    </div>
                                    <div className="space-y-1.5 relative">
                                        <label className="text-sm font-medium">End Time</label>
                                        <button
                                            type="button"
                                            onClick={() => !isEditingShiftLocked && setIsEndDropdownOpen(!isEndDropdownOpen)}
                                            disabled={isEditingShiftLocked}
                                            className={cn(
                                                "flex h-10 w-full rounded-lg border border-[hsl(var(--input))] bg-transparent px-3 py-2 text-sm items-center justify-between focus:outline-none focus:ring-2 focus:ring-[hsl(var(--ring))]/20 focus:border-[hsl(var(--brand))]",
                                                isEditingShiftLocked && "opacity-50 cursor-not-allowed"
                                            )}
                                        >
                                            <span>
                                                {shiftEnd}
                                                {/* End at or before start = finishes the next morning (2.2). */}
                                                {isOvernightTimes(shiftStart, shiftEnd) && shiftStart !== shiftEnd && (
                                                    <span className="ml-1.5 text-xs font-semibold text-[hsl(var(--brand))]">(+1 day)</span>
                                                )}
                                            </span>
                                            <Clock size={14} className="text-[hsl(var(--muted-foreground))]" />
                                        </button>

                                        {isEndDropdownOpen && (
                                            <>
                                                <div className="fixed inset-0 z-60" onClick={() => setIsEndDropdownOpen(false)} />
                                                <div className="absolute top-full mb-2 left-0 w-full bg-[hsl(var(--card))] border border-[hsl(var(--border))] rounded-xl shadow-2xl z-61 overflow-hidden flex flex-col animate-in slide-in-from-bottom-2 duration-200">
                                                    <div className="p-2 border-b bg-[hsl(var(--muted))]/30 sticky top-0">
                                                        <input
                                                            autoFocus
                                                            type="text"
                                                            placeholder="Search..."
                                                            value={timeSearch}
                                                            onChange={e => setTimeSearch(e.target.value)}
                                                            className="w-full h-8 px-2 text-[10px] rounded-md border bg-[hsl(var(--background))]"
                                                        />
                                                    </div>
                                                    <div className="max-h-48 overflow-y-auto p-1" ref={el => {
                                                        if (el && !el.dataset.scrolled) {
                                                            const selected = el.querySelector('[data-selected="true"]');
                                                            if (selected) {
                                                                selected.scrollIntoView({ block: "center" });
                                                                el.dataset.scrolled = "true";
                                                            }
                                                        }
                                                    }}>
                                                        {(() => {
                                                            const filtered = TIME_OPTIONS.filter(t => t.includes(timeSearch));

                                                            return filtered.map(time => (
                                                                <button
                                                                    key={time}
                                                                    type="button"
                                                                    onClick={() => {
                                                                        setShiftEnd(time);
                                                                        setIsEndDropdownOpen(false);
                                                                        setTimeSearch("");
                                                                    }}
                                                                    data-selected={shiftEnd === time}
                                                                    className={cn(
                                                                        "w-full text-left px-3 py-2 text-xs rounded-lg transition-colors",
                                                                        shiftEnd === time
                                                                            ? "bg-[hsl(var(--brand))] text-white"
                                                                            : "hover:bg-[hsl(var(--muted))] text-[hsl(var(--foreground))]"
                                                                    )}
                                                                >
                                                                    {time}
                                                                </button>
                                                            ));
                                                        })()}
                                                    </div>
                                                </div>
                                            </>
                                        )}
                                    </div>
                                </div>

                                <div className="grid grid-cols-2 gap-3 items-center">
                                    <div className="space-y-1.5 bg-[hsl(var(--brand-light))]/10 p-3 rounded-xl border border-[hsl(var(--brand))]/10">
                                        <label className="text-[10px] font-black uppercase text-[hsl(var(--muted-foreground))] tracking-widest block mb-1">Shift Type</label>
                                        <button
                                            type="button"
                                            onClick={() => setIsShiftTypeModalOpen(true)}
                                            className="w-full flex items-center justify-between text-left focus:outline-none hover:opacity-85 transition-opacity"
                                        >
                                            <div className="flex items-center gap-2">
                                                <Clock size={14} className="text-[hsl(var(--brand))]" />
                                                <span className="text-sm font-bold capitalize text-[hsl(var(--foreground))]">
                                                    {shiftType}
                                                    {isShiftTypeOverridden && <span className="ml-1 text-[9px] font-black text-[hsl(var(--brand))] uppercase tracking-wider bg-[hsl(var(--brand-light))]/40 px-1.5 py-0.5 rounded">Custom</span>}
                                                </span>
                                            </div>
                                            <ChevronDown size={14} className="text-slate-400" />
                                        </button>
                                    </div>
                                    <div className="space-y-1.5 bg-[hsl(var(--muted))]/30 p-3 rounded-xl border border-[hsl(var(--border))]">
                                        <label className="text-[10px] font-black uppercase text-[hsl(var(--muted-foreground))] tracking-widest block mb-1">Total Hours</label>
                                        <div className="flex items-center gap-2">
                                            <FileText size={14} className="text-[hsl(var(--muted-foreground))]" />
                                            <span className="text-sm font-bold text-[hsl(var(--foreground))]">{formatDurationHours(calculateShiftDuration(shiftStart, shiftEnd))}</span>
                                        </div>
                                    </div>
                                </div>
                            </DialogBody>

                            <DialogFooter className="shrink-0 px-4 sm:px-6 py-3.5 sm:py-4 border-t border-[hsl(var(--border))]/40 flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2.5">
                                <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 sm:gap-2 w-full sm:w-auto empty:hidden">
                                    {editingShiftId && !readOnly && canDeleteShift && (
                                        <Button
                                            variant="outline"
                                            disabled={isEditingShiftLocked}
                                            className="h-11 sm:h-10 w-full sm:w-auto rounded-xl text-[hsl(var(--danger))] border-[hsl(var(--danger))]/20 hover:bg-[hsl(var(--danger))]/10 disabled:opacity-30"
                                            onClick={() => setDeleteConfirmOpen(true)}
                                            loading={deleteShiftMutation.isPending}
                                        >
                                            <Trash2 size={16} className="mr-2" /> Delete
                                        </Button>
                                    )}
                                </div>
                                <div className="flex flex-col-reverse sm:flex-row sm:items-center gap-2.5 sm:gap-2 w-full sm:w-auto">
                                    {readOnly ? (
                                        <Button className="h-11 sm:h-10 w-full sm:w-auto rounded-xl" variant="outline" onClick={() => setAddShiftOpen(false)}>Close</Button>
                                    ) : !editingShiftId ? (
                                        <>
                                            <Button className="h-11 sm:h-10 w-full sm:w-auto rounded-xl" variant="outline" onClick={() => setAddShiftOpen(false)} disabled={isSavingDraft || isSavingPublish || isSavingUpdate}>Cancel</Button>
                                            <Button
                                                variant="outline"
                                                className="h-11 sm:h-10 w-full sm:w-auto rounded-xl border-[hsl(var(--brand))]/30 text-[hsl(var(--brand))] hover:bg-[hsl(var(--brand))]/10"
                                                onClick={() => handleAddShift(false, 'draft')}
                                                loading={isSavingDraft}
                                                disabled={isSavingDraft || isSavingPublish || isSavingUpdate}
                                            >
                                                Save Draft
                                            </Button>
                                            <Button
                                                onClick={() => handleAddShift(true, 'published')}
                                                loading={isSavingPublish}
                                                disabled={isSavingDraft || isSavingPublish || isSavingUpdate}
                                                className="h-11 sm:h-10 w-full sm:w-auto rounded-xl bg-[hsl(var(--brand))] text-white hover:bg-[hsl(var(--brand-hover))]"
                                            >
                                                <Bell size={14} className="mr-2" /> Save & Publish
                                            </Button>
                                        </>
                                    ) : (
                                        <>
                                            {isCurrentShiftDraft ? (
                                                <>
                                                    <Button
                                                        variant="outline"
                                                        className="h-11 sm:h-10 w-full sm:w-auto rounded-xl border-[hsl(var(--brand))]/30 text-[hsl(var(--brand))] hover:bg-[hsl(var(--brand))]/10"
                                                        onClick={() => handleAddShift(false, 'draft')}
                                                        loading={isSavingDraft}
                                                        disabled={!isDirty || isEditingShiftLocked || isSavingDraft || isSavingPublish || isSavingUpdate}
                                                    >
                                                        Update
                                                    </Button>
                                                    <Button
                                                        onClick={() => handleAddShift(true, 'published')}
                                                        loading={isSavingPublish}
                                                        disabled={isEditingShiftLocked || isSavingDraft || isSavingPublish || isSavingUpdate}
                                                        className="h-11 sm:h-10 w-full sm:w-auto rounded-xl bg-[hsl(var(--brand))] text-white hover:bg-[hsl(var(--brand-hover))]"
                                                    >
                                                        <Bell size={14} className="mr-2" /> Publish
                                                    </Button>
                                                </>
                                            ) : (
                                                <>
                                                    <Button
                                                        variant="outline"
                                                        className="h-11 sm:h-10 w-full sm:w-auto rounded-xl border-[hsl(var(--brand))]/30 text-[hsl(var(--brand))] hover:bg-[hsl(var(--brand))]/10"
                                                        onClick={async () => {
                                                            if (currentEditingShift?.shift_status === 'published' && !(await confirm({
                                                                title: "Move this shift back to draft?",
                                                                description: "Staff will no longer see this shift until you publish it again.",
                                                                confirmLabel: "Save as draft",
                                                                variant: "warning",
                                                            }))) return;
                                                            handleAddShift(false, 'draft');
                                                        }}
                                                        loading={isSavingDraft}
                                                        disabled={isEditingShiftLocked || isSavingDraft || isSavingPublish || isSavingUpdate}
                                                    >
                                                        Save as Draft
                                                    </Button>
                                                    <Button
                                                        variant="outline"
                                                        className="h-11 sm:h-10 w-full sm:w-auto rounded-xl border-[hsl(var(--brand))]/30 text-[hsl(var(--brand))] hover:bg-[hsl(var(--brand))]/10"
                                                        onClick={() => handleAddShift(false, 'published')}
                                                        loading={isSavingUpdate}
                                                        disabled={!isDirty || isEditingShiftLocked || isSavingDraft || isSavingPublish || isSavingUpdate}
                                                    >
                                                        Update
                                                    </Button>
                                                    {isDirty && (
                                                        <Button
                                                            onClick={() => handleAddShift(true, 'published')}
                                                            loading={isSavingPublish}
                                                            disabled={isEditingShiftLocked || isSavingDraft || isSavingPublish || isSavingUpdate}
                                                            className="h-11 sm:h-10 w-full sm:w-auto rounded-xl bg-[hsl(var(--brand))] text-white hover:bg-[hsl(var(--brand-hover))]"
                                                        >
                                                            <Bell size={14} className="mr-2" /> Publish Update
                                                        </Button>
                                                    )}
                                                </>
                                            )}
                                        </>
                                    )}
                                </div>
                            </DialogFooter>
                        </TabsContent>

                        <TabsContent value="checklist" className="m-0 flex flex-col min-h-0 h-[min(30rem,calc(92dvh-12rem))]">
                            <div className="px-4 sm:px-6 py-4 flex-1 min-h-0 flex flex-col overflow-hidden">
                                <div className="flex items-center justify-between gap-3 mb-3.5 shrink-0 min-w-0">
                                    <div className="flex items-center gap-2 min-w-0">
                                        <h3 className="font-bold text-sm text-slate-800 tracking-tight truncate">
                                            {isTemplatesPanelOpen ? "Templates Library" : "Tasks Snapshot"}
                                        </h3>
                                        {!isTemplatesPanelOpen && shiftChecklist.length > 0 && (
                                            <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-600 tabular-nums shrink-0">
                                                {shiftChecklist.length}
                                            </span>
                                        )}
                                    </div>
                                    <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar scroll-smooth py-0.5 shrink-0">
                                        <div className="relative group/tip inline-flex">
                                            <Button
                                                type="button"
                                                variant={isTemplatesPanelOpen ? "secondary" : "outline"}
                                                size="icon"
                                                className={cn(
                                                    "h-8 w-8 rounded-lg transition-all duration-150 shrink-0",
                                                    isTemplatesPanelOpen
                                                        ? "bg-slate-100 text-slate-900 border-slate-200 hover:bg-slate-200"
                                                        : "text-slate-600 hover:text-slate-900 hover:bg-slate-100 border-slate-200"
                                                )}
                                                aria-label={isTemplatesPanelOpen ? "Back to Tasks" : "Attach Template"}
                                                title={isTemplatesPanelOpen ? "Back to Tasks" : "Attach Template"}
                                                onClick={() => {
                                                    if (!isTemplatesPanelOpen) {
                                                        setCollapsedTemplateCategories({});
                                                    }
                                                    setIsTemplatesPanelOpen(!isTemplatesPanelOpen);
                                                }}
                                                disabled={isEditingShiftLocked}
                                            >
                                                {isTemplatesPanelOpen ? (
                                                    <ChevronLeft size={16} />
                                                ) : (
                                                    <ClipboardList size={16} />
                                                )}
                                            </Button>
                                            <div className="pointer-events-none absolute top-full left-1/2 -translate-x-1/2 mt-1.5 z-50 hidden md:group-hover/tip:flex flex-col items-center">
                                                <div className="w-1.5 h-1.5 bg-slate-900 rotate-45 -mb-1" />
                                                <span className="px-2 py-1 text-[10px] font-bold tracking-wide text-white bg-slate-900 rounded-md shadow-lg whitespace-nowrap">
                                                    {isTemplatesPanelOpen ? "Back to Tasks" : "Attach Template"}
                                                </span>
                                            </div>
                                        </div>

                                        {!isTemplatesPanelOpen && (
                                            <div className="relative group/tip inline-flex">
                                                <Button
                                                    type="button"
                                                    size="icon"
                                                    className="h-8 w-8 rounded-lg bg-[hsl(var(--brand))] hover:bg-[hsl(var(--brand))]/90 text-white shadow-sm shrink-0"
                                                    aria-label="Add Task"
                                                    title="Add Task"
                                                    onClick={() => setIsAddTaskOpen(true)}
                                                    disabled={isEditingShiftLocked}
                                                >
                                                    <Plus size={16} strokeWidth={2.5} />
                                                </Button>
                                                <div className="pointer-events-none absolute top-full left-1/2 -translate-x-1/2 mt-1.5 z-50 hidden md:group-hover/tip:flex flex-col items-center">
                                                    <div className="w-1.5 h-1.5 bg-slate-900 rotate-45 -mb-1" />
                                                    <span className="px-2 py-1 text-[10px] font-bold tracking-wide text-white bg-slate-900 rounded-md shadow-lg whitespace-nowrap">
                                                        Add Task
                                                    </span>
                                                </div>
                                            </div>
                                        )}

                                        {!isTemplatesPanelOpen && !shiftChecklist.some((i: any) => i.item_type === 'sales_entry') && (
                                            <div className="relative group/tip inline-flex">
                                                <Button
                                                    type="button"
                                                    size="icon"
                                                    variant="outline"
                                                    className="h-8 w-8 rounded-lg text-[hsl(var(--brand))] hover:text-[hsl(var(--brand))] border-[hsl(var(--brand))]/30 bg-[hsl(var(--brand))]/4 hover:bg-[hsl(var(--brand))]/10 shrink-0 relative"
                                                    aria-label="Sales Entry"
                                                    title="Sales Entry"
                                                    disabled={isEditingShiftLocked || addTaskMutation.isPending}
                                                    onClick={() => addTaskMutation.mutate({
                                                        task_text: SALES_ENTRY_DEFAULT_TEXT,
                                                        instructions: SALES_ENTRY_DEFAULT_INSTRUCTIONS,
                                                        is_required: true,
                                                        item_type: 'sales_entry',
                                                    })}
                                                >
                                                    <Receipt size={15} />
                                                    {isNewFeature("sales_entry") && <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-[hsl(var(--brand))] ring-2 ring-white" />}
                                                </Button>
                                                <div className="pointer-events-none absolute top-full right-0 mt-1.5 z-50 hidden md:group-hover/tip:flex flex-col items-end">
                                                    <div className="w-1.5 h-1.5 bg-slate-900 rotate-45 -mb-1 mr-3" />
                                                    <span className="px-2 py-1 text-[10px] font-bold tracking-wide text-white bg-slate-900 rounded-md shadow-lg whitespace-nowrap flex items-center gap-1.5">
                                                        <span>Sales Entry</span>
                                                        {isNewFeature("sales_entry") && <span className="px-1 py-0.5 rounded bg-[hsl(var(--brand))] text-[8px] font-black uppercase text-white leading-none">NEW</span>}
                                                    </span>
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                </div>

                                <div className="flex-1 min-h-0 flex gap-4 overflow-hidden">
                                    {/* Left pane: Checklist dropzone & tasks list */}
                                    <div
                                        className={cn(
                                            "flex-1 flex flex-col min-w-0 transition-all duration-200 rounded-2xl p-1 relative",
                                            isTemplatesPanelOpen ? "hidden" : "flex",
                                            isDraggingOverChecklist ? "bg-slate-50/80 border-2 border-dashed border-[hsl(var(--brand))]/30 scale-[0.99]" : "border-2 border-transparent",
                                            attachTemplateMutation.isPending && "pointer-events-none opacity-60"
                                        )}
                                        onDragOver={(e) => {
                                            if (isEditingShiftLocked || attachTemplateMutation.isPending) return;
                                            e.preventDefault();
                                            setIsDraggingOverChecklist(true);
                                        }}
                                        onDragLeave={() => {
                                            if (isEditingShiftLocked || attachTemplateMutation.isPending) return;
                                            setIsDraggingOverChecklist(false);
                                        }}
                                        onDrop={(e) => {
                                            if (isEditingShiftLocked || attachTemplateMutation.isPending) return;
                                            e.preventDefault();
                                            setIsDraggingOverChecklist(false);
                                            const templateId = e.dataTransfer.getData("text/plain");
                                            if (templateId) {
                                                console.log('[RosterPage] Template dropped:', templateId);
                                                handleAttachTemplate(templateId);
                                            }
                                        }}
                                    >
                                        {isDraggingOverChecklist && !isEditingShiftLocked && (
                                            <div className="absolute inset-0 bg-[hsl(var(--brand))]/5 pointer-events-none rounded-xl flex flex-col items-center justify-center gap-2 z-10 animate-fade-in">
                                                <div className="w-10 h-10 rounded-full bg-[hsl(var(--brand))]/10 flex items-center justify-center text-[hsl(var(--brand))]">
                                                    <ClipboardList size={20} />
                                                </div>
                                                <span className="text-xs font-bold text-[hsl(var(--brand))]">Drop template to attach</span>
                                            </div>
                                        )}
                                        {attachTemplateMutation.isPending && (
                                            <div className="absolute inset-0 bg-white/70 pointer-events-none rounded-xl flex flex-col items-center justify-center gap-2 z-10 animate-fade-in">
                                                <RefreshCcw size={20} className="text-[hsl(var(--brand))] animate-spin" />
                                                <span className="text-[10px] font-bold text-slate-500">Attaching template...</span>
                                            </div>
                                        )}

                                        <div className="flex-1 overflow-y-auto space-y-2 pr-1 custom-scrollbar">
                                            {isLoadingChecklist ? (
                                                <div className="space-y-2 py-4">
                                                    {[1, 2, 3].map(i => <div key={i} className="h-12 bg-slate-50 rounded-xl animate-pulse" />)}
                                                </div>
                                            ) : displayChecklist.length === 0 ? (
                                                <div className="flex flex-col items-center justify-center py-12 text-center bg-slate-50 rounded-2xl border-2 border-dashed border-slate-100 h-full min-h-55">
                                                    <ClipboardList size={32} className="text-slate-300 mb-2" />
                                                    <p className="text-xs font-bold text-slate-400">No tasks for this shift yet.</p>
                                                    <p className="text-[10px] text-slate-400 max-w-45 mt-1">Add tasks manually or attach a template.</p>
                                                </div>
                                            ) : (
                                                groupedChecklist.map((group) => {
                                                    const isCollapsed = collapsedGroups[group.id] === true;
                                                    return (
                                                        <div key={group.id} className="border border-slate-100 rounded-2xl overflow-hidden shadow-sm bg-white mb-3">
                                                            <div className="w-full flex items-center justify-between px-4 py-2 bg-slate-50/50 hover:bg-slate-50 transition-colors border-b border-slate-100/50">
                                                                <button
                                                                    type="button"
                                                                    onClick={() => toggleGroup(group.id)}
                                                                    className="flex-1 flex items-center justify-between text-left focus:outline-none pr-4 py-1.5"
                                                                >
                                                                    <div className="flex items-center gap-2">
                                                                        <span className="text-xs font-black uppercase text-slate-700 tracking-wider">
                                                                            {group.name}
                                                                        </span>
                                                                        <Badge variant="secondary" className="bg-slate-200/50 text-slate-600 text-[9px] font-black tracking-tight px-1.5 py-0.5 rounded-full">
                                                                            {group.items.length}
                                                                        </Badge>
                                                                    </div>
                                                                </button>
                                                                <div className="flex items-center gap-1 shrink-0">
                                                                    {group.id !== 'custom' && (
                                                                        <Button
                                                                            type="button"
                                                                            variant="ghost"
                                                                            size="icon"
                                                                            className="h-7 w-7 text-red-500 md:text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                                                                            onClick={async (e) => {
                                                                                e.stopPropagation();
                                                                                if (!(await confirm({
                                                                                    title: `Remove "${group.name}" tasks from this shift?`,
                                                                                    description: "Every task from this template will be taken off the shift's checklist. You can attach the template again later.",
                                                                                    confirmLabel: "Remove tasks",
                                                                                    variant: "danger",
                                                                                }))) return;
                                                                                handleRemoveTemplateTasks(group.id);
                                                                            }}
                                                                            disabled={isEditingShiftLocked}
                                                                            title="Remove template tasks"
                                                                            aria-label="Remove template tasks"
                                                                        >
                                                                            <Trash2 size={14} />
                                                                        </Button>
                                                                    )}
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => toggleGroup(group.id)}
                                                                        className="h-7 w-7 flex items-center justify-center text-slate-400 hover:bg-slate-100 rounded-lg transition-colors focus:outline-none"
                                                                    >
                                                                        <ChevronDown
                                                                            size={16}
                                                                            className={cn("transition-transform duration-200", isCollapsed ? "" : "rotate-180")}
                                                                        />
                                                                    </button>
                                                                </div>
                                                            </div>

                                                            {!isCollapsed && (
                                                                <div className="p-3 space-y-2 bg-white divide-y divide-slate-50">
                                                                    {group.items.map((item) => (
                                                                        <div key={item.checklist_item_id} className={cn("group flex items-center gap-3 py-2.5 bg-white border border-transparent rounded-xl hover:border-[hsl(var(--brand))]/10 px-2 transition-all", item.item_type === 'sales_entry' && SALES_ENTRY_ROW_CLASS)}>
                                                                            <div className={cn(
                                                                                "w-5 h-5 rounded-full flex items-center justify-center shrink-0 border-2 transition-all",
                                                                                item.status === 'done' ? "bg-emerald-500 border-emerald-500 text-white" : "border-slate-200 text-slate-100"
                                                                            )}>
                                                                                {item.status === 'done' ? <Check size={12} strokeWidth={4} /> : <div className="w-1.5 h-1.5 rounded-full bg-slate-200" />}
                                                                            </div>

                                                                            <div className="flex-1 min-w-0">
                                                                                {/* Plain text on a phone. The global rule forces every input to 16px
                                                                                there (to stop iOS zooming), which made a 12px bold task name
                                                                                render as a 16px bold heading in a row built for something
                                                                                smaller. Renaming stays on desktop and in Task Management. */}
                                                                                {isMobile ? (
                                                                                    <p className="text-sm font-semibold leading-snug text-slate-700 wrap-break-word">{item.task_text}</p>
                                                                                ) : (
                                                                                    <input
                                                                                        className="w-full bg-transparent border-none font-bold text-xs p-0 focus:ring-0 text-slate-700 placeholder-slate-400"
                                                                                        defaultValue={item.task_text}
                                                                                        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                                                                                        onBlur={(e) => {
                                                                                            if (e.target.value !== item.task_text) {
                                                                                                handleUpdateTask(item.checklist_item_id, { task_text: e.target.value });
                                                                                            }
                                                                                        }}
                                                                                        disabled={isEditingShiftLocked}
                                                                                    />
                                                                                )}
                                                                                {item.instructions && (() => {
                                                                                    const display = item.instructions.replace(/\s*\[category_id:[^\]]+\]\s*/gi, '').trim();
                                                                                    return display ? (
                                                                                        <p className="text-[9px] text-slate-400 mt-0.5 leading-none font-medium">{display}</p>
                                                                                    ) : null;
                                                                                })()}
                                                                                <TaskCompletedBy task={item} className="text-[9px] leading-none" />
                                                                                {item.item_type === 'sales_entry' && (
                                                                                    <>
                                                                                        <SalesEntryChip className="mt-1" />
                                                                                        <SalesEntryCompact shiftId={item.shift_id} itemId={item.checklist_item_id} />
                                                                                    </>
                                                                                )}
                                                                                {item.item_type === 'compliance_log' && (
                                                                                    item.compliance_submission_id ? (
                                                                                        <button
                                                                                            type="button"
                                                                                            onClick={(e) => {
                                                                                                e.stopPropagation();
                                                                                                setViewingLog({
                                                                                                    templateId: item.compliance_template_id,
                                                                                                    itemId: item.checklist_item_id,
                                                                                                    submissionId: item.compliance_submission_id,
                                                                                                });
                                                                                            }}
                                                                                            className="mt-1 block text-[10px] font-bold text-[hsl(var(--brand))] hover:underline"
                                                                                        >
                                                                                            View submitted log →
                                                                                        </button>
                                                                                    ) : (
                                                                                        <p className="mt-1 text-[10px] font-medium text-slate-400">Compliance log · not submitted yet</p>
                                                                                    )
                                                                                )}
                                                                                {isOrderTaskItem(item) && (() => {
                                                                                    const placed = orderReportForTask(item);
                                                                                    return placed ? (
                                                                                        <button
                                                                                            type="button"
                                                                                            onClick={(e) => { e.stopPropagation(); setViewingOrder(placed); }}
                                                                                            className="mt-1 block text-[10px] font-bold text-[hsl(var(--brand))] hover:underline"
                                                                                        >
                                                                                            View submitted order →
                                                                                        </button>
                                                                                    ) : (
                                                                                        <p className="mt-1 text-[10px] font-medium text-slate-400">Order · not placed yet</p>
                                                                                    );
                                                                                })()}
                                                                            </div>

                                                                            <div className="flex items-center gap-3 shrink-0">
                                                                                {/* Sales Entry is always required (the task route refuses to make it
                                                                                    optional), so it gets no Required switch. */}
                                                                                {item.item_type !== 'sales_entry' && (
                                                                                <div className="flex flex-col items-center">
                                                                                    <span className="text-[8px] font-black uppercase text-slate-400 mb-0.5 tracking-wider">Req</span>
                                                                                    <Switch
                                                                                        checked={item.is_required}
                                                                                        onCheckedChange={(val) => {
                                                                                            handleUpdateTask(item.checklist_item_id, { is_required: val });
                                                                                        }}
                                                                                        className="scale-[0.55] data-[state=checked]:bg-[hsl(var(--brand))]"
                                                                                        disabled={isEditingShiftLocked}
                                                                                    />
                                                                                </div>
                                                                                )}
                                                                                <Button
                                                                                    type="button"
                                                                                    variant="ghost"
                                                                                    size="icon"
                                                                                    className="h-7 w-7 rounded-full text-red-500 md:text-slate-300 hover:text-red-600 hover:bg-red-50 opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-all shrink-0"
                                                                                    onClick={async () => {
                                                                                        if (!(await confirm({
                                                                                            title: item.task_text ? `Delete "${item.task_text}"?` : "Delete this task?",
                                                                                            description: "This task will be removed from the shift's checklist. This cannot be undone.",
                                                                                            confirmLabel: "Delete task",
                                                                                            variant: "danger",
                                                                                        }))) return;
                                                                                        handleDeleteTask(item.checklist_item_id);
                                                                                    }}
                                                                                    disabled={isEditingShiftLocked}
                                                                                    title="Delete task"
                                                                                    aria-label="Delete task"
                                                                                >
                                                                                    <Trash2 size={14} />
                                                                                </Button>
                                                                            </div>
                                                                        </div>
                                                                    ))}
                                                                </div>
                                                            )}
                                                        </div>
                                                    );
                                                })
                                            )}
                                        </div>
                                    </div>

                                    {/* Right pane: Scrollable and searchable templates sidebar */}
                                    {isTemplatesPanelOpen && (
                                        <div className={cn(
                                            "w-full flex flex-col h-full overflow-hidden animate-in slide-in-from-right-3 duration-200",
                                            attachTemplateMutation.isPending && "pointer-events-none opacity-50"
                                        )}>
                                            <span className="text-[10px] font-black uppercase text-slate-400 tracking-widest block mb-2 shrink-0">Templates List</span>
                                            <div className="relative mb-2 shrink-0">
                                                <input
                                                    type="text"
                                                    placeholder="Search templates..."
                                                    value={templateSearchQuery}
                                                    onChange={(e) => setTemplateSearchQuery(e.target.value)}
                                                    className="w-full h-8 px-2.5 text-xs rounded-lg border border-slate-200 bg-white focus:outline-none focus:ring-1 focus:ring-[hsl(var(--brand))] focus:border-[hsl(var(--brand))]"
                                                />
                                            </div>

                                            {/* Auto-filter Toggle checkbox */}
                                            <div className="flex items-center justify-between mb-2 shrink-0 px-1">
                                                <label className="flex items-center gap-1.5 cursor-pointer select-none text-[10px] font-bold text-slate-500 hover:text-slate-700">
                                                    <input
                                                        type="checkbox"
                                                        checked={isAutoFilterEnabled}
                                                        onChange={(e) => setIsAutoFilterEnabled(e.target.checked)}
                                                        className="h-3.5 w-3.5 rounded border-slate-300 text-[hsl(var(--brand))] focus:ring-[hsl(var(--brand))]"
                                                    />
                                                    Filter by shift ({shiftType})
                                                </label>
                                            </div>

                                            <div className="flex-1 overflow-y-auto space-y-4 pr-1 custom-scrollbar">
                                                {filteredTemplates.length === 0 ? (
                                                    <div className="p-3 text-center text-xs text-slate-400">No templates found</div>
                                                ) : (
                                                    CATEGORIES.map(cat => {
                                                        const catTemplates = templatesByCategory[cat.id] || [];
                                                        if (catTemplates.length === 0) return null;
                                                        const isCollapsed = collapsedTemplateCategories[cat.id] !== false;
                                                        return (
                                                            <div key={cat.id} className="space-y-1.5">
                                                                <button
                                                                    type="button"
                                                                    onClick={() => toggleTemplateCategory(cat.id)}
                                                                    className="w-full px-1.5 text-[9px] font-black uppercase tracking-wider text-slate-400 hover:text-slate-600 bg-slate-100/60 hover:bg-slate-200/40 py-1 rounded flex items-center justify-between transition-colors focus:outline-none"
                                                                >
                                                                    <div className="flex items-center gap-1">
                                                                        {isCollapsed ? <ChevronRight size={10} strokeWidth={3} /> : <ChevronDown size={10} strokeWidth={3} />}
                                                                        <span>{cat.label}</span>
                                                                    </div>
                                                                    <span className="text-[8px] bg-slate-200 text-slate-600 px-1 rounded">{catTemplates.length}</span>
                                                                </button>

                                                                {!isCollapsed && (
                                                                    <div className="space-y-1.5 pl-0.5 animate-in fade-in-5 duration-150">
                                                                        {catTemplates.map(t => (
                                                                            <div
                                                                                key={t.template_id}
                                                                                draggable={!isEditingShiftLocked}
                                                                                onDragStart={(e) => {
                                                                                    if (isEditingShiftLocked) return;
                                                                                    e.dataTransfer.setData("text/plain", t.template_id);
                                                                                    e.dataTransfer.effectAllowed = "copy";
                                                                                }}
                                                                                onClick={() => {
                                                                                    if (isEditingShiftLocked) return;
                                                                                    console.log('[RosterPage] Template clicked:', t.name);
                                                                                    handleAttachTemplate(t.template_id);
                                                                                }}
                                                                                className="group flex items-center justify-between px-2.5 py-2 text-xs font-bold text-slate-700 bg-slate-50 hover:bg-[hsl(var(--brand-light))]/60 border border-slate-100 hover:border-[hsl(var(--brand))]/20 rounded-xl cursor-grab active:cursor-grabbing transition-all select-none"
                                                                            >
                                                                                <div className="flex items-center gap-1.5 min-w-0">
                                                                                    <div className="text-slate-300 group-hover:text-[hsl(var(--brand))]/40 shrink-0">
                                                                                        <svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor">
                                                                                            <circle cx="2" cy="2" r="1" />
                                                                                            <circle cx="2" cy="5" r="1" />
                                                                                            <circle cx="2" cy="8" r="1" />
                                                                                            <circle cx="5" cy="2" r="1" />
                                                                                            <circle cx="5" cy="5" r="1" />
                                                                                            <circle cx="5" cy="8" r="1" />
                                                                                        </svg>
                                                                                    </div>
                                                                                    <span className="truncate pr-1">{t.name}</span>
                                                                                </div>
                                                                                <Button
                                                                                    type="button"
                                                                                    variant="ghost"
                                                                                    size="icon"
                                                                                    className="h-5 w-5 rounded-md text-slate-400 hover:text-[hsl(var(--brand))] hover:bg-white shrink-0"
                                                                                    onClick={(e) => {
                                                                                        e.stopPropagation();
                                                                                        handleAttachTemplate(t.template_id);
                                                                                    }}
                                                                                    disabled={isEditingShiftLocked}
                                                                                >
                                                                                    <Plus size={12} strokeWidth={3} />
                                                                                </Button>
                                                                            </div>
                                                                        ))}
                                                                    </div>
                                                                )}
                                                            </div>
                                                        );
                                                    })
                                                )}
                                            </div>
                                            <div className="mt-2 text-[9px] text-slate-400 leading-tight shrink-0 bg-slate-50 p-2 rounded-lg border border-slate-100/50">
                                                💡 Tap a template to attach its tasks to this shift snapshot.
                                            </div>
                                        </div>
                                    )}
                                </div>

                                {/* Orders placed from this shift. Listed on their own, not
                                    only on ordering tasks — see ShiftOrdersPanel. */}
                                <ShiftOrdersPanel reports={shiftOrderReports} onView={setViewingOrder} className="mt-3 shrink-0" />

                                <div className="mt-4 pt-4 border-t border-slate-100 shrink-0">
                                    <p className="text-[10px] text-slate-400 leading-tight">
                                        <Info size={10} className="inline mr-1" />
                                        Changes here apply to this shift only and never change the template. Until the shift starts, edits to its template, type, date or person keep its template tasks up to date — tasks already ticked and tasks you add or remove by hand are kept.
                                    </p>
                                </div>
                            </div>
                        </TabsContent>
                    </Tabs>
                </DialogContent>
            </Dialog>

            <Dialog open={deleteConfirmOpen} onOpenChange={setDeleteConfirmOpen}>
                <DialogContent variant="sheet" className="sm:max-w-md">
                    <DialogHeader className={cn(sheetHeaderClass, "px-4 sm:px-6 pt-5 sm:pt-6 pb-3")}>
                        <DialogTitle>Confirm Deletion</DialogTitle>
                        <DialogDescription>
                            Are you sure you want to delete this shift? This action cannot be undone.
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter className="px-4 sm:px-6 py-3.5 sm:py-4 border-t border-[hsl(var(--border))]/40 gap-2.5">
                        <Button className="h-11 sm:h-10 w-full sm:w-auto rounded-xl" variant="outline" onClick={() => setDeleteConfirmOpen(false)}>Cancel</Button>
                        <Button
                            variant="default"
                            className="h-11 sm:h-10 w-full sm:w-auto rounded-xl bg-[hsl(var(--danger))] text-white hover:bg-[hsl(var(--danger))]/90"
                            onClick={() => editingShiftId && deleteShiftMutation.mutate(editingShiftId)}
                            loading={deleteShiftMutation.isPending}
                        >
                            Delete Shift
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <Dialog open={expansionOpen} onOpenChange={setExpansionOpen}>
                <DialogContent variant="sheet" className="sm:max-w-md">
                    <DialogHeader className={cn(sheetHeaderClass, "px-4 sm:px-6 pt-5 sm:pt-6 pb-3")}>
                        <DialogTitle>Extend the roster?</DialogTitle>
                        <DialogDescription>
                            {selectedDate ? format(toLocalDate(selectedDate), "EEE d MMM") : "This date"} is outside the roster
                            {expansionRoster ? ` for ${format(toLocalDate(formatDate(expansionRoster.start_date)), "d MMM")} – ${format(toLocalDate(formatDate(expansionRoster.end_date)), "d MMM")}` : ""}.
                            Saving this shift extends that roster to cover the shift&apos;s week (Monday to Sunday).
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter className="px-4 sm:px-6 py-3.5 sm:py-4 border-t border-[hsl(var(--border))]/40 gap-2.5">
                        <Button className="h-11 sm:h-10 w-full sm:w-auto rounded-xl" variant="outline" onClick={() => setExpansionOpen(false)}>Cancel</Button>
                        <Button
                            variant="default"
                            className="h-11 sm:h-10 w-full sm:w-auto rounded-xl bg-[hsl(var(--brand))] text-white hover:bg-[hsl(var(--brand-hover))]"
                            onClick={confirmExpansion}
                        >
                            Extend &amp; Save
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <Dialog open={deleteRosterConfirmOpen} onOpenChange={setDeleteRosterConfirmOpen}>
                <DialogContent variant="sheet" className="sm:max-w-md">
                    <DialogHeader className={cn(sheetHeaderClass, "px-4 sm:px-6 pt-5 sm:pt-6 pb-3")}>
                        <DialogTitle>{viewRosterIsEmpty ? "Delete empty roster?" : "Delete entire roster?"}</DialogTitle>
                        <DialogDescription>
                            {viewRoster && (
                                <>
                                    The roster for {format(toLocalDate(viewRosterStart), "EEE d MMM")} – {format(toLocalDate(viewRosterEnd), "EEE d MMM yyyy")}
                                    {viewRosterIsEmpty
                                        ? " has no shifts. Delete it?"
                                        : <> and <span className="font-semibold">all {viewRosterShiftCount} of its shift{viewRosterShiftCount === 1 ? "" : "s"}</span> will be deleted, including any outside the dates on screen. This cannot be undone.</>}
                                </>
                            )}
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter className="px-4 sm:px-6 py-3.5 sm:py-4 border-t border-[hsl(var(--border))]/40 gap-2.5">
                        <Button className="h-11 sm:h-10 w-full sm:w-auto rounded-xl" variant="outline" onClick={() => setDeleteRosterConfirmOpen(false)}>Cancel</Button>
                        <Button
                            variant="default"
                            className="h-11 sm:h-10 w-full sm:w-auto rounded-xl bg-red-600 text-white hover:bg-red-700"
                            onClick={() => viewRoster && canDeleteRoster && deleteRosterMutation.mutate(viewRoster.roster_id)}
                            loading={deleteRosterMutation.isPending}
                        >
                            Delete Roster
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <Dialog open={duplicateOpen} onOpenChange={setDuplicateOpen}>
                <DialogContent variant="sheet" className="sm:max-w-md">
                    <DialogHeader className={cn(sheetHeaderClass, "px-4 sm:px-6 pt-5 sm:pt-6 pb-3")}>
                        <DialogTitle className="text-lg sm:text-xl font-bold text-slate-800">Copy shifts</DialogTitle>
                        <DialogDescription className="text-xs text-slate-500">Copy this period&apos;s shifts to another roster period.</DialogDescription>
                    </DialogHeader>

                    <DialogBody className="space-y-6 px-4 sm:px-6 py-4">
                        <div className="flex items-center justify-between pl-1">
                            <h3 className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Quick Copy</h3>
                            <button
                                onClick={() => setIsAdvancedCopy(!isAdvancedCopy)}
                                className="text-[10px] font-black text-[hsl(var(--brand))] uppercase tracking-widest flex items-center gap-1 hover:underline"
                            >
                                {isAdvancedCopy ? <ChevronUp size={12} /> : <Settings2 size={12} />}
                                {isAdvancedCopy ? "Simplified" : "Advanced"}
                            </button>
                        </div>

                        {!isAdvancedCopy ? (
                            <div className="grid grid-cols-2 gap-3">
                                {[
                                    { id: 'next_week', label: `To next ${rosterPeriod === 'monthly' ? 'month' : rosterPeriod === 'fortnightly' ? 'fortnight' : 'week'}`, icon: ChevronRight },
                                    { id: 'prev_week', label: `From prev ${rosterPeriod === 'monthly' ? 'month' : rosterPeriod === 'fortnightly' ? 'fortnight' : 'week'}`, icon: ChevronLeft }
                                ].map((opt) => (
                                    <button
                                        key={opt.id}
                                        onClick={() => setCopyOption(opt.id as any)}
                                        className={cn(
                                            "flex flex-col items-center justify-center gap-3 p-4 rounded-xl border-2 transition-all group",
                                            copyOption === opt.id
                                                ? "bg-[hsl(var(--brand))]/5 border-[hsl(var(--brand))] text-[hsl(var(--brand))]"
                                                : "bg-white border-slate-100 text-slate-500 hover:border-slate-200"
                                        )}
                                    >
                                        <div className={cn(
                                            "w-10 h-10 rounded-full flex items-center justify-center transition-all",
                                            copyOption === opt.id ? "bg-[hsl(var(--brand))] text-white shadow-lg shadow-[hsl(var(--brand))]/20" : "bg-slate-50 text-slate-400"
                                        )}>
                                            <opt.icon size={18} />
                                        </div>
                                        <span className="text-xs font-black uppercase tracking-wider">{opt.label}</span>
                                    </button>
                                ))}
                            </div>
                        ) : (
                            <div className="space-y-4 p-4 bg-slate-50 rounded-2xl border border-slate-100 animate-in slide-in-from-top-2 duration-300">
                                <div className="space-y-2">
                                    <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest pl-1">Copy Shifts From</label>
                                    <div className="relative group">
                                        <select
                                            value={sourceOffset}
                                            onChange={(e) => setSourceOffset(parseInt(e.target.value))}
                                            className="w-full h-11 rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-bold text-slate-700 outline-none transition-all focus:ring-4 focus:ring-[hsl(var(--brand))]/10 focus:border-[hsl(var(--brand))] appearance-none cursor-pointer pr-10"
                                        >
                                            {periodOptions.map((opt) => (
                                                <option key={opt.offset} value={opt.offset}>
                                                    {opt.label} {opt.offset === offset ? "(Current View)" : ""}
                                                </option>
                                            ))}
                                        </select>
                                        <div className="absolute right-4 top-1/2 -translate-y-1/2 pointer-events-none text-slate-400">
                                            <ChevronDown size={16} />
                                        </div>
                                    </div>
                                </div>

                                <div className="flex justify-center -my-2 relative z-10">
                                    <div className="bg-white p-2 rounded-full border border-slate-100 shadow-sm text-[hsl(var(--brand))]">
                                        <ArrowUpDown size={14} strokeWidth={3} />
                                    </div>
                                </div>

                                <div className="space-y-2">
                                    <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest pl-1">Copy Shifts To</label>
                                    <div className="relative group">
                                        <select
                                            value={targetOffset}
                                            onChange={(e) => setTargetOffset(parseInt(e.target.value))}
                                            className="w-full h-11 rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-bold text-slate-700 outline-none transition-all focus:ring-4 focus:ring-[hsl(var(--brand))]/10 focus:border-[hsl(var(--brand))] appearance-none cursor-pointer pr-10"
                                        >
                                            {periodOptions.map((opt) => (
                                                <option key={opt.offset} value={opt.offset}>
                                                    {opt.label} {opt.offset === offset ? "(Current View)" : ""}
                                                </option>
                                            ))}
                                        </select>
                                        <div className="absolute right-4 top-1/2 -translate-y-1/2 pointer-events-none text-slate-400">
                                            <ChevronDown size={16} />
                                        </div>
                                    </div>
                                </div>
                            </div>
                        )}
                    </DialogBody>

                    <DialogFooter className="px-4 sm:px-6 py-3.5 sm:py-4 border-t border-[hsl(var(--border))]/40">
                        <Button
                            className="h-11 sm:h-10 w-full sm:w-auto rounded-xl px-8 bg-[hsl(var(--brand))] text-white hover:bg-[hsl(var(--brand-hover))] font-bold shadow-lg shadow-[hsl(var(--brand))]/20"
                            onClick={() => {
                                let payload: any = null;

                                if (isAdvancedCopy) {
                                    // Source and target periods straight from their offsets. A
                                    // longer source month is trimmed to the target month's
                                    // length so no copy spills into the month after (7.10).
                                    const sourceDates = datesFor(sourceOffset);
                                    const targetDates = datesFor(targetOffset);
                                    const span = Math.min(sourceDates.length, targetDates.length);

                                    if (span > 0) {
                                        payload = {
                                            source_from: sourceDates[0],
                                            source_to: sourceDates[span - 1],
                                            target_start: targetDates[0]
                                        };
                                    }
                                } else if (copyOption === 'next_week' || copyOption === 'prev_week') {
                                    // Date-string maths only — no UTC/local Date mixing (7.10).
                                    payload = copyPeriodPayload(rosterPeriod, rangeStart, rangeEnd, copyOption === 'next_week' ? 'next' : 'prev');
                                }

                                if (payload && !duplicateRosterMutation.isPending) {
                                    duplicateRosterMutation.mutate(payload);
                                }
                            }}
                            loading={duplicateRosterMutation.isPending}
                        >
                            Copy
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
            {/* Copy Result / Conflict Review Modal */}
            <Dialog open={resultModalOpen} onOpenChange={setResultModalOpen}>
                <DialogContent variant="sheet" className="sm:max-w-md">
                    <DialogHeader className={cn(sheetHeaderClass, "px-4 sm:px-6 pt-5 sm:pt-6 pb-3")}>
                        <DialogTitle className="flex items-center gap-2 text-xl font-bold text-[hsl(var(--brand))]">
                            <CheckCircle2 className="w-6 h-6" />
                            Copy Shifts Result
                        </DialogTitle>
                        <DialogDescription className="text-sm font-medium">
                            Review the outcome of your duplication
                        </DialogDescription>
                    </DialogHeader>

                    <DialogBody className="space-y-4 px-4 sm:px-6 py-4">
                        <div className="grid grid-cols-2 gap-3">
                            <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-100 text-center">
                                <p className="text-2xl font-bold text-emerald-600">{copyResult?.copiedCount}</p>
                                <p className="text-[10px] uppercase tracking-wider font-bold text-emerald-500">Copied Successfully</p>
                            </div>
                            <div className={cn(
                                "p-4 rounded-xl text-center border",
                                (copyResult?.overlapCount ?? 0) > 0
                                    ? "bg-amber-50 border-amber-100 text-amber-600"
                                    : "bg-gray-50 border-gray-100 text-gray-400"
                            )}>
                                <p className="text-2xl font-bold">{copyResult?.overlapCount}</p>
                                <p className="text-[10px] uppercase tracking-wider font-bold">Not copied</p>
                            </div>
                        </div>

                        {(copyResult?.overlapCount ?? 0) > 0 && (
                            <div className="space-y-2">
                                <label className="text-[10px] font-bold uppercase text-muted-foreground tracking-widest pl-1">Conflict Details</label>
                                <div className="max-h-48 overflow-y-auto rounded-xl border border-gray-100 bg-gray-50/50 p-2 space-y-2">
                                    {copyResult?.overlapDetails.map((detail, i) => (
                                        <div key={i} className="flex gap-3 text-xs leading-relaxed text-gray-600 p-2 rounded-lg bg-white shadow-sm border border-gray-100/50">
                                            <div className="mt-0.5 rounded-full bg-amber-100 p-1 shrink-0">
                                                <RefreshCcw className="w-3 h-3 text-amber-600" />
                                            </div>
                                            {detail}
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}
                    </DialogBody>

                    <DialogFooter className="px-4 sm:px-6 py-3.5 sm:py-4 border-t border-[hsl(var(--border))]/40 flex flex-row gap-2.5">
                        <Button
                            variant="outline"
                            className="flex-1 rounded-xl h-11 sm:h-10 font-bold border-gray-200 hover:bg-amber-50 hover:text-amber-600 hover:border-amber-100 transition-all group"
                            onClick={() => setUndoConfirmOpen(true)}
                        >
                            <RefreshCcw className="w-4 h-4 mr-2 group-hover:rotate-180 transition-transform duration-500" />
                            Undo Last Copy
                        </Button>
                        <Button
                            className="flex-1 rounded-xl h-11 sm:h-10 font-bold bg-[hsl(var(--brand))] hover:bg-[hsl(var(--brand))]/90 shadow-lg shadow-[hsl(var(--brand))]/20"
                            onClick={() => setResultModalOpen(false)}
                        >
                            Done
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <Dialog open={isShiftTypeModalOpen} onOpenChange={setIsShiftTypeModalOpen}>
                <DialogContent variant="sheet" className="sm:max-w-md">
                    <DialogHeader className={cn(sheetHeaderClass, "px-4 sm:px-6 pt-5 sm:pt-6 pb-3")}>
                        <DialogTitle className="text-lg font-bold text-slate-800 flex items-center gap-2">
                            <Clock className="text-[hsl(var(--brand))]" size={20} />
                            Select Shift Type
                        </DialogTitle>
                        <DialogDescription className="text-xs text-slate-400">
                            Choose or type a custom shift type name for this roster shift.
                        </DialogDescription>
                    </DialogHeader>

                    <DialogBody className="space-y-4 px-4 sm:px-6 py-4">
                        <div className="space-y-1.5">
                            <label className="text-[10px] font-black uppercase text-slate-400 tracking-wider">Search or Type Custom Type</label>
                            <input
                                autoFocus
                                type="text"
                                placeholder="e.g. Midday, Stock Count, Saturday Night..."
                                value={shiftTypeSearch}
                                onChange={e => setShiftTypeSearch(e.target.value)}
                                className="w-full h-10 px-3 rounded-xl border border-slate-200 bg-white focus:outline-none focus:border-[hsl(var(--brand))] focus:ring-2 focus:ring-[hsl(var(--brand))]/20 text-sm font-semibold"
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter' && shiftTypeSearch.trim()) {
                                        const customVal = shiftTypeSearch.trim().toLowerCase();
                                        setShiftType(customVal);
                                        setIsShiftTypeOverridden(true);
                                        setIsShiftTypeModalOpen(false);
                                        setShiftTypeSearch("");
                                    }
                                }}
                            />
                            <p className="text-[9px] text-slate-400 leading-normal">Press Enter or click Add to create &apos;{shiftTypeSearch}&apos; as a custom shift type.</p>
                        </div>

                        <div className="max-h-60 overflow-y-auto space-y-2 p-1 custom-scrollbar border border-slate-100 rounded-xl bg-slate-50/50">
                            {/* Auto-detect Suggestion Option */}
                            {(() => {
                                const autoType = getShiftTypeFromTime(shiftStart);
                                const isActive = !isShiftTypeOverridden && shiftType === autoType;
                                return (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setShiftType(autoType);
                                            setIsShiftTypeOverridden(false);
                                            setIsShiftTypeModalOpen(false);
                                            setShiftTypeSearch("");
                                        }}
                                        className={cn(
                                            "w-full text-left px-3.5 py-2.5 text-xs font-bold rounded-xl transition-all flex items-center justify-between border",
                                            isActive
                                                ? "bg-[hsl(var(--brand))] text-white border-transparent shadow-md"
                                                : "bg-white hover:bg-slate-50 border-slate-100 text-[hsl(var(--brand))]"
                                        )}
                                    >
                                        <span className="flex items-center gap-1.5">
                                            <span>✨ Auto-Detect Shift Type</span>
                                        </span>
                                        <Badge variant="outline" className={cn("text-[9px] font-black uppercase px-2 py-0.5", isActive ? "text-white border-white/30 bg-white/10" : "text-[hsl(var(--brand))] border-[hsl(var(--brand))]/20")}>
                                            {autoType}
                                        </Badge>
                                    </button>
                                );
                            })()}

                            <div className="text-[10px] font-black uppercase text-slate-400 tracking-wider pt-2 pb-1 px-1 border-t border-slate-100/50">
                                Configured Shift Types
                            </div>

                            <div className="grid grid-cols-2 gap-2">
                                {dynamicRosterShiftTypes
                                    .filter(t => t.toLowerCase().includes(shiftTypeSearch.toLowerCase()))
                                    .map(type => {
                                        const isActive = isShiftTypeOverridden && shiftType === type;
                                        return (
                                            <button
                                                key={type}
                                                type="button"
                                                onClick={() => {
                                                    setShiftType(type);
                                                    setIsShiftTypeOverridden(true);
                                                    setIsShiftTypeModalOpen(false);
                                                    setShiftTypeSearch("");
                                                }}
                                                className={cn(
                                                    "text-left px-3 py-2.5 text-xs font-bold rounded-xl transition-all border capitalize flex items-center justify-between",
                                                    isActive
                                                        ? "bg-[hsl(var(--brand))] text-white border-transparent shadow-md"
                                                        : "bg-white hover:bg-slate-50 border-slate-100 text-slate-700"
                                                )}
                                            >
                                                <span>{type}</span>
                                            </button>
                                        );
                                    })
                                }
                            </div>

                            {shiftTypeSearch.trim() && !dynamicRosterShiftTypes.some(t => t.toLowerCase() === shiftTypeSearch.trim().toLowerCase()) && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        const customVal = shiftTypeSearch.trim().toLowerCase();
                                        setShiftType(customVal);
                                        setIsShiftTypeOverridden(true);
                                        setIsShiftTypeModalOpen(false);
                                        setShiftTypeSearch("");
                                    }}
                                    className="w-full text-center py-2.5 text-xs rounded-xl bg-[hsl(var(--brand))]/10 border border-dashed border-[hsl(var(--brand))]/30 text-[hsl(var(--brand))] hover:bg-[hsl(var(--brand))]/20 transition-all font-bold mt-2"
                                >
                                    + Create &quot;{shiftTypeSearch.trim()}&quot; Custom Shift Type
                                </button>
                            )}
                        </div>
                    </DialogBody>

                    <DialogFooter className="px-4 sm:px-6 py-3.5 sm:py-4 border-t border-[hsl(var(--border))]/40 gap-2.5">
                        <Button type="button" variant="outline" className="h-11 sm:h-10 w-full sm:w-auto rounded-xl" onClick={() => setIsShiftTypeModalOpen(false)}>
                            Cancel
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* Undo Confirmation Modal */}
            <Dialog open={undoConfirmOpen} onOpenChange={setUndoConfirmOpen}>
                <DialogContent variant="sheet" className="sm:max-w-sm">
                    <DialogBody className="space-y-4 px-4 sm:px-6 py-5 sm:py-6">
                        <div className="w-12 h-12 rounded-2xl bg-amber-100 flex items-center justify-center mx-auto">
                            <Clock className="w-6 h-6 text-amber-600" />
                        </div>

                        <DialogHeader className="text-center space-y-2 pr-0">
                            <DialogTitle className="text-lg font-bold text-gray-900">Undo Copy?</DialogTitle>
                            <DialogDescription className="text-sm text-gray-500 leading-relaxed px-2">
                                Are you sure you want to undo the last copy? This will remove
                                <span className="font-bold text-gray-900 mx-1">{lastNewShiftIds.length}</span>
                                newly created shifts.
                            </DialogDescription>
                        </DialogHeader>

                        <div className="grid grid-cols-2 gap-3 pt-2">
                            <Button
                                variant="outline"
                                className="rounded-xl h-11 font-bold border-gray-200"
                                onClick={() => setUndoConfirmOpen(false)}
                            >
                                Cancel
                            </Button>
                            <Button
                                variant="danger"
                                className="rounded-xl h-11 font-bold shadow-lg shadow-red-100"
                                onClick={() => undoLastCopyMutation.mutate()}
                                disabled={undoLastCopyMutation.isPending}
                            >
                                {undoLastCopyMutation.isPending ? "Undoing..." : "Yes, Undo IT"}
                            </Button>
                        </div>
                    </DialogBody>
                </DialogContent>
            </Dialog>

            {/* Add Custom Task Modal */}
            <Dialog open={isAddTaskOpen} onOpenChange={setIsAddTaskOpen}>
                <DialogContent variant="sheet" className="sm:max-w-md">
                    <DialogHeader className={cn(sheetHeaderClass, "px-4 sm:px-6 pt-5 sm:pt-6 pb-3")}>
                        <DialogTitle className="text-lg font-bold text-slate-800 flex items-center gap-2">
                            <ClipboardList className="text-[hsl(var(--brand))]" size={20} />
                            Add Custom Task
                        </DialogTitle>
                        <DialogDescription className="text-xs text-slate-400">
                            Create a custom ad-hoc task specifically for this roster shift snapshot.
                        </DialogDescription>
                    </DialogHeader>

                    <DialogBody className="space-y-4 px-4 sm:px-6 py-4">
                        <div className="space-y-1.5">
                            <label className="text-[10px] font-black uppercase tracking-wider text-slate-400">Task Name</label>
                            <Input
                                value={adHocTaskText}
                                onChange={(e) => setAdHocTaskText(e.target.value)}
                                placeholder="e.g. Clean the espresso machine"
                                className="h-10 rounded-xl border-slate-100 focus:border-[hsl(var(--brand))] focus:ring-1 focus:ring-[hsl(var(--brand))] text-sm font-semibold"
                            />
                        </div>

                        <div className="space-y-1.5">
                            <label className="text-[10px] font-black uppercase tracking-wider text-slate-400">Instructions (Optional)</label>
                            <textarea
                                value={adHocTaskInstructions}
                                onChange={(e) => setAdHocTaskInstructions(e.target.value)}
                                placeholder="Describe step-by-step instructions..."
                                className="w-full min-h-20 rounded-xl border border-slate-200 focus:border-[hsl(var(--brand))] focus:ring-1 focus:ring-[hsl(var(--brand))] p-3 text-sm font-semibold outline-none resize-none"
                            />
                        </div>

                        <div className="flex items-center justify-between p-3 bg-slate-50 border border-slate-100 rounded-xl">
                            <div>
                                <p className="text-xs font-bold text-slate-700">Is Required?</p>
                                <p className="text-[10px] text-slate-400">Employee must complete this task before clocking out.</p>
                            </div>
                            <Switch
                                checked={adHocTaskRequired}
                                onCheckedChange={setAdHocTaskRequired}
                                className="data-[state=checked]:bg-[hsl(var(--brand))]"
                            />
                        </div>
                    </DialogBody>

                    <DialogFooter className="px-4 sm:px-6 py-3.5 sm:py-4 border-t border-[hsl(var(--border))]/40 gap-2.5">
                        <Button
                            type="button"
                            variant="ghost"
                            onClick={() => setIsAddTaskOpen(false)}
                            className="h-11 sm:h-10 w-full sm:w-auto rounded-xl text-xs font-bold uppercase text-slate-400 hover:bg-slate-50 transition-colors"
                        >
                            Cancel
                        </Button>
                        <Button
                            type="button"
                            onClick={handleAddTaskClick}
                            disabled={addTaskMutation.isPending && !!editingShiftId}
                            className="h-11 sm:h-10 w-full sm:w-auto rounded-xl text-xs font-black uppercase tracking-wider bg-[hsl(var(--brand))] hover:bg-[hsl(var(--brand-hover))] text-white shadow-lg transition-colors px-6"
                        >
                            {addTaskMutation.isPending && !!editingShiftId ? "Adding..." : "Add Task"}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
            {/* Read-only: the runner locks every input when given a submission. */}
            {viewingLog && viewingLogTemplate && (
                <FormRunner
                    template={viewingLogTemplate}
                    shiftId={editingShiftId ?? undefined}
                    checklistItemId={viewingLog.itemId}
                    submissionId={viewingLog.submissionId}
                    open
                    onClose={() => setViewingLog(null)}
                    onComplete={() => undefined}
                />
            )}
            {viewingOrder && (
                <OrderReportDetailDialog report={viewingOrder} kindLabel={viewingOrder.manual ? "Manual order" : "Task order"} onClose={() => setViewingOrder(null)} />
            )}
        </>
    );

    // ── Row & cell helpers shared by the desktop grid and the phone's day view ──
    const nowLocal = businessNow(businessTimezone);
    const rowName = (row: GridRow) => row.__open ? "Open shifts" : `${employeeName(row)}${row.__inactive ? " (inactive)" : ""}`;
    const rowRoleLabel = (row: GridRow) => row.__open ? "Unassigned" : row.__inactive ? "Inactive" : employeeRoleLabel(row);
    const rowInitials = (row: GridRow) => row.__open ? "?" : employeeInitials(row);
    const availabilityFor = (empId: string, dateStr: string) =>
        availability.find((a) => a.employee_id === empId && a.date === dateStr);
    /**
     * Why a shift sits badly with the person's availability, if it does: on a
     * day they have since marked unavailable, or outside the hours they gave (9.22).
     */
    const shiftAvailabilityWarning = (s: ShiftTimesLike, empId: string, dateStr: string): string | null => {
        if (!empId || empId === OPEN_ROW_ID) return null;
        const avail = availabilityFor(empId, dateStr);
        if (avail?.is_available === false) return "Marked unavailable";
        if (avail?.available_from && isOutsideAvailableHours(timeOfDay(s.start_time), timeOfDay(s.end_time), avail.available_from, avail.available_to)) {
            return `Outside avail. ${timeOfDay(avail.available_from)}–${timeOfDay(avail.available_to)}`;
        }
        return null;
    };
    /** Leave and availability for one person's day — the phone's day view had none (9.9). */
    const renderDayMarkers = (row: GridRow, dateStr: string) => {
        if (row.__open) return null;
        const onLeave = leaveOn(row.employee_id, dateStr);
        const avail = availabilityFor(row.employee_id, dateStr);
        if (!onLeave && avail?.is_available !== false && !avail?.available_from) return null;
        return (
            <div className="flex flex-wrap items-center gap-1.5">
                {onLeave && <LeaveCellMarker leave={onLeave} compact />}
                {avail?.is_available === false && (
                    <span className="rounded-md border border-[hsl(var(--danger))]/20 bg-[hsl(var(--danger))]/5 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-[hsl(var(--danger))]">Unavailable</span>
                )}
                {avail?.is_available !== false && avail?.available_from && (
                    <span className="rounded-md border border-[hsl(var(--brand))]/25 bg-[hsl(var(--brand-light))]/50 px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-[hsl(var(--brand))]">
                        Avail. {timeOfDay(avail.available_from)}–{timeOfDay(avail.available_to)}
                    </span>
                )}
            </div>
        );
    };

    if (isMobile) {
        const selectedDateStr = rosterDateKeyList[selectedDayIndex] ?? rangeStart;
        const isPastDay = selectedDateStr < todayStr;
        const selectedDayHoliday = holidayOn(selectedDateStr);

        // "Publish N shifts" for the day publishes exactly those N drafts —
        // it used to publish, and notify, the whole roster (7.3).
        const dayDraftIds = gridRows.flatMap((row) =>
            (shiftGrid[row.employee_id]?.[selectedDateStr] || []).filter((s) => !isShiftPublished(s)).map((s) => s.shift_id as string)
        );
        const dayDrafts = dayDraftIds.length;

        return (
            <DashboardLayout
                role={layoutRole}
                pageTitle="Roster Management"
                defaultCollapsed={true}
                pageDescription={`${rosterPeriod.charAt(0).toUpperCase() + rosterPeriod.slice(1)} Roster: ${rosterDates[0].toLocaleDateString("en-AU", { month: "short", day: "numeric" })} – ${rosterDates[rosterDates.length - 1].toLocaleDateString("en-AU", { month: "short", day: "numeric", year: "numeric" })}`}
            >
                <div className="flex flex-col overflow-hidden bg-[hsl(var(--background))]">
                    <div className="flex flex-col gap-3 pt-2 pb-3 px-6 shrink-0">
                        <div className="flex flex-col items-center justify-center gap-3 w-full">
                            {/* Date Navigation */}
                            <div className="flex items-center gap-2 w-full justify-between">
                                <Button variant="ghost" size="icon" className="h-11 w-11 rounded-xl text-slate-700 hover:bg-slate-50 active:scale-95 transition-transform shrink-0" onClick={() => setOffset(offset - 1)}>
                                    <svg className="w-3.5 h-3.5 fill-current" viewBox="0 0 24 24">
                                        <path d="M16 4l-10 8 10 8z" />
                                    </svg>
                                </Button>

                                <Popover open={isCalendarOpen} onOpenChange={setIsCalendarOpen}>
                                    <PopoverTrigger asChild>
                                        <button
                                            className={cn(
                                                "flex-1 flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-base font-black tracking-tight transition-all border h-11 active:scale-95 shadow mx-1 min-w-0",
                                                offset === 0
                                                    ? "bg-[hsl(var(--brand))]/10 text-[hsl(var(--brand))] border-[hsl(var(--brand))]/20"
                                                    : "bg-white text-[hsl(var(--foreground))] border-[hsl(var(--border))] hover:bg-[hsl(var(--brand))]/5"
                                            )}
                                        >
                                            <CalendarDays size={16} className="shrink-0" />
                                            <span className="truncate">
                                                {rosterDates[0].toLocaleDateString("en-AU", { month: "short", day: "numeric" })}
                                                {" – "}
                                                {rosterDates[rosterDates.length - 1].toLocaleDateString("en-AU", { month: "short", day: "numeric" })}
                                            </span>
                                        </button>
                                    </PopoverTrigger>
                                    <PopoverContent className="w-70 p-0 z-100 bg-white shadow-2xl border-[hsl(var(--border))] rounded-xl overflow-hidden" align="start">
                                        <div className="p-4 bg-white">
                                            <div className="flex items-center justify-between mb-4 px-1">
                                                <h4 className="font-bold text-[hsl(var(--foreground))] text-base">
                                                    {format(calendarMonth, "MMM yyyy")}
                                                </h4>
                                                <div className="flex gap-1">
                                                    <Button
                                                        variant="ghost"
                                                        size="icon"
                                                        className="h-8 w-8 rounded-full"
                                                        onClick={() => setCalendarMonth(subMonths(calendarMonth, 1))}
                                                    >
                                                        <ChevronLeft size={16} />
                                                    </Button>
                                                    <Button
                                                        variant="ghost"
                                                        size="icon"
                                                        className="h-8 w-8 rounded-full"
                                                        onClick={() => setCalendarMonth(addMonths(calendarMonth, 1))}
                                                    >
                                                        <ChevronRight size={16} />
                                                    </Button>
                                                </div>
                                            </div>
                                            <div className="grid grid-cols-7 gap-1 mb-2">
                                                {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((day) => (
                                                    <div key={day} className="text-center text-[10px] font-bold uppercase tracking-wider text-[hsl(var(--muted-foreground))] py-2">
                                                        {day[0]}
                                                    </div>
                                                ))}
                                                {(() => {
                                                    const start = startOfWeek(startOfMonth(calendarMonth));
                                                    const end = endOfWeek(endOfMonth(calendarMonth));
                                                    const days = eachDayOfInterval({ start: start, end: end });

                                                    return days.map((day) => {
                                                        const isSelected = rosterDates.some(d => isSameDay(d, day));
                                                        const inMonth = isSameMonth(day, calendarMonth);
                                                        const isToday = dateKeyOfLocalDate(day) === todayStr;

                                                        return (
                                                            <button
                                                                key={day.toISOString()}
                                                                onClick={() => handleDateSelect(day)}
                                                                className={cn(
                                                                    "h-9 w-9 text-xs rounded-full flex items-center justify-center transition-all",
                                                                    !inMonth && "text-[hsl(var(--muted-foreground))]/30 hover:bg-transparent",
                                                                    inMonth && !isSelected && "hover:bg-[hsl(var(--brand))]/10 text-[hsl(var(--foreground))]",
                                                                    isSelected && "bg-[hsl(var(--brand))] text-white font-bold shadow-lg shadow-[hsl(var(--brand))]/20",
                                                                    isToday && !isSelected && "border-2 border-[hsl(var(--brand))]/40"
                                                                )}
                                                            >
                                                                {format(day, "d")}
                                                            </button>
                                                        );
                                                    });
                                                })()}
                                            </div>
                                        </div>
                                    </PopoverContent>
                                </Popover>

                                <Button variant="ghost" size="icon" className="h-11 w-11 rounded-xl text-slate-700 hover:bg-slate-50 active:scale-95 transition-transform shrink-0" onClick={() => setOffset(offset + 1)}>
                                    <svg className="w-3.5 h-3.5 fill-current" viewBox="0 0 24 24">
                                        <path d="M8 4l10 8-10 8z" />
                                    </svg>
                                </Button>
                            </div>
                        </div>
                    </div>

                    {/* 2. Day selector & Search/filters */}
                    {/* Pinned: the search box and the role filter stay reachable
                        while the list scrolls, and the keyboard has less to cover. */}
                    <div className="sticky top-0 z-20 flex flex-col shrink-0 bg-[hsl(var(--background))]">
                        {/* Day Selector Carousel */}
                        <div className="sticky top-0 z-30 -mx-6 px-6 py-3 flex flex-col gap-3 backdrop-blur-sm shrink-0">
                            <div className="flex items-center justify-between w-full">
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    className="h-11 w-11 rounded-xl text-slate-600 hover:bg-slate-50 shrink-0 active:scale-95 transition-transform"
                                    onClick={() => setSelectedDayIndex(i => Math.max(0, i - 1))}
                                    disabled={selectedDayIndex === 0}
                                >
                                    <svg className="w-3.5 h-3.5 fill-current" viewBox="0 0 24 24">
                                        <path d="M16 4l-10 8 10 8z" />
                                    </svg>
                                </Button>

                                <button
                                    onClick={() => setIsCalendarExpanded(!isCalendarExpanded)}
                                    className="flex-1 flex flex-col items-center justify-center mx-2 hover:opacity-85 transition-opacity"
                                >
                                    <CalendarDays size={22} className="text-[hsl(var(--brand))] mb-1" />
                                    <span className="text-base font-black text-slate-800 tracking-tight">
                                        {format(toLocalDate(selectedDateStr), "EEEE d MMM")}
                                    </span>
                                    {selectedDayHoliday && <HolidayMarker holiday={selectedDayHoliday} className="mt-1" />}
                                </button>

                                <Button
                                    variant="ghost"
                                    size="icon"
                                    className="h-11 w-11 rounded-xl text-slate-600 hover:bg-slate-50 shrink-0 active:scale-95 transition-transform"
                                    onClick={() => setSelectedDayIndex(i => Math.min(rosterDates.length - 1, i + 1))}
                                    disabled={selectedDayIndex === rosterDates.length - 1}
                                >
                                    <svg className="w-3.5 h-3.5 fill-current" viewBox="0 0 24 24">
                                        <path d="M8 4l10 8-10 8z" />
                                    </svg>
                                </Button>
                            </div>

                            {/* Hours calculation and roster actions buttons bottom of this */}
                            <div className="flex items-center justify-between px-2 pt-2 w-full gap-2">
                                {/* Published & Draft Hours stats info container */}
                                <div className="flex items-center text-[10px] text-[hsl(var(--muted-foreground))] font-black tracking-tight">
                                    <div className="flex gap-2">
                                        <span className="text-emerald-600">Pub: {formatDurationHours(statusSummary.totalPublishedHours)}</span>
                                        <span className="text-orange-600">Draft: {formatDurationHours(statusSummary.totalDraftHours)}</span>
                                        <span className="text-[hsl(var(--brand))] font-bold">Total: {formatDurationHours(statusSummary.totalHours)}</span>
                                    </div>
                                </div>
                                {/* Roster actions / status */}
                                <div className="flex items-center gap-2">
                                    {isFetching || isFetchingRosters ? (
                                        <div className="flex items-center gap-1.5 text-xs text-[hsl(var(--muted-foreground))] animate-pulse">
                                            <RefreshCcw size={12} className="animate-spin text-[hsl(var(--brand))]" />
                                            <span>Syncing...</span>
                                        </div>
                                    ) : (
                                        statusSummary.total > 0 ? (
                                            <div className="flex items-center gap-2">
                                                {statusSummary.allPublished ? (
                                                    <div className="h-8 w-8 flex items-center justify-center rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-600 shadow-sm" title="Published">
                                                        <CheckCircle2 size={14} />
                                                    </div>
                                                ) : (
                                                    <div className="h-8 w-8 flex items-center justify-center rounded-lg border border-orange-200 bg-orange-50 text-orange-600 shadow-sm" title={`Draft (${statusSummary.drafts})`}>
                                                        <FileText size={14} />
                                                    </div>
                                                )}
                                                {/* Read-only (supervisors): no copy, publish or delete (7.7). */}
                                                {!readOnly && (
                                                    <div className="flex items-center gap-1">
                                                        {/* Copies the shifts of the period on screen — not tied to one roster. */}
                                                        <Button
                                                            size="sm"
                                                            variant="outline"
                                                            onClick={() => setDuplicateOpen(true)}
                                                            className="h-8 w-8 p-0 rounded-lg shadow-sm"
                                                            title="Copy shifts"
                                                        >
                                                            <Copy size={12} />
                                                        </Button>
                                                        {statusSummary.drafts > 0 && (
                                                            <Button
                                                                size="sm"
                                                                variant="outline"
                                                                onClick={() => openPublish(statusSummary.draftIds)}
                                                                className="h-8 w-8 p-0 text-emerald-600 border-emerald-200 hover:bg-emerald-50 rounded-lg shadow-sm"
                                                                title={`Publish ${statusSummary.drafts} draft shift${statusSummary.drafts === 1 ? "" : "s"} in view`}
                                                            >
                                                                <Bell size={12} />
                                                            </Button>
                                                        )}
                                                        {viewRoster?.status === 'draft' && canDeleteRoster && (
                                                            <Button
                                                                size="sm"
                                                                variant="outline"
                                                                onClick={() => setDeleteRosterConfirmOpen(true)}
                                                                className="h-8 w-8 p-0 text-red-600 border-red-200 hover:bg-red-50 hover:text-red-700 hover:border-red-300 rounded-lg shadow-sm"
                                                                title="Delete roster"
                                                            >
                                                                <Trash2 size={12} />
                                                            </Button>
                                                        )}
                                                    </div>
                                                )}
                                            </div>
                                        ) : (
                                            viewRosterIsEmpty && canDeleteRoster && (
                                                <Button
                                                    size="sm"
                                                    variant="outline"
                                                    onClick={() => setDeleteRosterConfirmOpen(true)}
                                                    className="h-8 w-8 p-0 text-red-600 border-red-200 hover:bg-red-50 rounded-lg shadow-sm"
                                                    title="Delete empty roster"
                                                >
                                                    <Trash2 size={12} />
                                                </Button>
                                            )
                                        )
                                    )}
                                </div>
                            </div>
                        </div>

                        {/* Expandable Month Calendar */}
                        <AnimatePresence>
                            {isCalendarExpanded && (
                                <motion.div
                                    initial={{ height: 0, opacity: 0 }}
                                    animate={{ height: "auto", opacity: 1 }}
                                    exit={{ height: 0, opacity: 0 }}
                                    transition={{ type: "spring", damping: 25, stiffness: 200 }}
                                    className="overflow-hidden bg-white"
                                    drag="y"
                                    dragConstraints={{ top: 0, bottom: 0 }}
                                    onDragEnd={(_e, info) => {
                                        if (info.offset.y < -50) setIsCalendarExpanded(false);
                                    }}
                                >
                                    <div className="p-4 pt-2">
                                        <div className="flex items-center justify-between mb-4">
                                            <span className="text-sm font-black uppercase tracking-widest text-[hsl(var(--muted-foreground))]">
                                                {format(viewDate, "MMMM yyyy")}
                                            </span>
                                            <div className="flex items-center gap-2">
                                                <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => setViewDate(subMonths(viewDate, 1))}>
                                                    <ChevronLeft size={16} />
                                                </Button>
                                                <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => setViewDate(addMonths(viewDate, 1))}>
                                                    <ChevronRight size={16} />
                                                </Button>
                                            </div>
                                        </div>

                                        {/* Day Names Grid */}
                                        <div className="grid grid-cols-7 mb-2">
                                            {["S", "M", "T", "W", "T", "F", "S"].map((d, i) => (
                                                <div key={i} className="text-center text-[10px] font-black text-[hsl(var(--muted-foreground))]/60">
                                                    {d}
                                                </div>
                                            ))}
                                        </div>

                                        {/* Days Grid */}
                                        <div className="grid grid-cols-7 gap-1">
                                            {(() => {
                                                const monthStart = startOfMonth(viewDate);
                                                const monthEnd = endOfMonth(monthStart);
                                                const startDate = startOfWeek(monthStart);
                                                const endDate = endOfWeek(monthEnd);
                                                const days = eachDayOfInterval({ start: startDate, end: endDate });

                                                return days.map((day, i) => {
                                                    const isSelected = isSameDay(day, rosterDates[selectedDayIndex]);
                                                    const isCurrentMonth = isSameMonth(day, monthStart);
                                                    const isToday = dateKeyOfLocalDate(day) === todayStr;

                                                    // Find if this day exists in current roster range
                                                    const rosterIndex = rosterDates.findIndex(rd => isSameDay(rd, day));

                                                    return (
                                                        <button
                                                            key={i}
                                                            onClick={() => {
                                                                if (rosterIndex !== -1) {
                                                                    setSelectedDayIndex(rosterIndex);
                                                                    setIsCalendarExpanded(false);
                                                                } else {
                                                                    toast.info(`Selection jumps to ${format(day, "MMM d")}. Update roster period to view.`);
                                                                }
                                                            }}
                                                            className={cn(
                                                                "h-10 w-full flex items-center justify-center rounded-lg text-sm transition-all",
                                                                isSelected
                                                                    ? "bg-[hsl(var(--brand))] text-white font-bold shadow-sm"
                                                                    : isToday
                                                                        ? "text-[hsl(var(--brand))] font-bold bg-[hsl(var(--brand-light))]/20"
                                                                        : isCurrentMonth ? "text-[hsl(var(--foreground))]" : "text-[hsl(var(--muted-foreground))]/40",
                                                                rosterIndex === -1 && isCurrentMonth && "opacity-40"
                                                            )}
                                                        >
                                                            {day.getDate()}
                                                        </button>
                                                    );
                                                });
                                            })()}
                                        </div>

                                        {/* Drag Handle */}
                                        <div className="flex justify-center mt-4">
                                            <div className="w-12 h-1 rounded-full bg-[hsl(var(--muted))]" />
                                        </div>
                                    </div>
                                </motion.div>
                            )}
                        </AnimatePresence>

                        {/* Search, Filters & Employee Count Sticky Info */}
                        <div className="px-4 pb-3 pt-1 flex items-center justify-between ">
                            {!isSearchExpanded && (
                                <div className="flex items-center gap-3">
                                    <h3 className="text-[10px] font-black uppercase tracking-widest text-[hsl(var(--muted-foreground))] shrink-0">
                                        {filteredEmployees.length} {filteredEmployees.length === 1 ? 'Employee' : 'Employees'}
                                    </h3>
                                    {dayDrafts > 0 && !isPastDay && !readOnly && (
                                        <Button
                                            size="sm"
                                            className="h-8 text-xs font-bold px-3 bg-green-600 hover:bg-green-700 text-white rounded-md shadow-sm"
                                            onClick={() => openPublish(dayDraftIds)}
                                            title={`Publish the ${dayDrafts} draft shift${dayDrafts > 1 ? 's' : ''} on ${format(toLocalDate(selectedDateStr), "EEE d MMM")}`}
                                        >
                                            Publish {dayDrafts} Shift{dayDrafts > 1 ? 's' : ''}
                                        </Button>
                                    )}
                                </div>
                            )}
                            {!isSearchExpanded ? (
                                <div className="flex items-center justify-end gap-2 pr-2">
                                    <Button variant="outline" size="icon" className="h-10 w-10 rounded-xl " onClick={() => setIsSearchExpanded(true)}>
                                        <Search size={16} className="text-[hsl(var(--muted-foreground))]" />
                                    </Button>
                                    <DropdownMenu modal={false}>
                                        <DropdownMenuTrigger asChild>
                                            <Button variant="outline" className="h-10 rounded-xl gap-2 px-4  hover:bg-[hsl(var(--muted))]/30 text-xs  focus:ring-[hsl(var(--brand))]/10">
                                                <Filter size={14} className="text-[hsl(var(--muted-foreground))]" />
                                                <span className="font-semibold">{roleOptionLabel(roleFilter)}</span>
                                                <ChevronDown size={14} className="opacity-50" />
                                            </Button>
                                        </DropdownMenuTrigger>
                                        <DropdownMenuContent align="center" className="w-48 rounded-2xl shadow-xl p-1.5  animate-in fade-in zoom-in-95 duration-200">
                                            <DropdownMenuItem onClick={() => { setRoleFilter("all"); setCurrentPage(1); }} className={cn("cursor-pointer font-medium text-xs rounded-lg py-2 transition-all", roleFilter === "all" && "bg-[hsl(var(--brand-light))]/50 text-[hsl(var(--brand))]")}>All Roles</DropdownMenuItem>
                                            <DropdownMenuItem onClick={() => { setRoleFilter("rostered"); setCurrentPage(1); }} className={cn("cursor-pointer font-medium text-xs rounded-lg py-2 transition-all", roleFilter === "rostered" && "bg-[hsl(var(--brand-light))]/50 text-[hsl(var(--brand))]")}>Rostered Only</DropdownMenuItem>
                                            {roles.map(r => (
                                                <DropdownMenuItem
                                                    key={r}
                                                    onClick={() => { setRoleFilter(r.toLowerCase()); setCurrentPage(1); }}
                                                    className={cn(
                                                        "cursor-pointer font-medium text-xs rounded-lg py-2 transition-all",
                                                        roleFilter === r.toLowerCase() && "bg-[hsl(var(--brand-light))]/50 text-[hsl(var(--brand))]"
                                                    )}
                                                >
                                                    {roleOptionLabel(r)}
                                                </DropdownMenuItem>
                                            ))}
                                        </DropdownMenuContent>
                                    </DropdownMenu>
                                </div>
                            ) : (
                                <div className="flex items-center w-full gap-2 relative flex-1">
                                    <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-[hsl(var(--muted-foreground))] z-10" />
                                    <Input
                                        placeholder="Search employee..."
                                        className="pl-9 h-10 w-full bg-white border-[hsl(var(--border))] rounded-xl  focus:ring-[hsl(var(--brand))]/5 pr-10 "
                                        value={searchQuery}
                                        autoFocus
                                        onChange={(e) => {
                                            setSearchQuery(e.target.value);
                                            setCurrentPage(1);
                                        }}
                                    />
                                    <Button variant="ghost" size="icon" className="absolute right-1 top-1/2 -translate-y-1/2 h-8 w-8 hover:bg-transparent" onClick={() => { setIsSearchExpanded(false); setSearchQuery(""); }}>
                                        <X size={14} className="text-[hsl(var(--muted-foreground))]" />
                                    </Button>
                                </div>
                            )}
                        </div>
                    </div>
                </div>

                {/* 3. Shifts List (Scrollable) */}
                <div className="flex-1 overflow-y-auto p-4 space-y-4 pb-6 [&::-webkit-scrollbar]:hidden [-ms-overflow-style:none] [scrollbar-width:none]">
                    {(() => {
                        // The whole filtered roster (the phone has no pager), plus the
                        // "Open shifts" row and inactive staff holding shifts today (9.1).
                        const activeEmployees = gridRows;

                        return (
                            <>


                                {activeEmployees.length === 0 ? (
                                    <div className="flex flex-col items-center justify-center py-12 text-center">
                                        <CalendarDays size={48} className="text-[hsl(var(--muted-foreground))]/20 mb-4" />
                                        <p className="text-[hsl(var(--muted-foreground))] font-medium">No employees found</p>
                                    </div>
                                ) : (
                                    activeEmployees.map((emp: any) => {
                                        const dayShifts = shiftGrid[emp.employee_id]?.[selectedDateStr] || [];
                                        // Open shifts are edited to assign them; inactive staff get no
                                        // new shifts; read-only users add nothing.
                                        const canAddHere = !readOnly && !emp.__inactive;
                                        const assignTo = emp.__open ? "" : emp.employee_id;

                                        return (
                                            <div key={emp.employee_id} className={cn(
                                                "space-y-3 p-4 rounded-2xl border bg-white shadow-sm",
                                                emp.__open ? "border-amber-200" : "border-[hsl(var(--border))]"
                                            )}>
                                                <div className="flex items-center justify-between">
                                                    <div className="flex items-center gap-3">
                                                        <div className={cn(
                                                            "h-9 w-9 rounded-full font-black flex items-center justify-center text-xs shadow-sm border",
                                                            emp.__open
                                                                ? "bg-amber-50 text-amber-700 border-amber-200"
                                                                : "bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))] shadow-[hsl(var(--brand))]/10 border-[hsl(var(--brand))]/10"
                                                        )}>
                                                            {rowInitials(emp)}
                                                        </div>
                                                        <div className="flex flex-col gap-0.5">
                                                            <span className={cn("text-sm font-black", emp.__inactive ? "text-[hsl(var(--muted-foreground))]" : "text-[hsl(var(--foreground))]")}>{rowName(emp)}</span>
                                                            <Badge
                                                                variant="secondary"
                                                                className={cn(
                                                                    "w-fit text-[8px] uppercase font-black tracking-widest h-4 px-1.5",
                                                                    emp.__open
                                                                        ? "bg-amber-100 text-amber-800"
                                                                        : emp.role === 'manager'
                                                                            ? "bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))]"
                                                                            : emp.role === 'supervisor'
                                                                                ? "bg-blue-100 text-blue-900"
                                                                                : "bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))]"
                                                                )}
                                                            >
                                                                {rowRoleLabel(emp)}
                                                            </Badge>
                                                        </div>
                                                    </div>
                                                    {canAddHere && (
                                                        <Button
                                                            variant="ghost"
                                                            size="icon"
                                                            className="h-8 w-8 rounded-full text-[hsl(var(--brand))] hover:bg-[hsl(var(--brand))]/10"
                                                            onClick={() => openAddShift(selectedDateStr, assignTo)}
                                                            aria-label="Add shift"
                                                        >
                                                            <Plus size={18} />
                                                        </Button>
                                                    )}
                                                </div>
                                                {renderDayMarkers(emp, selectedDateStr)}

                                                <div className="grid grid-cols-1 gap-3">
                                                    {dayShifts.length > 0 ? (
                                                        dayShifts.map((s: any) => {
                                                            const isPublished = isShiftPublished(s);
                                                            const warning = shiftAvailabilityWarning(s, emp.employee_id, selectedDateStr);
                                                            return (
                                                                <div
                                                                    key={s.shift_id}
                                                                    onClick={() => openAddShift(selectedDateStr, assignTo, s)}
                                                                    className={cn(
                                                                        "p-3 rounded-xl border transition-all active:scale-[0.98] relative overflow-hidden flex items-center justify-between shadow-sm",
                                                                        selectedShiftIds.includes(s.shift_id) && "ring-2 ring-[hsl(var(--brand))]",
                                                                        isPublished
                                                                            ? "bg-[#F1F8E9] border-[#C5E1A5] text-green-900"
                                                                            : "bg-white border-[hsl(var(--border))] text-[hsl(var(--foreground))]",
                                                                        isPastDay && "opacity-60 grayscale-[0.2]"
                                                                    )}
                                                                >
                                                                    <div className="flex flex-col gap-0.5">
                                                                        <div className="flex items-center gap-2">
                                                                            <Clock size={12} className={cn("opacity-60", isPublished ? "text-green-700" : "text-[hsl(var(--brand))]")} />
                                                                            <span className="text-sm font-black tracking-tight tabular-nums flex items-center gap-1">
                                                                                {timeOfDay(s.start_time)}
                                                                                {" – "}
                                                                                {timeOfDay(s.end_time)}
                                                                                {isOvernightShift(s) && <span className="text-[10px] font-bold opacity-70">+1</span>}
                                                                                {s.start_time && s.end_time && (
                                                                                    <span className="text-xs opacity-60 ml-0.5 font-bold">
                                                                                        ({formatDurationHours(shiftHours(s.start_time, s.end_time))})
                                                                                    </span>
                                                                                )}
                                                                            </span>
                                                                        </div>
                                                                        <div className="flex items-center gap-1.5 flex-wrap">
                                                                            <Badge variant="secondary" className={cn(
                                                                                "text-[8px] uppercase font-black tracking-widest h-4 w-min whitespace-nowrap",
                                                                                isPublished ? "bg-green-200 text-green-900" : "bg-orange-100 text-orange-900"
                                                                            )}>
                                                                                {s.shift_type}
                                                                            </Badge>
                                                                            {s.ShiftChecklistItem && s.ShiftChecklistItem.length > 0 && (
                                                                                <Badge variant="secondary" className="text-[8px] uppercase font-black tracking-widest h-4 w-min whitespace-nowrap bg-emerald-100 text-emerald-955 border border-emerald-200 flex items-center gap-0.5">
                                                                                    <ClipboardList size={8} />
                                                                                    {s.ShiftChecklistItem.length}
                                                                                </Badge>
                                                                            )}
                                                                            {warning && (
                                                                                <span className="inline-flex items-center gap-0.5 rounded border border-red-200 bg-red-50 px-1 text-[10px] font-bold text-red-700">
                                                                                    <AlertTriangle size={10} /> {warning}
                                                                                </span>
                                                                            )}
                                                                        </div>
                                                                    </div>
                                                                    {/* No selection for read-only users (7.7). */}
                                                                    {!readOnly && (
                                                                        <div className={cn(
                                                                            "flex h-7 w-7 items-center justify-center rounded-lg transition-colors shadow-sm",
                                                                            isPublished ? "bg-green-50 text-green-600 border border-green-200" : ""
                                                                        )}>
                                                                            <button
                                                                                type="button"
                                                                                aria-label={selectedShiftIds.includes(s.shift_id) ? "Deselect shift" : "Select shift"}
                                                                                aria-pressed={selectedShiftIds.includes(s.shift_id)}
                                                                                onClick={(e) => { e.stopPropagation(); toggleShiftSelected(s.shift_id); }}
                                                                                className="flex h-full w-full items-center justify-center rounded-lg"
                                                                            >
                                                                                {selectedShiftIds.includes(s.shift_id)
                                                                                    ? <Check size={14} strokeWidth={4} className="text-[hsl(var(--brand))]" />
                                                                                    : <span className="h-3.5 w-3.5 rounded border border-slate-300 bg-white" />}
                                                                            </button>
                                                                        </div>
                                                                    )}
                                                                </div>
                                                            );
                                                        })
                                                    ) : canAddHere && (
                                                        <div
                                                            onClick={() => openAddShift(selectedDateStr, assignTo)}
                                                            className="p-3 rounded-xl border border-dashed border-[hsl(var(--border))] text-[hsl(var(--muted-foreground))] text-[10px] font-bold italic flex items-center justify-center gap-2 hover:bg-[hsl(var(--brand))]/5 transition-colors cursor-pointer bg-white/50"
                                                        >
                                                            <Plus size={12} />
                                                            Assign shift
                                                        </div>
                                                    )}
                                                </div>
                                            </div>
                                        );
                                    })
                                )}
                            </>
                        );
                    })()}
                </div>

                {/* Floating Add Shift Button */}
                {!readOnly && (
                    <Button
                        onClick={() => openAddShift(selectedDateStr, "")}
                        aria-label="Add shift"
                        className="fixed bottom-24 right-6 size-10 p-0 shadow-2xl shadow-[hsl(var(--brand))]/40 rounded-full z-50 flex items-center justify-center bg-[hsl(var(--brand))] text-white hover:bg-[hsl(var(--brand-hover))]"
                    >
                        <Plus size={24} />
                    </Button>
                )}
                {dialogsJSX}
            </DashboardLayout>
        );
    }

    return (
        <DashboardLayout
            role={layoutRole}
            pageTitle="Roster Management"
            defaultCollapsed={true}
            pageDescription={`${rosterPeriod.charAt(0).toUpperCase() + rosterPeriod.slice(1)} Roster: ${rosterDates[0].toLocaleDateString("en-AU", { month: "short", day: "numeric" })} – ${rosterDates[rosterDates.length - 1].toLocaleDateString("en-AU", { month: "short", day: "numeric", year: "numeric" })}`}
            actions={
                <div className="flex items-center gap-3">
                    <div className="hidden lg:flex bg-[hsl(var(--muted))] p-1 rounded-lg border border-[hsl(var(--border))]">
                        {(["weekly", "fortnightly", "monthly"] as const).map((p) => (
                            <button
                                key={p}
                                onClick={() => {
                                    setRosterPeriod(p);
                                    setOffset(0);
                                    setCurrentPage(1);
                                }}
                                className={cn(
                                    "px-4 py-1.5 text-xs font-extrabold rounded-md transition-all tracking-tight",
                                    rosterPeriod === p
                                        ? "bg-white text-[hsl(var(--brand))] shadow-sm ring-1 ring-black/5"
                                        : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                                )}
                            >
                                {p.charAt(0).toUpperCase() + p.slice(1)}
                            </button>
                        ))}
                    </div>
                    {!readOnly && (
                        <Button
                            onClick={() => openAddShift(todayStr)}
                            disabled={isFetching || isFetchingRosters}
                            className="hidden lg:flex shadow-lg shadow-[hsl(var(--brand))]/10"
                        >
                            <Plus size={16} className="mr-2" /> Add Shift
                        </Button>
                    )}
                </div>
            }
        >
            <div
                ref={mobileHeaderRef}
                className={cn(
                    "flex flex-col sm:flex-row sm:flex-wrap items-center justify-between gap-x-4 gap-y-3 min-h-11",
                    isMobile ? "sticky top-0 z-30 bg-white pt-2 pb-3 -mx-6 px-6 " : "mb-6"
                )}
            >
                {/* 1. Search & Filters (Top on Mobile, Middle on Desktop) */}
                <div className="hidden sm:flex flex-nowrap items-center gap-3 flex-1 min-w-max lg:max-w-xl order-1 sm:order-2">
                    {/* Desktop Search */}
                    <div className="relative group transition-all duration-300 flex-1 min-w-37.5">
                        <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-[hsl(var(--muted-foreground))] group-focus-within:text-[hsl(var(--brand))] transition-colors z-10" />
                        <Input
                            placeholder="Search employee..."
                            className="pl-9 h-10 w-full bg-white border-[hsl(var(--border))] rounded-xl focus:ring-2 focus:ring-[hsl(var(--brand))]/10 pr-10"
                            value={searchQuery}
                            autoFocus={isSearchExpanded}
                            onChange={(e) => {
                                setSearchQuery(e.target.value);
                                setCurrentPage(1);
                            }}
                        />
                        {isSearchExpanded && (
                            <Button variant="ghost" size="icon" className="absolute right-1 top-1/2 -translate-y-1/2 h-8 w-8 hover:bg-transparent" onClick={() => { setIsSearchExpanded(false); setSearchQuery(""); }}>
                                <X size={14} className="text-[hsl(var(--muted-foreground))]" />
                            </Button>
                        )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                        {/* Role Filter */}
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <Button variant="outline" className="h-10 rounded-xl gap-2 px-3 border-[hsl(var(--border))] bg-white hover:bg-[hsl(var(--muted))]/30 text-xs shadow-sm focus:ring-2 focus:ring-[hsl(var(--brand))]/10 focus:border-transparent">
                                    <Filter size={14} className="text-[hsl(var(--muted-foreground))]" />
                                    <span className="font-semibold">{roleOptionLabel(roleFilter)}</span>
                                    <ChevronDown size={14} className="opacity-50" />
                                </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-40 rounded-2xl shadow-xl p-1.5 border-[hsl(var(--border))] animate-in fade-in zoom-in-95 duration-200">
                                <DropdownMenuItem onClick={() => { setRoleFilter("all"); setCurrentPage(1); }} className={cn("cursor-pointer font-medium text-xs rounded-lg py-2 transition-all", roleFilter === "all" && "bg-[hsl(var(--brand-light))]/50 text-[hsl(var(--brand))]")}>All Roles</DropdownMenuItem>
                                <DropdownMenuItem onClick={() => { setRoleFilter("rostered"); setCurrentPage(1); }} className={cn("cursor-pointer font-medium text-xs rounded-lg py-2 transition-all", roleFilter === "rostered" && "bg-[hsl(var(--brand-light))]/50 text-[hsl(var(--brand))]")}>Rostered Only</DropdownMenuItem>
                                {roles.map(r => (
                                    <DropdownMenuItem
                                        key={r}
                                        onClick={() => { setRoleFilter(r.toLowerCase()); setCurrentPage(1); }}
                                        className={cn(
                                            "cursor-pointer font-medium text-xs rounded-lg py-2 transition-all",
                                            roleFilter === r.toLowerCase() && "bg-[hsl(var(--brand-light))]/50 text-[hsl(var(--brand))]"
                                        )}
                                    >
                                        {roleOptionLabel(r)}
                                    </DropdownMenuItem>
                                ))}
                            </DropdownMenuContent>
                        </DropdownMenu>

                        {/* Weekly Hours Widget */}
                        <div className="hidden sm:flex items-center gap-2 h-10 px-3 bg-white border border-[hsl(var(--border))] rounded-xl shadow-sm">
                            <div className="flex flex-col justify-center border-r border-[hsl(var(--border))] pr-3">
                                <span className="text-[8px] font-black uppercase text-emerald-600 tracking-widest leading-tight">Published</span>
                                <span className="text-[11px] font-black text-emerald-900 leading-tight block">{formatDurationHours(statusSummary.totalPublishedHours)}</span>
                            </div>
                            <div className="flex flex-col justify-center pr-3 border-r border-[hsl(var(--border))]">
                                <span className="text-[8px] font-black uppercase text-orange-600 tracking-widest leading-tight">Draft</span>
                                <span className="text-[11px] font-black text-orange-900 leading-tight block">{formatDurationHours(statusSummary.totalDraftHours)}</span>
                            </div>
                            <div className="flex flex-col justify-center">
                                <span className="text-[8px] font-black uppercase text-[hsl(var(--brand))] tracking-widest leading-tight">Total</span>
                                <span className="text-[11px] font-black text-[hsl(var(--foreground))] leading-tight block">{formatDurationHours(statusSummary.totalHours)}</span>
                            </div>
                        </div>
                    </div>
                </div>

                {/* 2. Date Navigation (Bottom on Mobile, Left on Desktop) */}
                <div className="flex items-center justify-center w-full sm:w-auto gap-2 shrink-0 order-2 sm:order-1">
                    <Button variant="outline" size="icon" className="h-9 w-9 rounded-lg" onClick={() => setOffset(offset - 1)}>
                        <ChevronLeft size={18} />
                    </Button>

                    <Popover open={isCalendarOpen} onOpenChange={setIsCalendarOpen}>
                        <PopoverTrigger asChild>
                            <button
                                className={cn(
                                    "flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold whitespace-nowrap transition-all border",
                                    offset === 0
                                        ? "bg-[hsl(var(--brand))]/10 text-[hsl(var(--brand))] border-[hsl(var(--brand))]/20"
                                        : "bg-white text-[hsl(var(--foreground))] border-[hsl(var(--border))] hover:bg-[hsl(var(--brand))]/5"
                                )}
                            >
                                <CalendarDays size={14} />
                                <span>
                                    {rosterDates[0].toLocaleDateString("en-AU", { month: "short", day: "numeric" })}
                                    {" – "}
                                    {rosterDates[rosterDates.length - 1].toLocaleDateString("en-AU", { month: "short", day: "numeric" })}
                                </span>
                            </button>
                        </PopoverTrigger>
                        <PopoverContent className="w-(--radix-popover-trigger-width) p-0 z-100 bg-white shadow-2xl border-[hsl(var(--border))] rounded-xl overflow-hidden" align="start">
                            <div className="p-4 bg-white">
                                <div className="flex items-center justify-between mb-4 px-1">
                                    <h4 className="font-bold text-[hsl(var(--foreground))] text-base">
                                        {format(calendarMonth, "MMM yyyy")}
                                    </h4>
                                    <div className="flex gap-1">
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            className="h-8 w-8 rounded-full"
                                            onClick={() => setCalendarMonth(subMonths(calendarMonth, 1))}
                                        >
                                            <ChevronLeft size={16} />
                                        </Button>
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            className="h-8 w-8 rounded-full"
                                            onClick={() => setCalendarMonth(addMonths(calendarMonth, 1))}
                                        >
                                            <ChevronRight size={16} />
                                        </Button>
                                    </div>
                                </div>
                                <div className="grid grid-cols-7 gap-1 mb-2">
                                    {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((day) => (
                                        <div key={day} className="text-center text-[10px] font-bold uppercase tracking-wider text-[hsl(var(--muted-foreground))] py-2">
                                            {day[0]}
                                        </div>
                                    ))}
                                    {(() => {
                                        const start = startOfWeek(startOfMonth(calendarMonth));
                                        const end = endOfWeek(endOfMonth(calendarMonth));
                                        const days = eachDayOfInterval({ start, end });

                                        return days.map((day) => {
                                            const isSelected = rosterDates.some(d => isSameDay(d, day));
                                            const inMonth = isSameMonth(day, calendarMonth);
                                            const isToday = dateKeyOfLocalDate(day) === todayStr;

                                            return (
                                                <button
                                                    key={day.toISOString()}
                                                    onClick={() => handleDateSelect(day)}
                                                    className={cn(
                                                        "h-9 w-9 text-xs rounded-full flex items-center justify-center transition-all",
                                                        !inMonth && "text-[hsl(var(--muted-foreground))]/30 hover:bg-transparent",
                                                        inMonth && !isSelected && "hover:bg-[hsl(var(--brand))]/10 text-[hsl(var(--foreground))]",
                                                        isSelected && "bg-[hsl(var(--brand))] text-white font-bold shadow-lg shadow-[hsl(var(--brand))]/20",
                                                        isToday && !isSelected && "border-2 border-[hsl(var(--brand))]/40"
                                                    )}
                                                >
                                                    {format(day, "d")}
                                                </button>
                                            );
                                        });
                                    })()}
                                </div>
                            </div>
                        </PopoverContent>
                    </Popover>

                    <Button variant="outline" size="icon" className="h-9 w-9 rounded-lg" onClick={() => setOffset(offset + 1)}>
                        <ChevronRight size={18} />
                    </Button>
                </div>

                {/* 3. Status/Sync (Right on both) */}
                <div className="flex items-center gap-3 order-3 max-w-full sm:ml-auto">
                    {isFetching || isFetchingRosters ? (
                        <div className="flex items-center gap-2 text-xs text-[hsl(var(--muted-foreground))] animate-pulse">
                            <RefreshCcw size={14} className="animate-spin text-[hsl(var(--brand))]" />
                            <span>Syncing...</span>
                        </div>
                    ) : (
                        statusSummary.total > 0 ? (
                            <div className="flex items-center gap-3">
                                <div className="flex flex-col items-end">
                                    <div className="flex flex-wrap items-center justify-end gap-2">
                                        <Badge
                                            variant={statusSummary.allPublished ? "default" : "outline"}
                                            className={statusSummary.allPublished
                                                ? "bg-[hsl(var(--success))] hover:bg-[hsl(var(--success))] text-white"
                                                : "border-[hsl(var(--warning-foreground))] text-[hsl(var(--warning-foreground))] bg-[hsl(var(--warning))]/10"
                                            }
                                        >
                                            {statusSummary.allPublished ? (
                                                <div className="flex items-center gap-1">
                                                    <CheckCircle2 size={12} />
                                                    <span className="whitespace-nowrap">Published</span>
                                                </div>
                                            ) : (
                                                <div className="flex items-center gap-1">
                                                    <FileText size={12} />
                                                    <span className="whitespace-nowrap">{statusSummary.total - statusSummary.published} draft{statusSummary.total - statusSummary.published === 1 ? "" : "s"}</span>
                                                </div>
                                            )}
                                        </Badge>
                                        {!readOnly && (
                                            <div className="flex flex-wrap items-center justify-end gap-2">
                                                {/* Copies the shifts of the period on screen (a date range, not a roster). */}
                                                <Button
                                                    size="sm"
                                                    variant="outline"
                                                    onClick={() => setDuplicateOpen(true)}
                                                    className="h-7 px-3 text-xs"
                                                >
                                                    <Copy size={12} className="mr-1" /> Copy shifts
                                                </Button>
                                                {/* Only when the view is exactly one roster (9.2). */}
                                                {viewRoster?.status === 'draft' && canDeleteRoster && (
                                                    <Button
                                                        size="sm"
                                                        variant="outline"
                                                        onClick={() => setDeleteRosterConfirmOpen(true)}
                                                        className="h-7 px-3 text-xs text-red-600 border-red-200 hover:bg-red-50 hover:text-red-700 hover:border-red-300"
                                                    >
                                                        <Trash2 size={12} className="mr-1" /> Delete roster
                                                    </Button>
                                                )}
                                                {/* Publishes exactly the drafts counted here, across every roster in view (9.2). */}
                                                {statusSummary.drafts > 0 && (
                                                    <Button
                                                        size="sm"
                                                        onClick={() => openPublish(statusSummary.draftIds)}
                                                        className="h-7 px-3 text-xs bg-[hsl(var(--brand))] hover:bg-[hsl(var(--brand-hover))]"
                                                    >
                                                        <Bell size={12} className="mr-1" /> Publish {statusSummary.drafts} Shift{statusSummary.drafts > 1 ? 's' : ''}
                                                    </Button>
                                                )}
                                            </div>
                                        )}
                                    </div>
                                    <span className="text-[10px] text-[hsl(var(--muted-foreground))] uppercase tracking-wider font-medium mt-1">
                                        {statusSummary.published} of {statusSummary.total} shifts notified • {formatDurationHours(statusSummary.totalPublishedHours)} published
                                    </span>
                                </div>
                            </div>
                        ) : (
                            <div className="flex items-center gap-3">
                                {/* A filter hiding every rostered person is not an empty week. */}
                                {statusSummary.hiddenByFilter > 0 && (
                                    <span className="text-xs text-[hsl(var(--muted-foreground))] italic">
                                        No shifts for this filter · {statusSummary.hiddenByFilter} hidden by the search or role filter
                                    </span>
                                )}
                                {/* Only a roster with no shifts at all — checked on the roster's
                                own dates, unfiltered; not "the filtered view shows none" (7.6). */}
                                {viewRosterIsEmpty && canDeleteRoster && (
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        onClick={() => setDeleteRosterConfirmOpen(true)}
                                        className="h-7 px-3 text-xs text-red-600 border-red-200 hover:bg-red-50 hover:text-red-700 hover:border-red-300"
                                    >
                                        <Trash2 size={12} className="mr-1" /> Delete Empty Roster
                                    </Button>
                                )}
                            </div>
                        )
                    )}
                </div>
            </div>

            <div className={cn(
                "w-full max-w-full relative",
                !isMobile && "overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] shadow-md"
            )}>
                {/* DESKTOP GRID VIEW — the phone returned its own day view above,
                    so the old in-place mobile branch here could never render. */}
                {(
                    <div
                        onScroll={handleRosterScroll}
                        className={cn(
                            "overflow-y-auto w-full max-h-[calc(100vh-320px)] scrollbar-thin",
                            (rosterPeriod === "monthly" || rosterPeriod === "fortnightly") ? "overflow-x-hidden" : "overflow-x-auto"
                        )}
                    >
                        <table className={cn(
                            "w-full text-sm border-separate border-spacing-0",
                            (rosterPeriod === "monthly" || rosterPeriod === "fortnightly") ? "table-fixed" : ""
                        )}>
                            <thead className="sticky top-0 z-40">
                                <tr className="bg-[hsl(var(--muted))]">
                                    <th className={cn(
                                        "sticky left-0 top-0 z-50 bg-[hsl(var(--muted))] py-4 font-bold text-[hsl(var(--muted-foreground))] border-b border-r border-[hsl(var(--border))] shadow-[inset_-1px_-1px_0_hsl(var(--border))] text-center",
                                        rosterPeriod === "monthly" ? "w-14 min-w-14 px-1" : "w-48 min-w-48 px-4"
                                    )}>
                                        <Users size={16} className="mx-auto opacity-70" />
                                    </th>
                                    {rosterDates.map((d, i) => {
                                        // Today / past on the business's calendar (§6).
                                        const dateKey = rosterDateKeyList[i];
                                        const isToday = dateKey === todayStr;
                                        const isPast = dateKey < todayStr;
                                        const dayName = d.toLocaleDateString("en-AU", { weekday: "short" });
                                        const holiday = holidayOn(dateKey);

                                        return (
                                            <th
                                                key={i}
                                                className={cn(
                                                    "px-1 py-4 text-center font-bold border-b border-l border-[hsl(var(--border))] first:border-l-0 last:border-r-0 transition-colors",
                                                    isToday ? "text-[hsl(var(--brand))] bg-[hsl(var(--brand-light))]/30" : (isPast ? "text-[hsl(var(--muted-foreground))] bg-[hsl(var(--muted))]/30" : "text-[hsl(var(--muted-foreground))]")
                                                )}
                                                style={{
                                                    minWidth: (rosterPeriod === "monthly" || rosterPeriod === "fortnightly") ? "0" : "140px",
                                                    width: (rosterPeriod === "monthly" || rosterPeriod === "fortnightly") ? `${100 / (rosterDates.length + 2)}%` : "auto"
                                                }}
                                            >
                                                {(rosterPeriod === "monthly" || rosterPeriod === "fortnightly") ? (
                                                    <div className="flex flex-col items-center">
                                                        <div className="text-[9px] uppercase tracking-tighter opacity-50 font-black">{dayName}</div>
                                                        <div className="text-[11px] font-black">{d.getDate()}</div>
                                                        {holiday && <HolidayMarker holiday={holiday} compact />}
                                                    </div>
                                                ) : (
                                                    <>
                                                        <div className="text-[10px] uppercase tracking-wider opacity-60 mb-0.5">{dayName}</div>
                                                        <div className="text-sm font-black">{d.getDate()}</div>
                                                        {holiday && <HolidayMarker holiday={holiday} className="mt-1" />}
                                                    </>
                                                )}
                                            </th>
                                        );
                                    })}
                                </tr>
                            </thead>
                            <Reorder.Group
                                as="tbody"
                                axis="y"
                                values={visibleEmployees.map(e => e.employee_id)}
                                onReorder={(newOrder) => {
                                    // Update visible slice order in the main list. Only real,
                                    // active staff have a saved position — the Open shifts row
                                    // and inactive rows are not part of it.
                                    const updated = [...orderedEmployeeIds];
                                    const pageIds = visibleEmployees.map(e => e.employee_id).filter((id: string) => updated.includes(id));
                                    const reordered = newOrder.filter((id: string) => updated.includes(id));
                                    const firstIndex = updated.indexOf(pageIds[0]);
                                    if (firstIndex !== -1) {
                                        updated.splice(firstIndex, pageIds.length, ...reordered);
                                        setOrderedEmployeeIds(updated);
                                        try {
                                            localStorage.setItem("roster_employee_order", JSON.stringify(updated));
                                        } catch (e) {
                                            console.error("Failed to save employee order to localStorage:", e);
                                        }
                                    }
                                }}
                                className="relative"
                            >
                                {paginatedEmployees.length === 0 ? (
                                    <tr>
                                        <td colSpan={rosterDates.length + 1} className="px-4 py-12 text-center text-[hsl(var(--muted-foreground))] bg-white">
                                            No employees found matching your filters.
                                        </td>
                                    </tr>
                                ) : (
                                    paginatedEmployees.map((emp: any) => (
                                        <Reorder.Item
                                            as="tr"
                                            key={emp.employee_id}
                                            value={emp.employee_id}
                                            dragListener={!readOnly && !emp.__open && !emp.__inactive}
                                            className={cn(
                                                "border-b border-[hsl(var(--border))] hover:bg-[hsl(var(--muted))]/30 transition-colors group",
                                                emp.__open ? "bg-amber-50/40" : "bg-white"
                                            )}
                                        >
                                            <td className={cn(
                                                "sticky left-0 z-30 bg-white group-hover:bg-[hsl(var(--muted))]/30 py-3 border-r border-[hsl(var(--border))] shadow-[inset_-1px_0_0_hsl(var(--border))]",
                                                rosterPeriod === "monthly" ? "w-14 px-0.5" : "px-4"
                                            )}>
                                                <div className={cn(
                                                    "flex items-center group/profile gap-2",
                                                    rosterPeriod === "monthly" ? "justify-center relative" : ""
                                                )}>
                                                    {/* Grip Icon (Only for non-monthly, and only for rows with a saved position) */}
                                                    {rosterPeriod !== "monthly" && (
                                                        <div className={cn(
                                                            "cursor-grab active:cursor-grabbing text-[hsl(var(--muted-foreground))] opacity-0 transition-opacity shrink-0",
                                                            !readOnly && !emp.__open && !emp.__inactive && "group-hover:opacity-100"
                                                        )}>
                                                            <GripVertical size={14} />
                                                        </div>
                                                    )}

                                                    {/* Profile Avatar */}
                                                    <div className={cn(
                                                        "shrink-0 items-center justify-center rounded-full font-bold shadow-sm flex transition-all",
                                                        emp.__open ? "bg-amber-100 text-amber-800" : emp.__inactive ? "bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))]" : "bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))]",
                                                        rosterPeriod === "monthly" ? "h-9 w-9 text-xs" : "h-8 w-8 text-xs"
                                                    )}>
                                                        {rowInitials(emp)}
                                                    </div>

                                                    {/* Name and Role (Identification Message Bubble - Reveals strictly on profile hover) */}
                                                    <div className={cn(
                                                        "flex flex-col min-w-0 transition-all",
                                                        rosterPeriod === "monthly"
                                                            ? "absolute left-[calc(100%-14px)] z-50 bg-[hsl(var(--card))] border border-[hsl(var(--border))] rounded-2xl shadow-2xl p-3 px-4 opacity-0 group-hover/profile:opacity-100 group-hover/profile:visible pointer-events-none scale-90 group-hover/profile:scale-100 transform origin-left min-w-40 invisible animate-in fade-in slide-in-from-left-2 duration-200"
                                                            : ""
                                                    )}>
                                                        {/* Message bubble tail (carets) */}
                                                        {rosterPeriod === "monthly" && (
                                                            <div className="absolute top-1/2 -left-2 -translate-y-1/2 w-4 h-4 bg-[hsl(var(--card))] border-l border-b border-[hsl(var(--border))] rotate-45 rounded-sm" />
                                                        )}

                                                        <span className={cn(
                                                            "font-bold truncate text-[hsl(var(--foreground))] relative z-10",
                                                            rosterPeriod === "monthly" ? "text-xs mb-0.5" : "text-sm"
                                                        )}>{rowName(emp)}</span>
                                                        <span className={cn(
                                                            "font-black uppercase tracking-widest relative z-10",
                                                            rosterPeriod === "monthly" ? "text-[8px] text-[hsl(var(--brand))]" : "text-[10px] text-[hsl(var(--muted-foreground))]"
                                                        )}>{rowRoleLabel(emp)}</span>
                                                    </div>

                                                    {/* Actions Menu - only where the profile page can be opened (7.7) */}
                                                    {canViewProfiles && !emp.__open && <div className={cn(
                                                        "shrink-0",
                                                        rosterPeriod === "monthly" ? "absolute right-0 z-10" : ""
                                                    )}>
                                                        <DropdownMenu>
                                                            <DropdownMenuTrigger asChild>
                                                                <Button
                                                                    variant="ghost"
                                                                    size="icon"
                                                                    className={cn(
                                                                        "h-7 w-7 rounded-full transition-all opacity-0 group-hover/profile:opacity-100 ring-2 ring-transparent group-hover/profile:ring-[hsl(var(--brand))]/10 hover:bg-transparent hover:text-blue-600",
                                                                        rosterPeriod === "monthly" && "h-5 w-5"
                                                                    )}
                                                                >
                                                                    <MoreHorizontal size={rosterPeriod === "monthly" ? 12 : 14} className="text-[hsl(var(--muted-foreground))] hover:text-blue-600" />
                                                                </Button>
                                                            </DropdownMenuTrigger>
                                                            <DropdownMenuContent
                                                                align="end"
                                                                side="bottom"
                                                                sideOffset={8}
                                                                className="min-w-35 p-1 bg-white/95 backdrop-blur-md border-[hsl(var(--border))] rounded-2xl shadow-2xl animate-in fade-in zoom-in-95 duration-200"
                                                            >
                                                                <DropdownMenuItem asChild className="focus:bg-transparent focus:text-blue-600 data-highlighted:bg-transparent data-highlighted:text-blue-600">
                                                                    <Link
                                                                        href={`/manager/team/${emp.employee_id}`}
                                                                        className="font-bold text-[10px] uppercase tracking-[0.15em] cursor-pointer w-full flex items-center justify-between gap-3 px-4 py-3 rounded-xl hover:text-blue-600 transition-all group/action"
                                                                    >
                                                                        View Profile
                                                                        <div className="opacity-0 group-hover/action:opacity-100 -translate-x-2 group-hover/action:translate-x-0 transition-all">
                                                                            →
                                                                        </div>
                                                                    </Link>
                                                                </DropdownMenuItem>
                                                            </DropdownMenuContent>
                                                        </DropdownMenu>
                                                    </div>}
                                                </div>
                                            </td>
                                            {rosterDateKeyList.map((dateStr) => {
                                                const dayShifts = shiftGrid[emp.employee_id]?.[dateStr] || [];
                                                // Past on the business's calendar (§6).
                                                const isPast = dateStr < todayStr;
                                                // The Open shifts row has no leave or availability; inactive
                                                // staff take no new shifts (click/drop), only edits of their own.
                                                const isPseudo = !!emp.__open || !!emp.__inactive;
                                                const availRecord = emp.__open ? undefined : availabilityFor(emp.employee_id, dateStr);
                                                const isAvailable = availRecord?.is_available !== false;
                                                const onLeave = emp.__open ? null : leaveOn(emp.employee_id, dateStr);
                                                const canDropHere = !readOnly && !isPseudo && !isPast && isAvailable && !onLeave;

                                                return (
                                                    <td
                                                        key={dateStr}
                                                        className={cn(
                                                            "border-b border-l border-[hsl(var(--border))] align-top transition-colors relative group/cell",
                                                            dropTarget?.empId === emp.employee_id && dropTarget?.date === dateStr && "ring-2 ring-inset ring-[hsl(var(--brand))] bg-[hsl(var(--brand))]/10",
                                                            rosterPeriod === "monthly" ? "p-1 min-w-0" : "p-2 min-w-35",
                                                            dateStr === todayStr ? "bg-[hsl(var(--brand-light))]/5" : "",
                                                            isPast ? "bg-[hsl(var(--muted))]/10" : (onLeave ? "bg-[hsl(var(--info-light))]/50" : !isAvailable ? "bg-[hsl(var(--danger))]/5" : "hover:bg-[hsl(var(--brand))]/5")
                                                        )}
                                                        title={onLeave ? `On approved ${onLeave.name}` : !isAvailable ? "Not Available" : undefined}
                                                        onDragOver={(e) => {
                                                            // No drops onto the Open shifts row (unassigning goes through
                                                            // the dialog), onto inactive staff, or by read-only users.
                                                            if (!dragShiftId || !canDropHere) return;
                                                            e.preventDefault();
                                                            e.dataTransfer.dropEffect = isCopyDrop(e) ? "copy" : "move";
                                                            if (dropTarget?.empId !== emp.employee_id || dropTarget?.date !== dateStr) {
                                                                setDropTarget({ empId: emp.employee_id, date: dateStr });
                                                            }
                                                        }}
                                                        onDragLeave={(e) => {
                                                            if (e.currentTarget.contains(e.relatedTarget as Node)) return;
                                                            setDropTarget(null);
                                                        }}
                                                        onDrop={(e) => { if (canDropHere) handleShiftDrop(e, emp.employee_id, dateStr); else { e.preventDefault(); setDragShiftId(null); setDropTarget(null); } }}
                                                        onClick={() => {
                                                            if (!readOnly && isPast && !emp.__open && !emp.__inactive && !onLeave && rosterPeriod !== "monthly" && dayShifts.length === 0 && canCorrectOn(dateStr)) {
                                                                openPastCorrection({ kind: "create", date: dateStr, employeeId: emp.employee_id });
                                                                return;
                                                            }
                                                            if (readOnly || isPast || rosterPeriod === "monthly" || emp.__inactive) return;
                                                            if (emp.__open) {
                                                                // A new shift from the Open shifts row: pick who in the dialog.
                                                                openAddShift(dateStr, "");
                                                                return;
                                                            }
                                                            if (onLeave) {
                                                                toast.error(leaveBlockMessage(onLeave));
                                                                return;
                                                            }
                                                            if (!isAvailable) {
                                                                toast.error("Employee is unavailable on this date");
                                                                return;
                                                            }
                                                            openAddShift(dateStr, emp.employee_id);
                                                        }}
                                                    >
                                                        {/* Approved leave — shown above any shift that predates the approval */}
                                                        {onLeave && (
                                                            <LeaveCellMarker leave={onLeave} compact={rosterPeriod === "monthly"} />
                                                        )}

                                                        {/* Unavailable indicator */}
                                                        {!isAvailable && dayShifts.length === 0 && (
                                                            <div className="absolute inset-0 flex items-center justify-center pointer-events-none opacity-40">
                                                                <span className="text-[12px] font-bold text-[hsl(var(--danger))] uppercase tracking-widest">N/A</span>
                                                            </div>
                                                        )}

                                                        {/* Availability time badge - shown even when shifts exist */}
                                                        {isAvailable && availRecord?.available_from && rosterPeriod !== "monthly" && (
                                                            <div className="flex flex-col gap-0 px-1.5 py-1 rounded-md bg-[hsl(var(--brand-light))]/50 border border-[hsl(var(--brand))]/25 w-fit mt-1 mb-0.5">
                                                                <span className="text-[8px] font-black uppercase tracking-widest text-[hsl(var(--brand))]/70 leading-none mb-0.5">Avail. Time</span>
                                                                <span className="text-[10px] font-bold tabular-nums text-[hsl(var(--brand))] leading-none">
                                                                    {availRecord.available_from?.substring(0, 5)} – {availRecord.available_to?.substring(0, 5)}
                                                                </span>
                                                            </div>
                                                        )}
                                                        {/* No badge for a plain "available" record. Available is the
                                                            default state of every cell; an employee who marked a day
                                                            unavailable and then changed their mind used to get an
                                                            "All Day" badge here that no other available day had. */}

                                                        {/* Hover Plus Icon for Quick Add - Only for empty cells */}
                                                        {!readOnly && !isPast && !emp.__inactive && isAvailable && !onLeave && dayShifts.length === 0 && (
                                                            <button
                                                                className="absolute top-1 right-1 z-10 p-0.5 rounded-md bg-[hsl(var(--brand))] text-white opacity-0 group-hover/cell:opacity-100 transition-opacity shadow-sm hover:scale-110 active:scale-95"
                                                                aria-label="Add shift"
                                                                onClick={(e) => {
                                                                    e.stopPropagation();
                                                                    openAddShift(dateStr, emp.__open ? "" : emp.employee_id);
                                                                }}
                                                            >
                                                                <Plus size={10} strokeWidth={4} />
                                                            </button>
                                                        )}

                                                        {dayShifts.length > 0 && (
                                                            <div className={cn(
                                                                "flex flex-col gap-1 w-full h-full py-1",
                                                                rosterPeriod === "monthly" ? "min-h-16" : "min-h-18"
                                                            )}>
                                                                {dayShifts.map((s: any) => {
                                                                    const isPublished = s.shift_status === 'published';
                                                                    // Wall-clock times straight from the stored timestamp, no timezone conversion
                                                                    const startTimeStr = timeOfDay(s.start_time) || "00:00";
                                                                    const endTimeStr = timeOfDay(s.end_time) || "00:00";
                                                                    const warning = shiftAvailabilityWarning(s, emp.employee_id, dateStr);

                                                                    return (
                                                                        <div
                                                                            key={s.shift_id}
                                                                            draggable={!readOnly && !isPast && canMoveShift(s, nowLocal)}
                                                                            onDragStart={(e) => { setShiftDragData(e, s.shift_id); setDragShiftId(s.shift_id); }}
                                                                            onDragEnd={() => { setDragShiftId(null); setDropTarget(null); }}
                                                                            title={isPast || readOnly ? undefined : "Drag to move · hold Alt to copy"}
                                                                            className={cn(
                                                                                "rounded-lg px-2 py-1.5 font-bold mb-1 transition-all cursor-pointer border relative group/shift overflow-hidden flex flex-col h-full min-h-16 shadow-sm",
                                                                                dragShiftId === s.shift_id && "opacity-40",
                                                                                selectedShiftIds.includes(s.shift_id) && "ring-2 ring-[hsl(var(--brand))] ring-offset-1",
                                                                                isPublished
                                                                                    ? "bg-[#E8F5E9] border-[#C8E6C9] text-green-900"
                                                                                    : "bg-[#F5F5F5] border-[#E0E0E0] text-gray-700",
                                                                                isPast ? "opacity-60 grayscale-[0.5]" : "hover:shadow-md hover:-translate-y-0.5"
                                                                            )}
                                                                            onClick={(e) => {
                                                                                e.stopPropagation();
                                                                                openAddShift(dateStr, emp.__open ? "" : emp.employee_id, s);
                                                                            }}
                                                                        >
                                                                            {/* No selection for read-only users (7.7). */}
                                                                            {!readOnly && (
                                                                                <button
                                                                                    type="button"
                                                                                    aria-label={selectedShiftIds.includes(s.shift_id) ? "Deselect shift" : "Select shift"}
                                                                                    aria-pressed={selectedShiftIds.includes(s.shift_id)}
                                                                                    onClick={(e) => { e.stopPropagation(); toggleShiftSelected(s.shift_id); }}
                                                                                    onDragStart={(e) => { e.preventDefault(); e.stopPropagation(); }}
                                                                                    className={cn(
                                                                                        "absolute top-1 right-1 z-10 flex h-4 w-4 items-center justify-center rounded border shadow-sm transition-opacity",
                                                                                        selectedShiftIds.includes(s.shift_id)
                                                                                            ? "border-[hsl(var(--brand))] bg-[hsl(var(--brand))] text-white"
                                                                                            : "border-slate-300 bg-white hover:border-[hsl(var(--brand))]",
                                                                                        // Hidden until hovered, unless a selection is under way — then every box shows.
                                                                                        !selectedShiftIds.includes(s.shift_id) && selectedShiftIds.length === 0 && "opacity-0 group-hover/shift:opacity-100 focus-visible:opacity-100"
                                                                                    )}
                                                                                >
                                                                                    {selectedShiftIds.includes(s.shift_id) && <Check size={10} strokeWidth={4} />}
                                                                                </button>
                                                                            )}
                                                                            <div className="flex flex-col gap-0.5">
                                                                                <span className="text-[10px] leading-none uppercase tabular-nums">
                                                                                    {startTimeStr}
                                                                                </span>
                                                                                <span className="text-[10px] leading-none uppercase tabular-nums">
                                                                                    {endTimeStr}
                                                                                    {isOvernightShift(s) && <span className="ml-0.5 opacity-70">+1</span>}
                                                                                </span>
                                                                                <span className="text-[9px] font-black mt-1 text-[hsl(var(--muted-foreground))]">
                                                                                    ({formatDurationHours(shiftHours(s.start_time, s.end_time))})
                                                                                </span>
                                                                                {warning && (
                                                                                    <span
                                                                                        className="mt-1 inline-flex w-fit max-w-full items-center gap-0.5 rounded border border-red-200 bg-red-50 px-1 text-[10px] font-bold leading-tight text-red-700"
                                                                                        title={warning}
                                                                                    >
                                                                                        <AlertTriangle size={10} className="shrink-0" />
                                                                                        {rosterPeriod === "weekly" && <span className="truncate">{warning}</span>}
                                                                                    </span>
                                                                                )}
                                                                            </div>
                                                                            <div className="mt-auto flex items-end justify-between gap-1">
                                                                                <span className="text-[9px] font-black uppercase tracking-tighter truncate block opacity-80 mb-0.5">
                                                                                    {s.shift_type}
                                                                                </span>
                                                                                {getShiftProgress(s.shift_id) && (
                                                                                    <div className="flex items-center gap-1.5 shrink-0 bg-white/50 px-1 py-0.5 rounded-md border border-black/5 shadow-sm mb-0.5">
                                                                                        <div className="relative w-3.5 h-3.5">
                                                                                            <svg className="w-full h-full" viewBox="0 0 100 100">
                                                                                                <circle className="text-slate-200" strokeWidth="20" stroke="currentColor" fill="transparent" r="40" cx="50" cy="50" />
                                                                                                <circle
                                                                                                    className={cn(
                                                                                                        getShiftProgress(s.shift_id)?.allRequiredDone ? "text-emerald-500" : "text-[hsl(var(--brand))]"
                                                                                                    )}
                                                                                                    strokeWidth="20"
                                                                                                    strokeDasharray={251.2}
                                                                                                    strokeDashoffset={251.2 - (251.2 * (getShiftProgress(s.shift_id)?.percent || 0)) / 100}
                                                                                                    strokeLinecap="round"
                                                                                                    stroke="currentColor"
                                                                                                    fill="transparent"
                                                                                                    r="40" cx="50" cy="50"
                                                                                                />
                                                                                            </svg>
                                                                                        </div>
                                                                                        <span className={cn(
                                                                                            "text-[8px] font-black tabular-nums",
                                                                                            getShiftProgress(s.shift_id)?.allRequiredDone ? "text-emerald-700" : "text-slate-600"
                                                                                        )}>
                                                                                            {getShiftProgress(s.shift_id)?.total}
                                                                                        </span>
                                                                                    </div>
                                                                                )}
                                                                            </div>
                                                                            {/* Bottom Accent Bar as requested in reference image */}
                                                                            <div className={cn(
                                                                                "absolute bottom-0 left-0 right-0 h-1.5",
                                                                                isPublished ? "bg-green-500" : "bg-red-500"
                                                                            )} />
                                                                        </div>
                                                                    );
                                                                })}
                                                            </div>
                                                        )}
                                                    </td>
                                                );
                                            })}
                                        </Reorder.Item>
                                    ))
                                )}
                            </Reorder.Group>
                        </table>
                        {visibleCount < gridRows.length && (
                            <div ref={sentinelRef} className="h-9 w-full flex items-center justify-center text-xs text-[hsl(var(--muted-foreground))] py-2 border-t border-[hsl(var(--border))]/40">
                                <span className="animate-pulse font-medium">Loading more employees...</span>
                            </div>
                        )}
                    </div>
                )}

                {/* Scroll-Based Employee Counter Footer */}
                {gridRows.length > 0 && (
                    <div className="flex items-center justify-between px-6 py-3 bg-[hsl(var(--muted))]/20 border-t border-[hsl(var(--border))] text-xs text-[hsl(var(--muted-foreground))]">
                        <div className="font-medium">
                            Showing <span className="text-[hsl(var(--foreground))] font-bold">{Math.min(visibleCount, gridRows.length)}</span> of{" "}
                            <span className="text-[hsl(var(--foreground))] font-bold">{gridRows.length}</span> rows
                        </div>
                        {visibleCount < gridRows.length ? (
                            <div className="flex items-center gap-1.5 text-xs text-[hsl(var(--muted-foreground))] font-medium animate-pulse">
                                <span>Scroll down to load more</span>
                                <ChevronDown size={14} />
                            </div>
                        ) : (
                            <div className="text-xs text-[hsl(var(--muted-foreground))] font-medium">
                                All employees loaded
                            </div>
                        )}
                    </div>
                )}
            </div>

            {dialogsJSX}
        </DashboardLayout>
    );
}