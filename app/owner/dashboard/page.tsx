"use client";

/**
 * Owner dashboard.
 *
 * One filter row (Daily / Weekly (default) / Fortnightly / Monthly / Quarterly
 * / Yearly / Custom, with prev / next) scopes every card. All cards except the
 * per-employee hours card read one /analytics/dashboard-report response.
 * Rebuilt 2026-11-06; see Dashboard_Reports_Implementation.md.
 */

import React, { useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { DashboardLayout } from "@/components/layout";
import { apiGet } from "@/lib/api-client";
import { stepAnchor, type DashboardPeriod } from "@/lib/dashboard-period";
import { PeriodFilter, type PeriodFilterValue } from "@/components/dashboard/period-filter";
import {
    KpiRow,
    LabourVsRevenueCard,
    SalesReportCard,
    LabourHoursCard,
    TrendReportCard,
    ChecklistReportCard,
    type DashboardReport,
} from "@/components/dashboard/report-cards";
import { LabourTimeCard } from "@/components/dashboard/labour-time-card";

function reportUrl(f: PeriodFilterValue): string {
    const q = new URLSearchParams({ period: f.period });
    if (f.period === "custom") {
        q.set("from", f.customFrom);
        q.set("to", f.customTo);
    } else if (f.anchor) {
        q.set("anchor", f.anchor);
    }
    return `/analytics/dashboard-report?${q.toString()}`;
}

export default function OwnerDashboardPage() {
    // Xero connect / error banner, from the OAuth redirect's query string
    const [xeroStatusParam, setXeroStatusParam] = useState<string | null>(null);
    const [xeroErrorMsg, setXeroErrorMsg] = useState<string | null>(null);
    // Read after mount: the query string isn't available during prerender.
    useEffect(() => {
        const searchParams = new URLSearchParams(window.location.search);
        // eslint-disable-next-line react-hooks/set-state-in-effect -- one-off read of the redirect's query string
        setXeroStatusParam(searchParams.get("xero"));
        setXeroErrorMsg(searchParams.get("msg"));
    }, []);

    const [filter, setFilter] = useState<PeriodFilterValue>({
        period: "weekly",
        anchor: null,
        customFrom: "",
        customTo: "",
    });

    const { data: report, isLoading, isFetching, isError, error, refetch } = useQuery({
        queryKey: ["owner-dashboard-report", filter.period, filter.anchor, filter.customFrom, filter.customTo],
        queryFn: () => apiGet<DashboardReport>(reportUrl(filter)),
        staleTime: 60 * 1000,
        // Keep the previous range on screen (faded) while the next one loads.
        placeholderData: keepPreviousData,
    });

    const busy = isFetching && !isLoading;
    const isCurrent = !!report && report.range.from <= report.today && report.today <= report.range.to;

    const onStep = (dir: 1 | -1) => {
        if (filter.period === "custom" || !report) return;
        const base = filter.anchor ?? report.anchor;
        setFilter({ ...filter, anchor: stepAnchor(filter.period as Exclude<DashboardPeriod, "custom">, base, dir) });
    };

    // The custom picker opens on the range currently shown.
    const filterValue: PeriodFilterValue = {
        ...filter,
        customFrom: filter.customFrom || report?.range.from || "",
        customTo: filter.customTo || report?.range.to || "",
    };

    return (
        <DashboardLayout
            role="owner"
            pageTitle="Dashboard"
            pageDescription="Sales, labour and checklists for the selected period"
        >
            {xeroStatusParam === "connected" && (
                <div className="mb-6 flex items-center gap-3 rounded-xl border border-[hsl(var(--success))]/20 bg-[hsl(var(--success-light))] p-4">
                    <CheckCircle2 size={20} className="shrink-0 text-[hsl(var(--success))]" />
                    <div>
                        <p className="text-sm font-semibold text-[hsl(var(--success-fg))]">Xero connected</p>
                        <p className="text-sm text-[hsl(var(--success-fg))]/80">Your business accounts are synced with Xero.</p>
                    </div>
                </div>
            )}
            {xeroStatusParam === "error" && (
                <div className="mb-6 flex items-center gap-3 rounded-xl border border-[hsl(var(--danger))]/20 bg-[hsl(var(--danger-light))] p-4">
                    <AlertTriangle size={20} className="shrink-0 text-[hsl(var(--danger))]" />
                    <div>
                        <p className="text-sm font-semibold text-[hsl(var(--danger-fg))]">Xero connection failed</p>
                        <p className="text-sm text-[hsl(var(--danger-fg))]/80">{xeroErrorMsg || "Something went wrong. Try reconnecting in Settings."}</p>
                    </div>
                </div>
            )}

            <PeriodFilter
                value={filterValue}
                onChange={setFilter}
                title={report?.title ?? null}
                isCurrent={isCurrent}
                onStep={onStep}
                busy={busy}
            />

            {isError && (
                <div className="mb-6 flex items-center justify-between gap-3 rounded-xl border border-[hsl(var(--danger))]/20 bg-[hsl(var(--danger-light))] p-4">
                    <p className="text-sm text-[hsl(var(--danger-fg))]">
                        The report didn&apos;t load: {(error as Error)?.message || "unknown error"}.
                    </p>
                    <button type="button" onClick={() => refetch()} className="text-sm font-semibold text-[hsl(var(--danger-fg))] underline">
                        Try again
                    </button>
                </div>
            )}

            {report?.alert_status === "critical_high" && (
                <div className="mb-6 flex items-center gap-3 rounded-xl border border-[hsl(var(--danger))]/20 bg-[hsl(var(--danger-light))] p-4">
                    <AlertTriangle size={20} className="shrink-0 text-[hsl(var(--danger))]" />
                    <p className="text-sm text-[hsl(var(--danger-fg))]">
                        <strong className="font-semibold">High labour cost.</strong> Labour is {report.totals.labour_percentage?.toFixed(1)}% of sales for {report.title}, above your {report.threshold_max}% target.
                    </p>
                </div>
            )}

            <KpiRow report={report} loading={isLoading} />

            {isLoading || !report ? (
                <div className="flex h-72 items-center justify-center rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] text-sm text-[hsl(var(--muted-foreground))]">
                    {isError ? "No report to show." : "Loading report…"}
                </div>
            ) : (
                <div className="grid grid-cols-[minmax(0,1fr)] items-stretch gap-4 sm:gap-6 xl:grid-cols-[repeat(2,minmax(0,1fr))]">
                    <LabourVsRevenueCard report={report} busy={busy} />
                    <SalesReportCard report={report} busy={busy} />
                    <LabourHoursCard report={report} busy={busy} />
                    <LabourTimeCard from={report.range.from} to={report.range.to} />
                    <TrendReportCard report={report} busy={busy} />
                    <ChecklistReportCard report={report} busy={busy} />
                </div>
            )}
        </DashboardLayout>
    );
}
