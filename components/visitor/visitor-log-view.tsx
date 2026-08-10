"use client";

import React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { UserCheck, Plus, SlidersHorizontal, PenLine, Building2, Clock } from "lucide-react";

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
import { useBusinessTimezone } from "@/lib/timezone-context";
import { formatInTimezone, getDateInTimezone } from "@/lib/timezone-utils";
import { VISITOR_TYPES, VISITOR_TYPE_LABELS } from "@/lib/visitor-utils";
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
    const queryClient = useQueryClient();
    const { fullName } = useAuth();
    const { businessTimezone } = useBusinessTimezone();
    const isMobile = useIsMobile();
    const isOwner = role === "owner";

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
                    {isOwner && (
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
     * filter sheet on a phone. The wrapper decides the axis — a grid that is one
     * column on a phone and an auto-flow row on desktop — so the controls
     * themselves carry no layout assumptions and cannot drift apart.
     */
    const filterControls = (
        <div className="grid grid-cols-2 gap-3 lg:flex lg:flex-wrap lg:items-end lg:gap-2">
            <div className="space-y-1">
                <label className="text-[11px] text-[hsl(var(--muted-foreground))]">From</label>
                <Input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)}
                    className="lg:h-9 lg:w-37.5" />
            </div>
            <div className="space-y-1">
                <label className="text-[11px] text-[hsl(var(--muted-foreground))]">To</label>
                <Input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)}
                    className="lg:h-9 lg:w-37.5" />
            </div>

            <div className="col-span-2 space-y-1 lg:col-span-1">
                <label className="text-[11px] text-[hsl(var(--muted-foreground))] lg:hidden">
                    Visitor type
                </label>
                <NativeSelect
                    value={visitorType}
                    onChange={(e) => setVisitorType(e.target.value)}
                    className="lg:w-auto"
                >
                    <option value="">All types</option>
                    {VISITOR_TYPES.map(t => (
                        <option key={t} value={t}>{VISITOR_TYPE_LABELS[t]}</option>
                    ))}
                </NativeSelect>
            </div>

            {isOwner && (
                <div className="col-span-2 space-y-1 lg:col-span-1">
                    <label className="text-[11px] text-[hsl(var(--muted-foreground))] lg:hidden">
                        Record status
                    </label>
                    <NativeSelect
                        value={recordStatus}
                        onChange={(e) => setRecordStatus(e.target.value)}
                        className="lg:w-auto"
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
                className="col-span-2 h-11 lg:col-span-1 lg:h-9"
            >
                <Clock size={15} className="mr-1.5 lg:hidden" />
                Today
            </Button>

            {hasFilters && (
                <Button
                    variant="ghost"
                    onClick={clearFilters}
                    className="col-span-2 h-11 text-[hsl(var(--muted-foreground))] lg:col-span-1 lg:h-9"
                >
                    Clear
                </Button>
            )}
        </div>
    );

    const filters = isMobile ? (
        <Button
            variant="outline"
            onClick={() => setFiltersOpen(true)}
            className="h-11 w-full justify-center gap-2"
        >
            <SlidersHorizontal size={16} />
            Filters
            {activeFilterCount > 0 && (
                <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-[hsl(var(--brand))] px-1.5 text-[10px] font-bold text-white">
                    {activeFilterCount}
                </span>
            )}
        </Button>
    ) : filterControls;

    return (
        <DashboardLayout
            role={role}
            pageTitle="Visitor Log"
            pageDescription="Record and review non-employees entering the venue."
        >
            <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                    <Card className="p-3 sm:p-4">
                        <p className="text-[11px] text-[hsl(var(--muted-foreground))] sm:text-xs">
                            Visitors in range
                        </p>
                        <p className="mt-1 text-xl font-bold sm:text-2xl">{counts?.total ?? "—"}</p>
                    </Card>
                    <Card className="p-3 sm:p-4">
                        <p className="text-[11px] text-[hsl(var(--muted-foreground))] sm:text-xs">Signed</p>
                        <p className="mt-1 text-xl font-bold sm:text-2xl">
                            {counts ? `${counts.signed} / ${counts.total}` : "—"}
                        </p>
                    </Card>
                </div>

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
                    actions={
                        <Button
                            onClick={() => setRecordOpen(true)}
                            className="h-11 w-full gap-1.5 lg:h-10 lg:w-auto"
                        >
                            <Plus size={16} /> Record Visitor
                        </Button>
                    }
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
                     * Without this the mobile fallback stacks all eight columns as
                     * label/value rows — including the actions cell, which renders
                     * its two buttons squashed against the right edge under the
                     * heading "". This picks the four facts that identify a visit
                     * and puts the whole card behind the row tap that opens the
                     * detail sheet.
                     */
                    mobileCardRender={(row) => {
                        const voided = row.record_status === "voided";
                        return (
                            <div className="flex flex-col gap-2.5 p-4 active:bg-[hsl(var(--muted))]/30">
                                <div className="flex items-start justify-between gap-3">
                                    <div className={cn("min-w-0", voided && "opacity-60")}>
                                        <p className={cn(
                                            "truncate font-bold text-[hsl(var(--foreground))]",
                                            voided && "line-through"
                                        )}>
                                            {row.visitor_name}
                                        </p>
                                        {row.visitor_company && (
                                            <p className="mt-0.5 flex items-center gap-1 truncate text-xs text-[hsl(var(--muted-foreground))]">
                                                <Building2 size={11} className="shrink-0" />
                                                {row.visitor_company}
                                            </p>
                                        )}
                                    </div>
                                    <span className="shrink-0 text-right text-xs font-bold tabular-nums text-[hsl(var(--brand))]">
                                        {formatInTimezone(row.arrived_at, ARRIVED_FORMAT, businessTimezone)}
                                    </span>
                                </div>

                                {row.visit_purpose && (
                                    <p className="line-clamp-2 text-xs text-[hsl(var(--muted-foreground))]">
                                        {row.visit_purpose}
                                    </p>
                                )}

                                <div className="flex flex-wrap items-center gap-1.5">
                                    <StatusBadge
                                        status={row.visitor_type}
                                        label={VISITOR_TYPE_LABELS[row.visitor_type]}
                                    />
                                    {row.visitor_signature_url ? (
                                        <span className="flex items-center gap-1 rounded-full bg-[hsl(var(--success-light))]/30 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-[hsl(var(--success))]">
                                            <PenLine size={10} /> Signed
                                        </span>
                                    ) : (
                                        <span className="rounded-full bg-[hsl(var(--muted))] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-[hsl(var(--muted-foreground))]">
                                            Unsigned
                                        </span>
                                    )}
                                    {voided && (
                                        <span className="rounded-full bg-rose-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-rose-600">
                                            Voided
                                        </span>
                                    )}
                                </div>

                                <div className="flex items-center justify-between gap-2 border-t border-[hsl(var(--border))] pt-2.5">
                                    <span className="truncate text-[11px] text-[hsl(var(--muted-foreground))]">
                                        {row.recorded_by_name
                                            ? `By ${row.recorded_by_name}`
                                            : "Recorder unknown"}
                                    </span>
                                    {isOwner && !voided && (
                                        // stopPropagation for the same reason as the desktop
                                        // actions column: the card itself opens the detail sheet.
                                        <Button
                                            size="sm"
                                            variant="ghost"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                setVoidTarget(row);
                                            }}
                                            className="h-9 shrink-0 px-3 text-rose-600 hover:bg-rose-50"
                                        >
                                            Void
                                        </Button>
                                    )}
                                </div>
                            </div>
                        );
                    }}
                />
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

            {/* Mobile filter sheet — holds the same controls the desktop bar
                shows inline, so there is only one definition of them. Mounted
                only on mobile, where it is the only way in: above the
                breakpoint the controls are already on the page. */}
            <Dialog open={isMobile && filtersOpen} onOpenChange={setFiltersOpen}>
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
