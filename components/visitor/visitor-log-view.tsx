"use client";

import React from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
    UserCheck, Plus, SlidersHorizontal, PenLine, Building2, Clock, MonitorSmartphone,
    List, CalendarDays, ChevronRight,
} from "lucide-react";

import { DashboardLayout } from "@/components/layout";
import {
    Button, Card, DataTable, Column, Input, Label, StatusBadge, RequiredMark, NativeSelect,
    Dialog, DialogContent, DialogBody, DialogHeader, DialogTitle, DialogDescription,
    DialogFooter, sheetHeaderClass,
} from "@/components/ui";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { RecordVisitorDialog } from "./record-visitor-dialog";
import { VisitorDetailDialog } from "./visitor-detail-dialog";
import { apiDelete, apiGet } from "@/lib/api-client";
import { useAuth } from "@/hooks/use-auth";
import { useModulePermissions } from "@/hooks/use-permissions";
import { useBusinessTimezone } from "@/lib/timezone-context";
import { formatInTimezone, getDateInTimezone } from "@/lib/timezone-utils";
import { VISITOR_TYPES, VISITOR_TYPE_LABELS } from "@/lib/visitor-utils";
import { generateDateRange, getStartOfWeek, type CalendarPeriod } from "@/lib/calendar-period";
import { VisitorCalendar } from "./visitor-calendar";
import { VisitorLog } from "@/types/database";

type VisitorRow = VisitorLog & {
    recorded_by_name?: string | null;
    recorded_by_role?: string | null;
    voided_by_name?: string | null;
    voided_by_role?: string | null;
};

const ROLE_LABELS: Record<string, string> = {
    owner: "Owner",
    manager: "Manager",
    supervisor: "Supervisor",
    employee: "Employee",
};

interface ListResponse {
    visits: VisitorRow[];
    meta: {
        total_count: number;
        page: number;
        limit: number;
        counts: { total: number; signed: number; voided: number };
    };
}

const PAGE_SIZE = 20;

/** 24-hour clock — a visitor register is an operational record, and 14:30 cannot
 *  be misread the way 2:30 can. */
const ARRIVED_FORMAT: Intl.DateTimeFormatOptions = {
    day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false,
};

export function VisitorLogView({ role }: { role: "owner" | "manager" | "employee" }) {
    const router = useRouter();
    const queryClient = useQueryClient();
    const { fullName } = useAuth();
    const { businessTimezone } = useBusinessTimezone();
    const isMobile = useIsMobile();

    /*
      Voiding a record is a DELETE, and /api/visitor-logs/[id] gates it on
      requirePermission('visitor_log', 'delete', 'owner') — an OWNER-only
      fallback list, with custom roles decided by their matrix instead.

      Both halves of that have to be mirrored here. `role === "owner"` alone was
      wrong once owner-defined roles existed: a custom role holding Visitor Log
      at Full access is accepted by that route and was still shown no Void
      button. But canDelete alone is wrong in the other direction — it is
      blanket-true for every built-in role, so it would offer Void to a MANAGER,
      whom that route refuses. Hence the branch: built-ins keep owner-only,
      custom roles get their matrix (and 'Add & edit' does not clear it).
    */
    const { canDelete, isCustomRole } = useModulePermissions("visitor_log");
    const mayVoid = isCustomRole ? canDelete : role === "owner";

    const [page, setPage] = React.useState(1);
    // Phones get the filters in a sheet behind one button. Laid out inline they
    // are five controls that wrap into three rows and push the register itself
    // off the first screen.
    const [filtersOpen, setFiltersOpen] = React.useState(false);
    const [search, setSearch] = React.useState("");
    const [dateFrom, setDateFrom] = React.useState("");
    const [dateTo, setDateTo] = React.useState("");
    const [visitorType, setVisitorType] = React.useState("");
    const [recordStatus, setRecordStatus] = React.useState("active");
    const [sort, setSort] = React.useState({ by: "arrived_at", dir: "desc" as "asc" | "desc" });

    // Calendar owns its own window: the list's From/To is a free range, but a
    // calendar has to be whole weeks or months. Picking a day in the calendar
    // writes that date back into From/To and returns to the list, so the two
    // never sit on screen showing contradictory windows.
    const [viewMode, setViewMode] = React.useState<"list" | "calendar">("list");
    const [calendarAnchor, setCalendarAnchor] = React.useState<Date>(() => getStartOfWeek(new Date()));
    const [calendarPeriod, setCalendarPeriod] = React.useState<CalendarPeriod>("week");

    const [recordOpen, setRecordOpen] = React.useState(false);
    const [detailId, setDetailId] = React.useState<string | null>(null);
    const [voidTarget, setVoidTarget] = React.useState<VisitorRow | null>(null);
    const [voidReason, setVoidReason] = React.useState("");

    // Any filter change invalidates the current page number.
    React.useEffect(() => {
        setPage(1);
    }, [search, dateFrom, dateTo, visitorType, recordStatus]);

    const params = {
        paginate: "true",
        page: String(page),
        limit: String(PAGE_SIZE),
        ...(search && { search }),
        ...(dateFrom && { date_from: dateFrom }),
        ...(dateTo && { date_to: dateTo }),
        ...(visitorType && { visitor_type: visitorType }),
        ...(recordStatus !== "active" && { record_status: recordStatus }),
        sortBy: sort.by,
        sortDir: sort.dir,
    };

    const { data, isLoading } = useQuery<ListResponse>({
        queryKey: ["visitor-logs", params],
        queryFn: () => apiGet<ListResponse>(`/visitor-logs?${new URLSearchParams(params)}`),
    });

    const visits = data?.visits ?? [];
    const counts = data?.meta?.counts;

    /*
     * The calendar's own fetch — the whole period, unpaginated.
     *
     * It cannot reuse the list query: that one is 20 rows a page, so a month
     * view would silently draw only the newest twenty visits and read as a quiet
     * month rather than a truncated one. `enabled` keeps it from running at all
     * while the list is on screen.
     *
     * Unpaginated is safe at register volumes — a venue signs in a handful of
     * contractors a day, not thousands — and the response is trimmed to the two
     * fields a cell needs before it reaches the component.
     */
    const calendarRange = React.useMemo(() => {
        const dates = generateDateRange(calendarAnchor, calendarPeriod);
        return { from: dates[0], to: dates[dates.length - 1] };
    }, [calendarAnchor, calendarPeriod]);

    const { data: calendarVisits, isLoading: calendarLoading } = useQuery<VisitorRow[]>({
        queryKey: ["visitor-logs", "calendar", calendarRange.from, calendarRange.to, recordStatus],
        queryFn: () => apiGet<VisitorRow[]>(
            `/visitor-logs?date_from=${calendarRange.from}&date_to=${calendarRange.to}` +
            (recordStatus !== "active" ? `&record_status=${recordStatus}` : "")
        ),
        enabled: viewMode === "calendar",
    });

    const calendarEntries = React.useMemo(
        () => (calendarVisits ?? []).map((v) => ({
            visit_date: v.visit_date,
            visitor_type: v.visitor_type,
        })),
        [calendarVisits],
    );

    /** Calendar day -> the list, filtered to that one day. */
    const openDateInList = (dateKey: string) => {
        setDateFrom(dateKey);
        setDateTo(dateKey);
        setViewMode("list");
    };

    const voidMutation = useMutation({
        mutationFn: (opts: { id: string; reason: string }) =>
            apiDelete(`/visitor-logs/${opts.id}?reason=${encodeURIComponent(opts.reason)}`),
        onSuccess: () => {
            toast.success("Visitor record voided");
            queryClient.invalidateQueries({ queryKey: ["visitor-logs"] });
            setVoidTarget(null);
            setVoidReason("");
        },
        onError: (err: any) => toast.error(err?.message || "Could not void the record"),
    });

    const today = () => {
        const d = getDateInTimezone(new Date().toISOString(), businessTimezone);
        setDateFrom(d);
        setDateTo(d);
    };

    const columns: Column<VisitorRow>[] = [
        {
            key: "arrived_at",
            label: "Arrived",
            sortable: true,
            className: "whitespace-nowrap",
            // Business timezone, never the browser's — see lib/timezone-utils.ts.
            render: (row) => formatInTimezone(row.arrived_at, ARRIVED_FORMAT, businessTimezone),
        },
        {
            key: "visitor_name",
            label: "Visitor",
            sortable: true,
            render: (row) => (
                <div className={row.record_status === "voided" ? "opacity-60" : ""}>
                    <span className={`font-medium ${row.record_status === "voided" ? "line-through" : ""}`}>
                        {row.visitor_name}
                    </span>
                    {row.visitor_phone && (
                        <span className="block text-xs text-[hsl(var(--muted-foreground))]">
                            {row.visitor_phone}
                        </span>
                    )}
                </div>
            ),
        },
        {
            key: "visitor_company",
            label: "Company",
            sortable: true,
            render: (row) => row.visitor_company || "—",
        },
        {
            key: "visitor_type",
            label: "Type",
            sortable: true,
            render: (row) => (
                <StatusBadge status={row.visitor_type} label={VISITOR_TYPE_LABELS[row.visitor_type]} />
            ),
        },
        {
            key: "visit_purpose",
            label: "Purpose",
            render: (row) => (
                <span title={row.visit_purpose ?? ""} className="block max-w-55 truncate">
                    {row.visit_purpose || "—"}
                </span>
            ),
        },
        {
            key: "visitor_signature_url",
            label: "Signature",
            render: (row) => (
                <StatusBadge status={row.visitor_signature_url ? "signed" : "unsigned"} />
            ),
        },
        {
            key: "recorded_by_name",
            label: "Recorded by",
            render: (row) => {
                if (!row.recorded_by_name) return "—";
                return (
                    <div>
                        <span className="block">{row.recorded_by_name}</span>
                        {row.recorded_by_role && (
                            <span className="block text-[10px] uppercase tracking-wide text-[hsl(var(--muted-foreground))]">
                                {ROLE_LABELS[row.recorded_by_role] ?? row.recorded_by_role}
                            </span>
                        )}
                    </div>
                );
            },
        },
        {
            key: "actions",
            label: "",
            className: "text-right",
            /*
             * stopPropagation is load-bearing. DataTable puts its onClick on the
             * <tr> (data-table.tsx:371), so without it a click on Void ALSO
             * fired onRowClick — opening the detail dialog on top of the void
             * dialog, which is what made the void prompt look blurred out behind
             * an unwanted view modal.
             */
            render: (row) => (
                <div className="flex justify-end gap-1.5">
                    <Button
                        size="sm"
                        variant="outline"
                        onClick={(e) => {
                            e.stopPropagation();
                            setDetailId(row.visit_id);
                        }}
                    >
                        View
                    </Button>
                    {mayVoid && (
                        <Button
                            size="sm"
                            variant="ghost"
                            disabled={row.record_status === "voided"}
                            onClick={(e) => {
                                e.stopPropagation();
                                setVoidTarget(row);
                            }}
                            className="text-rose-600 hover:bg-rose-50"
                        >
                            Void
                        </Button>
                    )}
                </div>
            ),
        },
    ];

    const hasFilters = !!(dateFrom || dateTo || visitorType || recordStatus !== "active");
    const activeFilterCount =
        (dateFrom ? 1 : 0) + (dateTo ? 1 : 0) + (visitorType ? 1 : 0) +
        (recordStatus !== "active" ? 1 : 0);

    const clearFilters = () => {
        setDateFrom(""); setDateTo(""); setVisitorType("");
        setRecordStatus("active");
    };

    /*
     * One definition of the controls, rendered inline on desktop and inside the
     * filter sheet on a phone.
     *
     * On desktop every control is EXACTLY h-10 and carries its label INSIDE its
     * own bordered box, the way the attendance filters do. The previous version
     * stacked a label above From and To but hid the labels on the selects, so
     * those two boxes were ~16px taller than everything beside them and the
     * whole row sat off-centre against the h-10 search field. Labels inside the
     * control mean one height for the row and nothing to align.
     *
     * The phone keeps stacked labels — inside a sheet there is width to spare
     * and no neighbouring row to line up with.
     */
    const dateField = (
        label: string,
        value: string,
        onChange: (next: string) => void,
    ) => (
        <>
            {/* Phone: label above, full-width control. */}
            <div className="space-y-1 lg:hidden">
                <label className="text-[11px] text-[hsl(var(--muted-foreground))]">{label}</label>
                <Input type="date" value={value} onChange={(e) => onChange(e.target.value)} />
            </div>

            {/* Desktop: label inside the box, so the row is one height. */}
            <div className="hidden h-10 items-center gap-2 rounded-lg border border-[hsl(var(--input))] px-3 lg:flex">
                <span className="text-xs font-medium text-[hsl(var(--muted-foreground))]">
                    {label}
                </span>
                <input
                    type="date"
                    value={value}
                    onChange={(e) => onChange(e.target.value)}
                    className="bg-transparent text-sm focus:outline-none"
                />
            </div>
        </>
    );

    const filterControls = (
        <div className="grid grid-cols-2 gap-3 lg:flex lg:flex-wrap lg:items-center lg:gap-2">
            {dateField("From", dateFrom, setDateFrom)}
            {dateField("To", dateTo, setDateTo)}

            <div className="col-span-2 space-y-1 lg:col-span-1 lg:space-y-0">
                <label className="text-[11px] text-[hsl(var(--muted-foreground))] lg:hidden">
                    Visitor type
                </label>
                <NativeSelect
                    value={visitorType}
                    onChange={(e) => setVisitorType(e.target.value)}
                    className="lg:h-10 lg:w-auto"
                >
                    <option value="">All types</option>
                    {VISITOR_TYPES.map(t => (
                        <option key={t} value={t}>{VISITOR_TYPE_LABELS[t]}</option>
                    ))}
                </NativeSelect>
            </div>

            {mayVoid && (
                <div className="col-span-2 space-y-1 lg:col-span-1 lg:space-y-0">
                    <label className="text-[11px] text-[hsl(var(--muted-foreground))] lg:hidden">
                        Record status
                    </label>
                    <NativeSelect
                        value={recordStatus}
                        onChange={(e) => setRecordStatus(e.target.value)}
                        className="lg:h-10 lg:w-auto"
                    >
                        <option value="active">Active</option>
                        <option value="voided">Voided</option>
                        <option value="all">All records</option>
                    </NativeSelect>
                </div>
            )}

            <Button
                variant="outline"
                onClick={today}
                className="col-span-2 h-11 lg:col-span-1 lg:h-10"
            >
                <Clock size={15} className="mr-1.5 lg:hidden" />
                Today
            </Button>

            {hasFilters && (
                <Button
                    variant="ghost"
                    onClick={clearFilters}
                    className="col-span-2 h-11 text-[hsl(var(--muted-foreground))] lg:col-span-1 lg:h-10"
                >
                    Clear
                </Button>
            )}
        </div>
    );

    /* Same control, icons and placement as the attendance page. */
    const viewToggle = (
        <div className="flex shrink-0 items-center rounded-lg bg-[hsl(var(--muted))] p-0.5">
            {([
                ["list", List, "List view"],
                ["calendar", CalendarDays, "Calendar view"],
            ] as const).map(([mode, Icon, title]) => (
                <button
                    key={mode}
                    onClick={() => setViewMode(mode)}
                    aria-pressed={viewMode === mode}
                    title={title}
                    className={cn(
                        "rounded-md p-2 transition-all",
                        viewMode === mode
                            ? "bg-[hsl(var(--card))] text-[hsl(var(--foreground))] shadow-sm"
                            : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
                    )}
                >
                    <Icon size={16} />
                </button>
            ))}
        </div>
    );

    /*
      One Filters button at every width, rather than the whole control bar
      inline above 1024px.

      Laid out inline, the bar wanted the view toggle, two date boxes, two
      selects, Today and Clear — about 840px — beside a 384px search field and
      two action buttons. That needs ~1550px of CONTENT width, which a laptop
      does not have once the sidebar has taken its share, so the controls ran
      into the buttons on the right. There was no width at which the inline
      version fitted and a laptop did not: it only ever looked right on a very
      wide monitor.

      The controls themselves are unchanged and still defined once — the sheet
      they open is where they now live on every screen, which also makes the
      desktop and phone versions of this page the same page.
    */
    const filters = (
        <div className="flex w-full flex-wrap items-center gap-2 lg:w-auto">
            {viewToggle}
            {/* The date range, type and status all belong to the list. The
                calendar carries its own period control, so offering these beside
                it would put two competing date pickers on one screen. */}
            {viewMode === "list" && (
                <Button
                    variant="outline"
                    onClick={() => setFiltersOpen(true)}
                    className="h-11 flex-1 justify-center gap-2 lg:h-10 lg:flex-none"
                >
                    <SlidersHorizontal size={16} />
                    Filters
                    {activeFilterCount > 0 && (
                        <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-[hsl(var(--brand))] px-1.5 text-[10px] font-bold text-white">
                            {activeFilterCount}
                        </span>
                    )}
                </Button>
            )}
        </div>
    );

    const pageActions = (
        <div className="flex items-center gap-1.5 sm:gap-2 w-auto shrink-0">
            {/*
              Hands the screen to the visitor rather than the staff member:
              full-screen form, no register behind it, resets itself after each
              sign-in. Staff still have Record Visitor for the times they take
              the details themselves.
            */}
            <Button
                variant="outline"
                onClick={() => router.push(`/${role}/visitor-log/kiosk`)}
                className="h-9 px-2.5 sm:px-3 text-xs sm:text-sm font-semibold gap-1.5 lg:h-10 shrink-0"
            >
                <MonitorSmartphone size={15} />
                <span className="hidden xs:inline">Kiosk</span>
                <span className="hidden sm:inline">Mode</span>
            </Button>
            <Button
                onClick={() => setRecordOpen(true)}
                className="h-9 px-2.5 sm:px-3 text-xs sm:text-sm font-semibold gap-1.5 lg:h-10 shrink-0"
            >
                <Plus size={15} />
                <span>Record</span>
                <span className="hidden sm:inline">Visitor</span>
            </Button>
        </div>
    );

    return (
        <DashboardLayout
            role={role}
            pageTitle="Visitor Log"
            pageDescription="Record and review non-employees entering the venue."
        >
            <div className="space-y-4">
                {/* Mobile Header: provides natural top gap and title context on mobile screens */}
                <div className="lg:hidden pt-3 pb-1 sm:pt-4 sm:pb-2">
                    <div>
                        <h1 className="text-xl font-bold tracking-tight text-[hsl(var(--foreground))]">
                            Visitor Log
                        </h1>
                        <p className="text-xs text-[hsl(var(--muted-foreground))] mt-0.5">
                            Record and review non-employees entering the venue.
                        </p>
                    </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5 sm:gap-3">
                    <Card className="p-3 sm:p-4">
                        <p className="text-[11px] text-[hsl(var(--muted-foreground))] sm:text-xs">
                            Visitors in range
                        </p>
                        <p className="mt-1 text-lg font-bold sm:text-2xl">{counts?.total ?? "—"}</p>
                    </Card>
                    <Card className="p-3 sm:p-4">
                        <p className="text-[11px] text-[hsl(var(--muted-foreground))] sm:text-xs">Signed</p>
                        <p className="mt-1 text-lg font-bold sm:text-2xl">
                            {counts ? `${counts.signed} / ${counts.total}` : "—"}
                        </p>
                    </Card>
                </div>

                {viewMode === "calendar" && (
                    <>
                        {/* The toggle and the page actions still need somewhere
                            to live when the DataTable is not rendering them. */}
                        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                            {filters}
                            {pageActions}
                        </div>

                        <VisitorCalendar
                            entries={calendarEntries}
                            loading={calendarLoading}
                            anchor={calendarAnchor}
                            onAnchorChange={setCalendarAnchor}
                            period={calendarPeriod}
                            onPeriodChange={setCalendarPeriod}
                            onSelectDate={openDateInList}
                        />
                    </>
                )}

                {viewMode === "list" && (
                    <DataTable<VisitorRow>
                        columns={columns}
                        data={visits}
                        loading={isLoading}
                        searchable
                        searchPlaceholder={isMobile
                            ? "Search name, company or time"
                            : "Search name, company, time (14:30) or date..."}
                        onSearch={setSearch}
                        filters={filters}
                        actions={pageActions}
                        serverPagination
                        totalItems={data?.meta?.total_count ?? 0}
                        pageSize={PAGE_SIZE}
                        page={page}
                        onPageChange={setPage}
                        onSort={(key, dir) => setSort({ by: key, dir })}
                        onRowClick={(row) => setDetailId(row.visit_id)}
                        emptyIcon={<UserCheck size={40} />}
                        emptyMessage="No visitors recorded for these filters"
                        /*
                         * Mobile Card: Simple, compact and high-density visitor card
                         * designed specifically for mobile touch screens.
                         */
                        mobileCardRender={(row) => {
                            const voided = row.record_status === "voided";
                            const initials = row.visitor_name
                                ? row.visitor_name.split(" ").map(n => n[0]).filter(Boolean).slice(0, 2).join("").toUpperCase()
                                : "V";

                            return (
                                <div className="flex items-center gap-3 p-3 active:bg-[hsl(var(--muted))]/30 transition-colors">
                                    {/* Left Avatar / Initials */}
                                    <div className={cn(
                                        "flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-bold transition-all",
                                        voided
                                            ? "bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))]"
                                            : "bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))]"
                                    )}>
                                        {initials}
                                    </div>

                                    {/* Center Visitor Details */}
                                    <div className="min-w-0 flex-1">
                                        <div className="flex items-center gap-1.5 truncate">
                                            <p className={cn(
                                                "truncate text-sm font-semibold text-[hsl(var(--foreground))]",
                                                voided && "line-through opacity-60"
                                            )}>
                                                {row.visitor_name}
                                            </p>
                                            {row.visitor_company && (
                                                <span className="truncate text-xs text-[hsl(var(--muted-foreground))] shrink-0 max-w-30">
                                                    · {row.visitor_company}
                                                </span>
                                            )}
                                        </div>

                                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-[hsl(var(--muted-foreground))]">
                                            <span className="tabular-nums font-medium text-[hsl(var(--foreground))]">
                                                {formatInTimezone(row.arrived_at, ARRIVED_FORMAT, businessTimezone)}
                                            </span>
                                            <span>·</span>
                                            <span className="capitalize">{VISITOR_TYPE_LABELS[row.visitor_type] ?? row.visitor_type}</span>
                                            <span>·</span>
                                            {row.visitor_signature_url ? (
                                                <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-[hsl(var(--success-fg))]">
                                                    <PenLine size={10} /> Signed
                                                </span>
                                            ) : (
                                                <span className="text-[10px] text-[hsl(var(--muted-foreground))]/80">
                                                    Unsigned
                                                </span>
                                            )}
                                        </div>
                                    </div>

                                    {/* Right Status / Action */}
                                    <div className="flex shrink-0 items-center gap-1.5">
                                        {voided ? (
                                            <span className="rounded-full bg-rose-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-rose-600">
                                                Voided
                                            </span>
                                        ) : mayVoid ? (
                                            <Button
                                                size="sm"
                                                variant="ghost"
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    setVoidTarget(row);
                                                }}
                                                className="h-7 px-2 text-xs text-rose-600 hover:bg-rose-50 hover:text-rose-700"
                                            >
                                                Void
                                            </Button>
                                        ) : (
                                            <ChevronRight size={16} className="text-[hsl(var(--muted-foreground))]/60" />
                                        )}
                                    </div>
                                </div>
                            );
                        }}
                    />
                )}
            </div>

            <RecordVisitorDialog
                open={recordOpen}
                onClose={() => setRecordOpen(false)}
                recordedByName={fullName}
            />

            <VisitorDetailDialog visitId={detailId} onClose={() => setDetailId(null)} />

            {/*
              A plain Dialog rather than ConfirmationModal: the reason is
              mandatory, and ConfirmationModal takes no children to put the
              field in. Requiring the reason here — not just server-side — is
              the point, since it is the only explanation the register will
              ever carry for why a record was retracted.
            */}
            <Dialog
                open={!!voidTarget}
                onOpenChange={(o) => {
                    if (!o && !voidMutation.isPending) { setVoidTarget(null); setVoidReason(""); }
                }}
            >
                <DialogContent variant="sheet" className="sm:max-w-110">
                    <DialogHeader className={sheetHeaderClass}>
                        <DialogTitle>Void the record for {voidTarget?.visitor_name}?</DialogTitle>
                        <DialogDescription>
                            The record stays in the register, marked as voided — it is never
                            deleted. Give a reason so the register explains itself later.
                        </DialogDescription>
                    </DialogHeader>

                    <div className="space-y-1.5 py-2">
                        <Label>Reason <RequiredMark filled={voidReason.trim() !== ""} /></Label>
                        {/*
                          autoFocus only above the sheet breakpoint. On a phone,
                          focusing on open throws the keyboard up over the sheet
                          before the reader has seen what they are voiding.
                        */}
                        <Input
                            autoFocus={!isMobile}
                            value={voidReason}
                            onChange={(e) => setVoidReason(e.target.value)}
                            placeholder="e.g. Duplicate of the 9:15am entry"
                        />
                    </div>

                    <DialogFooter className="gap-2">
                        <Button
                            variant="outline"
                            disabled={voidMutation.isPending}
                            onClick={() => { setVoidTarget(null); setVoidReason(""); }}
                            className="h-11 sm:h-10"
                        >
                            Cancel
                        </Button>
                        <Button
                            disabled={voidMutation.isPending || !voidReason.trim()}
                            onClick={() => voidTarget && voidMutation.mutate({
                                id: voidTarget.visit_id,
                                reason: voidReason.trim(),
                            })}
                            className="h-11 bg-rose-600 text-white hover:bg-rose-700 sm:h-10"
                        >
                            {voidMutation.isPending ? "Voiding…" : "Void record"}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* The filter controls, at every width — see the note on `filters`.
                `variant="sheet"` is already responsive: a bottom sheet below
                640px, an ordinary centred dialog above it. */}
            <Dialog open={filtersOpen} onOpenChange={setFiltersOpen}>
                <DialogContent variant="sheet">
                    <DialogHeader className={sheetHeaderClass}>
                        <DialogTitle>Filter the register</DialogTitle>
                        <DialogDescription>
                            Narrow the list by date, visitor type or record status.
                        </DialogDescription>
                    </DialogHeader>

                    <DialogBody className="py-3">{filterControls}</DialogBody>

                    <DialogFooter>
                        <Button className="h-11" onClick={() => setFiltersOpen(false)}>
                            Show {data?.meta?.total_count ?? 0} result
                            {(data?.meta?.total_count ?? 0) === 1 ? "" : "s"}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </DashboardLayout>
    );
}
