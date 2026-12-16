"use client";

import React, { useEffect, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiGet, apiDelete } from "@/lib/api-client";
import { useModulePermissions } from "@/hooks/use-permissions";
import { useAuth } from "@/hooks/use-auth";
import { canAddManualComplianceLog } from "@/lib/compliance-manual";
import { ManualLogDialog } from "@/components/compliance/manual-log-dialog";
import { Download, Search, AlertTriangle, Trash2, SlidersHorizontal, ChevronDown, Plus } from "lucide-react";
import { toDateKey, shiftDateKey } from "@/lib/calendar-period";
import { dayLabel } from "@/lib/relative-when";
import { ComplianceReportDetailDialog } from "@/components/compliance/compliance-report-detail-dialog";
import { CompliancePhotoThumb, compliancePhotoGallery, isPhotoValue } from "@/components/compliance/compliance-photo";
import { formatComplianceValue, formatGridRow } from "@/lib/compliance-units";
import { toast } from "sonner";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    DialogFooter,
    sheetHeaderClass,
} from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/native-select";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";

/**
 * "Reports" tab of the compliance hub — filterable log history with CSV export.
 *
 * Previously app/{owner,manager}/compliance-reports/page.tsx. Those two had
 * genuinely diverged: the owner copy rendered a Signatures column that the
 * manager copy was missing entirely. That divergence is PRESERVED here via
 * `showSignatures` rather than silently resolved in either direction — turning
 * it on for managers would newly expose signature images to a role that could
 * not see them yesterday, and turning it off for owners would remove a column
 * they use. Flip the flag if the intent was for both roles to have it.
 */
export function ReportsPanel({ role }: { role: "owner" | "manager" }) {
    const queryClient = useQueryClient();
    const isMobile = useIsMobile();
    const showSignatures = role === "owner";
    /*
      Deleting a submitted log is a DELETE on /api/compliance-submissions/[id],
      which is gated on the `approvals` module rather than `compliance` -- see
      the registry: that route belongs to the approvals queue. Gating this
      button on `compliance` would ask a different question than the route
      answers and hide the control from someone allowed to use it.
    */
    const { canDelete } = useModulePermissions("approvals");

    // Manual entry: owners, managers and Compliance "Full access" only. Not
    // useModulePermissions' canWrite, which 'Add & edit' also clears.
    const { user } = useAuth();
    const canAddManual = !!user && canAddManualComplianceLog(user.role, user.permissions);
    const [manualOpen, setManualOpen] = useState(false);

    // Six filter controls stacked one per row fill a phone screen twice over
    // before a single result is visible, so they start collapsed there.
    const [filtersExpanded, setFiltersExpanded] = useState(false);
    const [logToDelete, setLogToDelete] = useState<any>(null);
    const [selectedReport, setSelectedReport] = useState<any>(null);
    const [templateId, setTemplateId] = useState("");
    const [status, setStatus] = useState("");
    const [dateFrom, setDateFrom] = useState("");
    const [dateTo, setDateTo] = useState("");

    /*
     * The list is paged now. `limit` grows rather than the offset moving, so
     * the table stays a single continuous list — the CSV export and the print
     * view both read from what is on screen, and a windowed page would have
     * silently exported one page of a year's logs.
     */
    const PAGE_SIZE = 50;
    const [limit, setLimit] = useState(PAGE_SIZE);

    // Any filter change starts the list again from the top.
    useEffect(() => { setLimit(PAGE_SIZE); }, [templateId, status, dateFrom, dateTo]);

    const { data: page, isLoading, isFetching } = useQuery({
        queryKey: ["compliance-reports", templateId, status, dateFrom, dateTo, limit],
        queryFn: () => {
            let path = "/compliance-reports?";
            if (templateId) path += `template_id=${templateId}&`;
            if (status) path += `status=${status}&`;
            if (dateFrom) path += `date_from=${dateFrom}&`;
            if (dateTo) path += `date_to=${dateTo}&`;
            path += `limit=${limit}&`;
            return apiGet<{ submissions: any[]; total: number; limit: number; offset: number; has_more: boolean }>(path);
        },
        placeholderData: (prev) => prev
    });

    const reports = page?.submissions ?? [];
    const totalReports = page?.total ?? 0;
    const hasMore = page?.has_more ?? false;

    const deleteLogMutation = useMutation({
        mutationFn: (id: string) => apiDelete(`/compliance-submissions/${id}`),
        onSuccess: () => {
            toast.success("Compliance log deleted successfully");
            queryClient.invalidateQueries({ queryKey: ["compliance-reports"] });
            queryClient.invalidateQueries({ queryKey: ["compliance-approvals-queue"] });
        },
        onError: (err: any) => {
            toast.error(err.message || "Failed to delete compliance log");
        }
    });

    // Populate the template selector
    const { data: templates = [] } = useQuery({
        queryKey: ["compliance-templates"],
        queryFn: () => apiGet<any[]>("/compliance-templates")
    });

    const activeFilterCount =
        [templateId, status, dateFrom, dateTo].filter(Boolean).length;

    /*
     * Period presets. A manager's question is "today" or "this week", not a
     * pair of date pickers, so the presets sit on the toolbar and the pickers
     * under Filters. The active preset is DERIVED from the two dates, so the
     * two controls cannot disagree: typing a custom range simply lights none.
     */
    const today = toDateKey(new Date());
    const PRESETS = [
        { key: "today", label: "Today", from: today, to: today },
        { key: "7", label: "7 days", from: shiftDateKey(today, -6), to: today },
        { key: "30", label: "30 days", from: shiftDateKey(today, -29), to: today },
        { key: "all", label: "All", from: "", to: "" },
    ] as const;
    const activePreset = PRESETS.find(p => p.from === dateFrom && p.to === dateTo)?.key ?? null;
    const applyPreset = (key: (typeof PRESETS)[number]["key"]) => {
        const p = PRESETS.find(x => x.key === key)!;
        setDateFrom(p.from);
        setDateTo(p.to);
    };

    // The summary line counts what is on screen, and says so.
    const cleanCount = reports.filter((r: any) => !(r.corrective_actions?.length > 0) && r.status !== "rejected" && !(r.values ?? []).some((v: any) => v.is_valid === false)).length;
    const flaggedCount = reports.length - cleanCount;

    const clearFilters = () => {
        setTemplateId("");
        setStatus(""); setDateFrom(""); setDateTo("");
    };

    const exportToCSV = () => {
        if (reports.length === 0) {
            toast.error("No reports available to export");
            return;
        }

        const headers = ["Date Logged", "Template Name", "Submitted By", "Status", "Corrective Action Logged", "Approved By", "Notes", "Entry", "Entered By", "Manual Reason"];
        const rows = reports.map((rep: any) => {
            const hasCa = rep.corrective_actions?.length > 0 ? rep.corrective_actions[0].action_taken : "None";
            const app = rep.approvals?.length > 0 ? `${rep.approvals[0].manager?.first_name || ""} ${rep.approvals[0].manager?.last_name || ""}`.trim() : "N/A";
            const appNotes = rep.approvals?.length > 0 ? rep.approvals[0].notes : "";

            return [
                new Date(rep.submitted_at).toLocaleDateString(),
                rep.template?.name || "",
                rep.submitted_by_name || "Unknown",
                rep.status,
                hasCa,
                app,
                appNotes,
                rep.is_manual ? "Manual" : "Form",
                rep.is_manual ? (rep.entered_by_name || "") : "",
                rep.is_manual ? (rep.manual_reason || "") : ""
            ];
        });

        const csvContent = [headers.join(","), ...rows.map(e => e.map(val => `"${String(val ?? "").replace(/"/g, '""')}"`).join(","))].join("\n");
        const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.setAttribute("href", url);
        link.setAttribute("download", `compliance_report_${new Date().toISOString().split('T')[0]}.csv`);
        link.style.visibility = 'hidden';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
        toast.success("CSV report exported successfully");
    };

    return (
        <>
            <div className="space-y-6">

                {/* Toolbar: the period a manager actually asks for, then
                    Filters and Export as quiet outline actions. The three
                    scorecards that used to sit here counted the loaded page and
                    called it a total; the summary line below says what it is. */}
                <div className="space-y-3 print:hidden">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div
                            role="group"
                            aria-label="Period"
                            className="flex items-center gap-0.5 rounded-lg border border-[hsl(var(--border))]/50 bg-[hsl(var(--muted))] p-0.5"
                        >
                            {PRESETS.map(p => (
                                <button
                                    key={p.key}
                                    type="button"
                                    aria-pressed={activePreset === p.key}
                                    onClick={() => applyPreset(p.key)}
                                    className={cn(
                                        "h-9 rounded-md px-3 text-xs font-semibold transition-all",
                                        activePreset === p.key
                                            ? "bg-[hsl(var(--card))] text-[hsl(var(--foreground))] shadow-xs"
                                            : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                                    )}
                                >
                                    {p.label}
                                </button>
                            ))}
                        </div>

                        <div className="flex items-center gap-2">
                            <Button
                                type="button"
                                variant="outline"
                                onClick={() => setFiltersExpanded(v => !v)}
                                aria-expanded={filtersExpanded}
                                className="h-9 gap-1.5 px-3 text-xs font-semibold"
                            >
                                <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                                Filters
                                {activeFilterCount > 0 && (
                                    <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-[hsl(var(--brand))] px-1 text-[10px] font-bold text-white">
                                        {activeFilterCount}
                                    </span>
                                )}
                                <ChevronDown className={cn("h-3.5 w-3.5 text-[hsl(var(--muted-foreground))] transition-transform", filtersExpanded && "rotate-180")} aria-hidden="true" />
                            </Button>
                            <Button
                                type="button"
                                variant="outline"
                                onClick={exportToCSV}
                                aria-label="Export the logs on screen as CSV"
                                className="h-9 gap-1.5 px-3 text-xs font-semibold"
                            >
                                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                                <span className="hidden sm:inline">Export CSV</span>
                            </Button>
                            {canAddManual && (
                                <Button
                                    type="button"
                                    onClick={() => setManualOpen(true)}
                                    aria-label="Add a compliance log manually"
                                    className="h-9 gap-1.5 bg-[hsl(var(--brand))] px-3 text-xs font-semibold text-white hover:bg-[hsl(var(--brand))]/90"
                                >
                                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                                    Add log
                                </Button>
                            )}
                        </div>
                    </div>

                    <div className={cn(
                        "grid-cols-1 gap-3 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-3 sm:grid-cols-2 lg:grid-cols-4 lg:gap-4",
                        filtersExpanded ? "grid" : "hidden"
                    )}>
                            <div className="space-y-1">
                                <Label className="text-xs text-slate-600 font-semibold">Template</Label>
                                <NativeSelect
                                    value={templateId}
                                    onChange={(e) => setTemplateId(e.target.value)}
                                    className="rounded-lg border-slate-200 text-slate-700 lg:h-8 lg:text-xs"
                                >
                                    <option value="">All Templates</option>
                                    {templates.map((t: any) => (
                                        <option key={t.template_id} value={t.template_id}>{t.name}</option>
                                    ))}
                                </NativeSelect>
                            </div>

                            <div className="space-y-1">
                                <Label className="text-xs text-slate-600 font-semibold">Status</Label>
                                <NativeSelect
                                    value={status}
                                    onChange={(e) => setStatus(e.target.value)}
                                    className="rounded-lg border-slate-200 text-slate-700 lg:h-8 lg:text-xs"
                                >
                                    <option value="">All Statuses</option>
                                    <option value="completed">Completed (Clean)</option>
                                    <option value="pending_approval">Pending Sign-off</option>
                                    <option value="approved">Approved</option>
                                    <option value="rejected">Rejected</option>
                                </NativeSelect>
                            </div>

                            <div className="space-y-1">
                                <Label className="text-xs text-slate-600 font-semibold">From</Label>
                                <Input
                                    type="date"
                                    value={dateFrom}
                                    onChange={(e) => setDateFrom(e.target.value)}
                                    className="border-slate-200 bg-white text-slate-800 lg:h-8 lg:text-xs"
                                />
                            </div>

                            <div className="space-y-1">
                                <Label className="text-xs text-slate-600 font-semibold">To</Label>
                                <Input
                                    type="date"
                                    value={dateTo}
                                    onChange={(e) => setDateTo(e.target.value)}
                                    className="border-slate-200 bg-white text-slate-800 lg:h-8 lg:text-xs"
                                />
                            </div>

                            {activeFilterCount > 0 && (
                                <Button
                                    variant="ghost"
                                    onClick={clearFilters}
                                    className="h-11 text-[hsl(var(--muted-foreground))] sm:col-span-2 lg:col-span-4 lg:h-8 lg:justify-self-end lg:px-3 lg:text-xs"
                                >
                                    Clear all filters
                                </Button>
                            )}
                    </div>

                    {!isLoading && reports.length > 0 && (
                        <p className="text-xs text-[hsl(var(--muted-foreground))]" role="status">
                            Showing <strong className="font-semibold text-[hsl(var(--foreground))]">{reports.length}</strong> of {totalReports} logs
                            {" · "}<span className="font-semibold text-[hsl(var(--success-fg))]">{cleanCount} clean</span>
                            {flaggedCount > 0 && <>{" · "}<span className="font-semibold text-[hsl(var(--warning-fg))]">{flaggedCount} out of range or with actions</span></>}
                            {" · "}{isMobile ? "Tap a log to open it." : "Select a row to open it."}
                        </p>
                    )}
                </div>

                {/* Results */}
                {isLoading ? (
                    <div className="space-y-2" aria-busy="true" aria-label="Loading logs">
                        {[0, 1, 2].map(i => <div key={i} className="h-16 animate-pulse rounded-xl bg-[hsl(var(--muted))]" />)}
                    </div>
                ) : reports.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--card))] px-6 py-10 text-center">
                        <Search className="mx-auto mb-2 h-7 w-7 text-[hsl(var(--muted-foreground))]/60" aria-hidden="true" />
                        <p className="text-sm font-semibold text-[hsl(var(--foreground))]">
                            {activePreset === "today" ? "Nothing logged today yet" : "No logs for this period"}
                        </p>
                        <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
                            {activeFilterCount > 0 ? "Try a wider period or clear the filters." : "Logs appear here as staff complete their checks."}
                        </p>
                    </div>
                ) : isMobile ? (
                    /*
                     * Mobile Card: Simple, compact and high-density compliance log card.
                     * Tapping opens the full detail sheet.
                     */
                    <div className="space-y-2">
                        {reports.map((rep: any) => {
                            const hasCa = rep.corrective_actions?.length > 0;
                            const isPending = rep.status === 'pending_approval';
                            const isApproved = rep.status === 'approved';
                            const isRejected = rep.status === 'rejected';
                            const statusLabel = isPending ? 'Pending' : rep.status;
                            const statusClass =
                                isApproved ? "bg-emerald-50 text-emerald-600 border-emerald-200" :
                                    isRejected ? "bg-rose-50 text-rose-600 border-rose-200" :
                                        isPending ? "bg-amber-50 text-amber-700 border-amber-200" :
                                            "bg-slate-50 text-slate-600 border-slate-200";

                            const initials = (rep.template?.name || "C")
                                .split(" ")
                                .map((n: string) => n[0])
                                .filter(Boolean)
                                .slice(0, 2)
                                .join("")
                                .toUpperCase();

                            return (
                                <div
                                    key={rep.submission_id}
                                    onClick={() => setSelectedReport(rep)}
                                    className="flex items-center gap-3 p-3 rounded-xl border border-slate-200 bg-white shadow-xs transition-all active:bg-slate-50 cursor-pointer"
                                >
                                    {/* Left Template Avatar */}
                                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))] text-xs font-bold">
                                        {initials}
                                    </div>

                                    {/* Center Details */}
                                    <div className="min-w-0 flex-1">
                                        <div className="flex items-center gap-1.5 truncate">
                                            <p className="truncate text-sm font-semibold text-slate-800">
                                                {rep.template?.name}
                                            </p>
                                        </div>

                                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                                            <span className="tabular-nums font-medium text-slate-700">
                                                {dayLabel(rep.submitted_at)}
                                            </span>
                                            <span>·</span>
                                            <span className="truncate max-w-28">{rep.submitted_by_name || "Unknown"}</span>
                                            <span>·</span>
                                            {/* On the meta line, not beside the name: a badge
                                                there cut a phone-width name to "Cool Room C…". */}
                                            {rep.is_manual && (
                                                <>
                                                    <span className="text-[10px] font-bold text-violet-700">Manual</span>
                                                    <span>·</span>
                                                </>
                                            )}
                                            {hasCa ? (
                                                <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-amber-600">
                                                    Action Logged
                                                </span>
                                            ) : (
                                                <span className="text-[10px] text-emerald-600 font-semibold">
                                                    Clean
                                                </span>
                                            )}
                                        </div>
                                    </div>

                                    {/* Right Status Badge & Delete */}
                                    <div className="flex shrink-0 items-center gap-1.5">
                                        <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold capitalize ${statusClass}`}>
                                            {statusLabel}
                                        </span>
                                        {canDelete && (
                                            <Button
                                                size="sm"
                                                variant="ghost"
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    setLogToDelete(rep);
                                                }}
                                                className="h-7 w-7 p-0 text-rose-600 hover:bg-rose-50 rounded-lg"
                                                aria-label="Delete log"
                                            >
                                                <Trash2 className="h-3.5 w-3.5" />
                                            </Button>
                                        )}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                ) : (
                    <div className="border border-slate-200 rounded-xl overflow-x-auto shadow-sm bg-white max-w-full">
                        <table className="min-w-full divide-y divide-slate-200 text-xs text-left">
                            <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                                <tr>
                                    <th className="px-4 py-3 font-semibold">Date Logged</th>
                                    <th className="px-4 py-3 font-semibold">Template</th>
                                    <th className="px-4 py-3 font-semibold">Staff Member</th>
                                    <th className="px-4 py-3 font-semibold">Status</th>
                                    <th className="px-4 py-3 font-semibold">Readings / Logs</th>
                                    <th className="px-4 py-3 font-semibold">Exceptions / Corrective Actions</th>
                                    {showSignatures && <th className="px-4 py-3 font-semibold">Signatures</th>}
                                    <th className="px-4 py-3 font-semibold text-right print:hidden">Actions</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 bg-white text-slate-700">
                                {reports.map((rep: any) => {
                                    const hasCa = rep.corrective_actions?.length > 0;
                                    const dateStr = new Date(rep.submitted_at).toLocaleDateString();
                                    const staff = rep.submitted_by_name || "Unknown";

                                    return (
                                        <tr
                                            key={rep.submission_id}
                                            onClick={() => setSelectedReport(rep)}
                                            className="hover:bg-slate-50/50 transition-colors cursor-pointer"
                                        >
                                            <td className="px-4 py-3 align-top font-medium text-slate-600">{dateStr}</td>
                                            <td className="px-4 py-3 align-top font-bold text-slate-800">
                                                {rep.template?.name}
                                                {rep.is_manual && <span className="ml-1.5 align-middle"><ManualBadge /></span>}
                                            </td>
                                            <td className="px-4 py-3 align-top">
                                                {staff}
                                                {rep.is_manual && rep.entered_by_name && rep.entered_by_name !== staff && (
                                                    <span className="block text-[10px] text-slate-500">Entered by {rep.entered_by_name}</span>
                                                )}
                                            </td>
                                            <td className="px-4 py-3 align-top">
                                                <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider border ${rep.status === 'approved' ? "bg-emerald-50 text-emerald-600 border-emerald-200" :
                                                    rep.status === 'rejected' ? "bg-rose-50 text-rose-600 border-rose-200" :
                                                        rep.status === 'pending_approval' ? "bg-amber-50 text-amber-600 border-amber-200" :
                                                            "bg-slate-50 text-slate-500 border-slate-200"
                                                    }`}>
                                                    {rep.status === 'pending_approval' ? 'pending sign-off' : rep.status}
                                                </span>
                                            </td>
                                            <td className="px-4 py-3 align-top">
                                                <div className="space-y-1">
                                                    {rep.values?.map((val: any) => {
                                                        const label = val.field?.label || "Value";
                                                        let displayVal = formatComplianceValue(val.field?.field_type, val.value_text);

                                                        if (val.field?.field_type === "grid" && val.value_text) {
                                                            try {
                                                                displayVal = formatGridRow(JSON.parse(val.value_text), val.field?.grid_columns_json);
                                                            } catch { /* leave the raw text as-is */ }
                                                        }

                                                        if (isPhotoValue(val.field?.field_type, val.value_text)) {
                                                            return (
                                                                <div key={val.value_id} className="text-[10px] flex items-center gap-1.5">
                                                                    <span className="text-slate-400">{label}:</span>
                                                                    <CompliancePhotoThumb src={val.value_text} label={label} size="sm" gallery={compliancePhotoGallery(rep.values)} />
                                                                </div>
                                                            );
                                                        }

                                                        return (
                                                            <div key={val.value_id} className="text-[10px] flex items-center space-x-1">
                                                                <span className="text-slate-400">{label}:</span>
                                                                <span className={val.is_valid ? "text-slate-700 font-medium" : "text-amber-600 font-black"}>
                                                                    {displayVal}
                                                                </span>
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                            </td>
                                            <td className="px-4 py-3 align-top max-w-50">
                                                {hasCa ? (
                                                    <div className="text-[10px] text-amber-700 bg-amber-50 border border-amber-200 p-1.5 rounded shadow-sm">
                                                        <span className="font-bold block mb-0.5">Corrective Action Taken:</span>
                                                        <span>&quot;{rep.corrective_actions[0].action_taken}&quot;</span>
                                                    </div>
                                                ) : (
                                                    <span className="text-[10px] text-slate-400">No exceptions logged</span>
                                                )}
                                            </td>
                                            {showSignatures && (
                                                <td className="px-4 py-3 align-top whitespace-nowrap">
                                                    <div className="flex flex-col gap-1.5">
                                                        {rep.signatures?.map((sig: any) => (
                                                            <div key={sig.signature_id} className="flex items-center gap-1 text-[10px] text-slate-500">
                                                                <span className="capitalize font-medium text-slate-400 w-12">{sig.signer_role}:</span>
                                                                <div className="border border-slate-100 bg-slate-50 rounded p-0.5 max-w-20 h-6 flex items-center justify-center">
                                                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                                                    <img
                                                                        src={sig.signature_url}
                                                                        alt={`${sig.signer_role} signature`}
                                                                        className="max-h-full object-contain"
                                                                    />
                                                                </div>
                                                            </div>
                                                        ))}
                                                        {(!rep.signatures || rep.signatures.length === 0) && (
                                                            <span className="text-[10px] text-slate-400 italic">No signatures</span>
                                                        )}
                                                    </div>
                                                </td>
                                            )}
                                            <td className="px-4 py-3 align-top whitespace-nowrap text-right print:hidden">
                                                {/*
                                                  stopPropagation: the row opens the detail
                                                  dialog, so without it Delete would open that
                                                  dialog underneath the confirmation prompt.
                                                */}
                                                {canDelete && (
                                                    <Button
                                                        size="sm"
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            setLogToDelete(rep);
                                                        }}
                                                        className="bg-red-50 hover:bg-red-100 text-red-600 border border-red-100 shadow-sm p-1.5 h-7 w-7 rounded-lg"
                                                        title="Delete Log"
                                                    >
                                                        <Trash2 className="h-3.5 w-3.5" />
                                                    </Button>
                                                )}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}

                {/* Paging. Hidden while there is nothing more to fetch, so a
                    short list looks exactly as it did before. */}
                {reports.length > 0 && (
                    <div className="flex flex-col items-center gap-2 pt-4 print:hidden">
                        <p className="text-[11px] font-semibold text-slate-400">
                            Showing {reports.length} of {totalReports}
                        </p>
                        {hasMore && (
                            <Button
                                type="button"
                                variant="outline"
                                onClick={() => setLimit((n) => n + PAGE_SIZE)}
                                disabled={isFetching}
                                className="h-10 rounded-xl border-slate-200 bg-white px-6 font-bold text-slate-600 hover:bg-slate-50"
                            >
                                {isFetching ? "Loading..." : "Load more"}
                            </Button>
                        )}
                    </div>
                )}
            </div>

            <ComplianceReportDetailDialog
                report={selectedReport}
                onClose={() => setSelectedReport(null)}
            />

            {/* Delete Log Confirmation Dialog */}
            <Dialog open={!!logToDelete} onOpenChange={(open) => { if (!open) setLogToDelete(null); }}>
                <DialogContent variant="sheet" className="bg-white shadow-2xl sm:max-w-md">
                    <DialogHeader className={`space-y-3 ${sheetHeaderClass}`}>
                        <DialogTitle className="text-lg font-bold flex items-center gap-2 text-red-600">
                            <AlertTriangle size={20} className="shrink-0" />
                            Delete Compliance Log Entry?
                        </DialogTitle>
                        <DialogDescription className="text-xs text-slate-500 leading-relaxed">
                            Are you sure you want to permanently delete this compliance log entry for <strong>{logToDelete?.template?.name || "Uncategorized"}</strong>?
                        </DialogDescription>
                    </DialogHeader>
                    <div className="my-4 p-3 bg-red-50/60 rounded-xl border border-red-100 text-[11px] text-red-700 space-y-1">
                        <p className="font-semibold">⚠️ Warning:</p>
                        <p>• This will permanently delete this submission record, including all logged values, corrective actions, digital signatures, and approvals.</p>
                        <p>• If this log was generated as part of a shift checklist, the checklist task status will be reset to <strong>Pending</strong>.</p>
                        <p className="font-semibold mt-1">This action cannot be undone.</p>
                    </div>
                    <DialogFooter className="gap-2 pt-2 sm:justify-end">
                        <Button
                            variant="outline"
                            onClick={() => setLogToDelete(null)}
                            className="h-11 border-slate-200 text-xs sm:h-10"
                        >
                            Cancel
                        </Button>
                        <Button
                            onClick={() => {
                                if (logToDelete) {
                                    deleteLogMutation.mutate(logToDelete.submission_id);
                                    setLogToDelete(null);
                                }
                            }}
                            className="h-11 bg-red-600 text-xs font-semibold text-white hover:bg-red-700 sm:h-10"
                        >
                            Delete Log
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* Mounted only while open, so each opening starts a fresh sheet. */}
            {canAddManual && manualOpen && (
                <ManualLogDialog open onClose={() => setManualOpen(false)} />
            )}
        </>
    );
}

/** Marks a log that was added by hand rather than submitted from the form. */
function ManualBadge() {
    return (
        <span
            title="Added manually rather than submitted from the form"
            className="inline-flex shrink-0 items-center rounded border border-violet-200 bg-violet-50 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-violet-700"
        >
            Manual
        </span>
    );
}
