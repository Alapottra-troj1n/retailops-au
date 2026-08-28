"use client";

import React, { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiGet, apiDelete } from "@/lib/api-client";
import { useModulePermissions } from "@/hooks/use-permissions";
import { Download, Search, CheckCircle2, AlertTriangle, HelpCircle, Trash2, SlidersHorizontal, ChevronDown } from "lucide-react";
import { ComplianceReportDetailDialog } from "@/components/compliance/compliance-report-detail-dialog";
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

    // Six filter controls stacked one per row fill a phone screen twice over
    // before a single result is visible, so they start collapsed there.
    const [filtersExpanded, setFiltersExpanded] = useState(false);
    const [logToDelete, setLogToDelete] = useState<any>(null);
    const [selectedReport, setSelectedReport] = useState<any>(null);
    const [templateId, setTemplateId] = useState("");
    const [department, setDepartment] = useState("");
    const [category, setCategory] = useState("");
    const [status, setStatus] = useState("");
    const [dateFrom, setDateFrom] = useState("");
    const [dateTo, setDateTo] = useState("");

    const { data: reports = [], isLoading } = useQuery({
        queryKey: ["compliance-reports", templateId, department, category, status, dateFrom, dateTo],
        queryFn: () => {
            let path = "/compliance-reports?";
            if (templateId) path += `template_id=${templateId}&`;
            if (department) path += `department=${department}&`;
            if (category) path += `category=${category}&`;
            if (status) path += `status=${status}&`;
            if (dateFrom) path += `date_from=${dateFrom}&`;
            if (dateTo) path += `date_to=${dateTo}&`;
            return apiGet<any[]>(path);
        }
    });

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
        [templateId, department, category, status, dateFrom, dateTo].filter(Boolean).length;

    const clearFilters = () => {
        setTemplateId(""); setDepartment(""); setCategory("");
        setStatus(""); setDateFrom(""); setDateTo("");
    };

    const exportToCSV = () => {
        if (reports.length === 0) {
            toast.error("No reports available to export");
            return;
        }

        const headers = ["Date Logged", "Template Name", "Submitted By", "Department", "Category", "Status", "Corrective Action Logged", "Approved By", "Notes"];
        const rows = reports.map((rep: any) => {
            const hasCa = rep.corrective_actions?.length > 0 ? rep.corrective_actions[0].action_taken : "None";
            const app = rep.approvals?.length > 0 ? `${rep.approvals[0].manager?.first_name || ""} ${rep.approvals[0].manager?.last_name || ""}`.trim() : "N/A";
            const appNotes = rep.approvals?.length > 0 ? rep.approvals[0].notes : "";

            return [
                new Date(rep.submitted_at).toLocaleDateString(),
                rep.template?.name || "",
                rep.submitted_by_name || "Unknown",
                rep.template?.department || "General",
                rep.template?.category || "Uncategorized",
                rep.status,
                hasCa,
                app,
                appNotes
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

                {/* Scorecards — two up on a phone, where a single column of
                    three would push the log itself off the screen. */}
                <div className="grid grid-cols-2 gap-3 md:grid-cols-3 md:gap-6 print:hidden">
                    <Card className="border border-slate-200 bg-white text-slate-800 shadow-sm">
                        <CardContent className="flex items-center gap-3 pt-4 md:gap-4 md:pt-6">
                            <div className="shrink-0 rounded-md border border-emerald-200 bg-emerald-50 p-2 text-emerald-600 md:p-3">
                                <CheckCircle2 className="h-5 w-5 md:h-6 md:w-6" />
                            </div>
                            <div className="min-w-0">
                                <h5 className="text-xl font-bold text-slate-800 md:text-2xl">{reports.filter((r: any) => r.status === 'approved' || (r.status === 'completed' && !r.corrective_actions?.length)).length}</h5>
                                <p className="text-[11px] leading-tight text-slate-500 md:text-xs">Pass / Clean Logs</p>
                            </div>
                        </CardContent>
                    </Card>

                    <Card className="border border-slate-200 bg-white text-slate-800 shadow-sm">
                        <CardContent className="flex items-center gap-3 pt-4 md:gap-4 md:pt-6">
                            <div className="shrink-0 rounded-md border border-amber-200 bg-amber-50 p-2 text-amber-600 md:p-3">
                                <AlertTriangle className="h-5 w-5 md:h-6 md:w-6" />
                            </div>
                            <div className="min-w-0">
                                <h5 className="text-xl font-bold text-slate-800 md:text-2xl">{reports.filter((r: any) => r.status === 'pending_approval' || r.corrective_actions?.length > 0).length}</h5>
                                <p className="text-[11px] leading-tight text-slate-500 md:text-xs">Out of Range / Corrective Actions</p>
                            </div>
                        </CardContent>
                    </Card>

                    <Card className="col-span-2 border border-slate-200 bg-white text-slate-800 shadow-sm md:col-span-1">
                        <CardContent className="flex items-center gap-3 pt-4 md:gap-4 md:pt-6">
                            <div className="shrink-0 rounded-md border border-slate-200 bg-slate-50 p-2 text-slate-600 md:p-3">
                                <HelpCircle className="h-5 w-5 md:h-6 md:w-6" />
                            </div>
                            <div className="min-w-0">
                                <h5 className="text-xl font-bold text-slate-800 md:text-2xl">{reports.length}</h5>
                                <p className="text-[11px] leading-tight text-slate-500 md:text-xs">Total Submissions Checked</p>
                            </div>
                        </CardContent>
                    </Card>
                </div>

                {/* Filters */}
                <Card className="border border-slate-200 bg-white text-slate-800 shadow-sm print:hidden">
                    <CardContent className="space-y-4 pt-4 md:pt-6">
                        {/* Collapsed by default on a phone; always open above it,
                            where the six controls fit on one or two rows. */}
                        <button
                            type="button"
                            onClick={() => setFiltersExpanded(v => !v)}
                            aria-expanded={filtersExpanded}
                            className="flex h-11 w-full items-center justify-between gap-2 text-sm font-bold text-slate-700 lg:hidden"
                        >
                            <span className="flex items-center gap-2">
                                <SlidersHorizontal className="h-4 w-4 text-[hsl(var(--brand))]" />
                                Filters
                                {activeFilterCount > 0 && (
                                    <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-[hsl(var(--brand))] px-1.5 text-[10px] font-bold text-white">
                                        {activeFilterCount}
                                    </span>
                                )}
                            </span>
                            <ChevronDown
                                className={cn(
                                    "h-4 w-4 text-slate-400 transition-transform",
                                    filtersExpanded && "rotate-180"
                                )}
                            />
                        </button>

                        <div className={cn(
                            "grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-6 lg:gap-4",
                            filtersExpanded ? "grid" : "hidden lg:grid"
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
                                <Label className="text-xs text-slate-600 font-semibold">Department</Label>
                                <NativeSelect
                                    value={department}
                                    onChange={(e) => setDepartment(e.target.value)}
                                    className="rounded-lg border-slate-200 text-slate-700 lg:h-8 lg:text-xs"
                                >
                                    <option value="">All Departments</option>
                                    <option value="Bakery">Bakery</option>
                                    <option value="Deli">Deli</option>
                                    <option value="Fresh Produce">Fresh Produce</option>
                                    <option value="Meat">Meat</option>
                                    <option value="Dairy &amp; Frozen">Dairy &amp; Frozen</option>
                                </NativeSelect>
                            </div>

                            <div className="space-y-1">
                                <Label className="text-xs text-slate-600 font-semibold">Category</Label>
                                <NativeSelect
                                    value={category}
                                    onChange={(e) => setCategory(e.target.value)}
                                    className="rounded-lg border-slate-200 text-slate-700 lg:h-8 lg:text-xs"
                                >
                                    <option value="">All Categories</option>
                                    <option value="Food Safety">Food Safety</option>
                                    <option value="Work Health &amp; Safety">WHS</option>
                                    <option value="Scale &amp; Calibration">Calibration</option>
                                </NativeSelect>
                            </div>

                            <div className="space-y-1">
                                <Label className="text-xs text-slate-600 font-semibold">Review Status</Label>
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
                                <Label className="text-xs text-slate-600 font-semibold">From Date</Label>
                                <Input
                                    type="date"
                                    value={dateFrom}
                                    onChange={(e) => setDateFrom(e.target.value)}
                                    className="border-slate-200 bg-white text-slate-800 lg:h-8 lg:text-xs"
                                />
                            </div>

                            <div className="space-y-1">
                                <Label className="text-xs text-slate-600 font-semibold">To Date</Label>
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
                                    className="h-11 text-slate-500 sm:col-span-2 md:col-span-3 lg:col-span-6 lg:h-8 lg:justify-self-end lg:px-3 lg:text-xs"
                                >
                                    Clear all filters
                                </Button>
                            )}
                        </div>
                    </CardContent>
                </Card>

                {/* Export */}
                <div className="flex flex-col gap-3 print:hidden sm:flex-row sm:items-center sm:justify-between">
                    <div>
                        <h3 className="text-base font-bold text-slate-800 uppercase tracking-wider">Reports Log</h3>
                        <p className="text-[11px] text-slate-400">
                            {isMobile ? "Tap a log to view it in full." : "Select a row to view the full log."}
                        </p>
                    </div>
                    <Button
                        onClick={exportToCSV}
                        className="flex h-11 shrink-0 items-center justify-center gap-1.5 bg-[hsl(var(--brand))] text-xs font-semibold text-white shadow-sm hover:bg-[hsl(var(--brand))]/90 sm:h-8"
                    >
                        <Download className="h-3.5 w-3.5" />
                        <span>Export CSV</span>
                    </Button>
                </div>

                {/* Results */}
                {isLoading ? (
                    <div className="py-12 text-center text-slate-400 text-xs">Loading logs...</div>
                ) : reports.length === 0 ? (
                    <div className="py-16 text-center border border-dashed border-slate-200 rounded bg-slate-50 text-slate-500 text-xs">
                        <Search className="h-8 w-8 mx-auto text-slate-400 mb-1" />
                        <span>No compliance submission reports found matching filters.</span>
                    </div>
                ) : isMobile ? (
                    /*
                     * A card per submission instead of the nine-column table.
                     * Inside overflow-x-auto that table was about three phone
                     * widths across, so status, corrective actions and the
                     * delete control all sat off-screen — and the readings
                     * column, the reason anyone opens this tab, was the widest
                     * of them. The card leads with what identifies the log and
                     * puts the readings underneath it, in full.
                     */
                    <div className="space-y-3">
                        {reports.map((rep: any) => {
                            const hasCa = rep.corrective_actions?.length > 0;
                            const statusLabel = rep.status === 'pending_approval' ? 'pending sign-off' : rep.status;
                            const statusClass =
                                rep.status === 'approved' ? "bg-emerald-50 text-emerald-600 border-emerald-200" :
                                    rep.status === 'rejected' ? "bg-rose-50 text-rose-600 border-rose-200" :
                                        rep.status === 'pending_approval' ? "bg-amber-50 text-amber-600 border-amber-200" :
                                            "bg-slate-50 text-slate-500 border-slate-200";

                            return (
                                <div
                                    key={rep.submission_id}
                                    onClick={() => setSelectedReport(rep)}
                                    className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm transition-transform active:scale-[0.99]"
                                >
                                    <div className="flex items-start justify-between gap-3">
                                        <div className="min-w-0">
                                            <p className="truncate font-bold text-slate-800">{rep.template?.name}</p>
                                            <p className="mt-0.5 text-[11px] text-slate-400">
                                                {rep.template?.department || "General"}
                                                {rep.template?.category ? ` · ${rep.template.category}` : ""}
                                            </p>
                                        </div>
                                        <span className={`shrink-0 rounded border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${statusClass}`}>
                                            {statusLabel}
                                        </span>
                                    </div>

                                    <div className="mt-2 flex items-center gap-2 text-[11px] font-semibold text-slate-500">
                                        <span>{new Date(rep.submitted_at).toLocaleDateString()}</span>
                                        <span className="text-slate-300">·</span>
                                        <span className="truncate">{rep.submitted_by_name || "Unknown"}</span>
                                    </div>

                                    {rep.values?.length > 0 && (
                                        <div className="mt-3 space-y-1 rounded-lg bg-slate-50/70 p-2.5">
                                            {rep.values.map((val: any) => {
                                                const label = val.field?.label || "Value";
                                                let displayVal = val.value_text;

                                                if (val.field?.field_type === "grid" && val.value_text) {
                                                    try {
                                                        const rowObj = JSON.parse(val.value_text);
                                                        displayVal = Object.entries(rowObj).map(([k, v]) => `${k}: ${v}`).join(", ");
                                                    } catch { /* leave the raw text as-is */ }
                                                }

                                                return (
                                                    <div key={val.value_id} className="flex justify-between gap-3 text-[11px]">
                                                        <span className="min-w-0 truncate text-slate-400">{label}</span>
                                                        <span className={cn(
                                                            "shrink-0 text-right",
                                                            val.is_valid ? "font-medium text-slate-700" : "font-black text-amber-600"
                                                        )}>
                                                            {displayVal}
                                                        </span>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    )}

                                    {hasCa && (
                                        <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-[11px] text-amber-700">
                                            <span className="block font-bold">Corrective action taken:</span>
                                            <span>&quot;{rep.corrective_actions[0].action_taken}&quot;</span>
                                        </div>
                                    )}

                                    <div className="mt-3 flex items-center justify-between border-t border-slate-100 pt-2.5">
                                        <span className="text-[11px] font-semibold text-[hsl(var(--brand))]">
                                            View full log
                                        </span>
                                        {/* stopPropagation: the card opens the detail dialog. */}
                                        {canDelete && (
                                            <Button
                                                size="sm"
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    setLogToDelete(rep);
                                                }}
                                                className="h-9 w-9 rounded-lg border border-red-100 bg-red-50 p-0 text-red-600 shadow-sm hover:bg-red-100"
                                                aria-label="Delete log"
                                            >
                                                <Trash2 className="h-4 w-4" />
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
                                    <th className="px-4 py-3 font-semibold">Dept / Category</th>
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
                                            <td className="px-4 py-3 align-top font-bold text-slate-800">{rep.template?.name}</td>
                                            <td className="px-4 py-3 align-top">{staff}</td>
                                            <td className="px-4 py-3 align-top whitespace-nowrap">
                                                <span className="block">{rep.template?.department || "General"}</span>
                                                <span className="text-[10px] text-slate-400 block">{rep.template?.category}</span>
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
                                                        let displayVal = val.value_text;

                                                        if (val.field?.field_type === "grid" && val.value_text) {
                                                            try {
                                                                const rowObj = JSON.parse(val.value_text);
                                                                displayVal = Object.entries(rowObj).map(([k, v]) => `${k}: ${v}`).join(", ");
                                                            } catch { /* leave the raw text as-is */ }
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
                                                            <div key={sig.signature_id} className="flex items-center gap-1 text-[9px] text-slate-500">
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
        </>
    );
}
