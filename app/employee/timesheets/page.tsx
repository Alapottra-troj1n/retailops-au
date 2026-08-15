"use client";

import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { DashboardLayout } from "@/components/layout";
import { MetricCard } from "@/components/ui/card";
import { apiGet } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import {
    DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { FileText, DollarSign, Clock, Hourglass, Filter, X } from "lucide-react";
import { cn, formatDecimalHours } from "@/lib/utils";
import { TimesheetTable, type TimesheetRecord } from "@/components/timesheet/timesheet-table";
import { TimesheetDetailDialog } from "@/components/timesheet/timesheet-detail-dialog";

type StatusKey = "all" | "pending" | "approved" | "rejected";

const STATUS_OPTIONS: { key: StatusKey; label: string }[] = [
    { key: "all", label: "All" },
    { key: "pending", label: "Pending" },
    { key: "approved", label: "Approved" },
    { key: "rejected", label: "Rejected" },
];

export default function EmployeeTimesheetsPage() {
    const [statusFilter, setStatusFilter] = useState<StatusKey>("all");
    const [detailTs, setDetailTs] = useState<TimesheetRecord | null>(null);

    // The API scopes this to the signed-in employee.
    const { data: timesheets = [], isLoading } = useQuery({
        queryKey: ["my-timesheets"],
        queryFn: () => apiGet<TimesheetRecord[]>("/timesheets"),
    });

    const filtered = statusFilter === "all"
        ? timesheets
        : timesheets.filter(t => t.status === statusFilter);

    const counts: Record<StatusKey, number> = {
        all: timesheets.length,
        pending: timesheets.filter(t => t.status === "pending").length,
        approved: timesheets.filter(t => t.status === "approved").length,
        rejected: timesheets.filter(t => t.status === "rejected").length,
    };

    const totalHours = timesheets.reduce((sum, t) => sum + (t.actual_hours || 0), 0);
    const totalPay = timesheets
        .filter(t => t.status === "approved")
        .reduce((sum, t) => sum + (t.gross_pay || 0), 0);

    return (
        <DashboardLayout
            role="employee"
            pageTitle="My Timesheets"
            pageDescription="Your recorded hours and their approval status"
        >
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-4 mb-4 sm:mb-5">
                {/* On a phone these cards are icon-only, so the glyph is the whole
                    label — it has to name the measure, not just decorate it.
                    Awaiting Approval was a clock (which reads as elapsed time)
                    and Total Hours was a calendar (which reads as dates): an
                    hourglass for waiting and a clock for hours put each one on
                    the right idea, and the shapes stay distinct from each other. */}
                <MetricCard compact title="Timesheets" value={timesheets.length} icon={<FileText size={24} />} />
                <MetricCard compact title="Awaiting Approval" value={counts.pending} icon={<Hourglass size={24} />} />
                <MetricCard compact title="Total Hours" value={formatDecimalHours(totalHours)} icon={<Clock size={24} />} />
                <MetricCard compact title="Approved Gross" value={`$${totalPay.toLocaleString("en-AU", { minimumFractionDigits: 2 })}`} icon={<DollarSign size={24} />} />
            </div>

            {/* Read-only: no approve, reject or edit handlers are passed, so no
                row actions render. */}
            <TimesheetTable
                records={filtered}
                role="employee"
                loading={isLoading}
                onRowClick={setDetailTs}
                emptyMessage={
                    statusFilter === "all"
                        ? "No timesheets yet. They appear here once your manager generates them from your attendance."
                        : `No ${statusFilter} timesheets`
                }
                filters={
                    <>
                        {/* Status sits in the table's filter bar rather than as a
                            tab row — on a phone the tabs consumed a whole line and
                            pushed the records below the fold. The counts they
                            carried are preserved on each option. */}
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <Button variant="outline" className="h-9 gap-2 rounded-lg border-[hsl(var(--border))] px-3 shadow-sm shrink-0">
                                    <Filter size={14} className="text-[hsl(var(--muted-foreground))]" aria-hidden="true" />
                                    <span className="hidden sm:inline-block font-semibold">
                                        Status: {STATUS_OPTIONS.find(o => o.key === statusFilter)?.label}
                                    </span>
                                    <span className="ml-1 px-1.5 py-0.5 rounded-full bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))] text-[9px] font-black">
                                        {counts[statusFilter]}
                                    </span>
                                </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-48 rounded-xl shadow-xl">
                                {STATUS_OPTIONS.map(opt => (
                                    <DropdownMenuItem
                                        key={opt.key}
                                        onClick={() => setStatusFilter(opt.key)}
                                        className={cn(
                                            "flex items-center justify-between cursor-pointer rounded-lg py-2 transition-all",
                                            statusFilter === opt.key && "bg-[hsl(var(--brand-light))]/50 text-[hsl(var(--brand))]"
                                        )}
                                    >
                                        <span className="font-medium">{opt.label}</span>
                                        <span className="text-xs text-[hsl(var(--muted-foreground))]">{counts[opt.key]}</span>
                                    </DropdownMenuItem>
                                ))}
                            </DropdownMenuContent>
                        </DropdownMenu>

                        {statusFilter !== "all" && (
                            <Button
                                variant="ghost"
                                size="icon"
                                onClick={() => setStatusFilter("all")}
                                aria-label="Clear status filter"
                                className="h-9 w-9 -ml-2 shrink-0 text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                            >
                                <X size={14} aria-hidden="true" />
                            </Button>
                        )}
                    </>
                }
            />

            <TimesheetDetailDialog
                timesheet={detailTs}
                showEmployee={false}
                onClose={() => setDetailTs(null)}
            />
        </DashboardLayout>
    );
}
