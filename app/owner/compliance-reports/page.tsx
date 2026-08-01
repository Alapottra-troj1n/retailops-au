"use client";

import React, { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { DashboardLayout } from "@/components/layout";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiGet, apiDelete } from "@/lib/api-client";
import { Calendar, Download, Printer, Search, ClipboardList, CheckCircle2, AlertTriangle, HelpCircle, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    DialogFooter,
} from "@/components/ui/dialog";

export default function ComplianceReportsPage() {
    const queryClient = useQueryClient();
    const [logToDelete, setLogToDelete] = useState<any>(null);
    const [templateId, setTemplateId] = useState("");
    const [department, setDepartment] = useState("");
    const [category, setCategory] = useState("");
    const [status, setStatus] = useState("");
    const [dateFrom, setDateFrom] = useState("");
    const [dateTo, setDateTo] = useState("");

    // Fetch reports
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
        },
        onError: (err: any) => {
            toast.error(err.message || "Failed to delete compliance log");
        }
    });

    // Fetch active templates to populate selector
    const { data: templates = [] } = useQuery({
        queryKey: ["compliance-templates"],
        queryFn: () => apiGet<any[]>("/compliance-templates")
    });

    // Generate CSV for download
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

        const csvContent = [headers.join(","), ...rows.map(e => e.map(val => `"${val.replace(/"/g, '""')}"`).join(","))].join("\n");
        const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.setAttribute("href", url);
        link.setAttribute("download", `compliance_report_${new Date().toISOString().split('T')[0]}.csv`);
        link.style.visibility = 'hidden';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        toast.success("CSV report exported successfully");
    };

    const handlePrint = () => {
        window.print();
    };

    return (
        <DashboardLayout
            role="owner"
            pageTitle="Compliance Reporting Dashboard"
            pageDescription="Track compliance safety scores, search completed logs, audit corrective actions, and export logs."
        >
            <div className="space-y-6">

                {/* Scorecards */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-6 print:hidden">
                    <Card className="border border-slate-200 bg-white text-slate-800 shadow-sm">
                        <CardContent className="pt-6 flex items-center space-x-4">
                            <div className="p-3 rounded-md bg-emerald-50 text-emerald-600 border border-emerald-200">
                                <CheckCircle2 className="h-6 w-6" />
                            </div>
                            <div>
                                <h5 className="text-2xl font-bold text-slate-800">{reports.filter((r: any) => r.status === 'approved' || (r.status === 'completed' && !r.corrective_actions?.length)).length}</h5>
                                <p className="text-xs text-slate-500">Pass / Clean Logs</p>
                            </div>
                        </CardContent>
                    </Card>

                    <Card className="border border-slate-200 bg-white text-slate-800 shadow-sm">
                        <CardContent className="pt-6 flex items-center space-x-4">
                            <div className="p-3 rounded-md bg-amber-50 text-amber-600 border border-amber-200">
                                <AlertTriangle className="h-6 w-6" />
                            </div>
                            <div>
                                <h5 className="text-2xl font-bold text-slate-800">{reports.filter((r: any) => r.status === 'pending_approval' || r.corrective_actions?.length > 0).length}</h5>
                                <p className="text-xs text-slate-500">Out of Range / Corrective Actions</p>
                            </div>
                        </CardContent>
                    </Card>

                    <Card className="border border-slate-200 bg-white text-slate-800 shadow-sm">
                        <CardContent className="pt-6 flex items-center space-x-4">
                            <div className="p-3 rounded-md bg-slate-55 border border-slate-200 text-slate-600">
                                <HelpCircle className="h-6 w-6" />
                            </div>
                            <div>
                                <h5 className="text-2xl font-bold text-slate-800">{reports.length}</h5>
                                <p className="text-xs text-slate-500">Total Submissions Checked</p>
                            </div>
                        </CardContent>
                    </Card>
                </div>

                {/* Filters Section */}
                <Card className="border border-slate-200 bg-white text-slate-800 shadow-sm print:hidden">
                    <CardContent className="pt-6 space-y-4">
                        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
                            <div className="space-y-1">
                                <Label className="text-xs text-slate-600 font-semibold">Template</Label>
                                <select
                                    value={templateId}
                                    onChange={(e) => setTemplateId(e.target.value)}
                                    className="w-full rounded bg-white border border-slate-200 text-xs text-slate-700 px-2 py-1.5 focus:ring-1 focus:ring-[hsl(var(--brand))]/50 focus:border-[hsl(var(--brand))]/50 focus:outline-none"
                                >
                                    <option value="">All Templates</option>
                                    {templates.map((t: any) => (
                                        <option key={t.template_id} value={t.template_id}>{t.name}</option>
                                    ))}
                                </select>
                            </div>

                            <div className="space-y-1">
                                <Label className="text-xs text-slate-600 font-semibold">Department</Label>
                                <select
                                    value={department}
                                    onChange={(e) => setDepartment(e.target.value)}
                                    className="w-full rounded bg-white border border-slate-200 text-xs text-slate-700 px-2 py-1.5 focus:ring-1 focus:ring-[hsl(var(--brand))]/50 focus:border-[hsl(var(--brand))]/50 focus:outline-none"
                                >
                                    <option value="">All Departments</option>
                                    <option value="Bakery">Bakery</option>
                                    <option value="Deli">Deli</option>
                                    <option value="Fresh Produce">Fresh Produce</option>
                                    <option value="Meat">Meat</option>
                                    <option value="Dairy & Frozen">Dairy & Frozen</option>
                                </select>
                            </div>

                            <div className="space-y-1">
                                <Label className="text-xs text-slate-600 font-semibold">Category</Label>
                                <select
                                    value={category}
                                    onChange={(e) => setCategory(e.target.value)}
                                    className="w-full rounded bg-white border border-slate-200 text-xs text-slate-700 px-2 py-1.5 focus:ring-1 focus:ring-[hsl(var(--brand))]/50 focus:border-[hsl(var(--brand))]/50 focus:outline-none"
                                >
                                    <option value="">All Categories</option>
                                    <option value="Food Safety">Food Safety</option>
                                    <option value="Work Health & Safety">WHS</option>
                                    <option value="Scale & Calibration">Calibration</option>
                                </select>
                            </div>

                            <div className="space-y-1">
                                <Label className="text-xs text-slate-600 font-semibold">Review Status</Label>
                                <select
                                    value={status}
                                    onChange={(e) => setStatus(e.target.value)}
                                    className="w-full rounded bg-white border border-slate-200 text-xs text-slate-700 px-2 py-1.5 focus:ring-1 focus:ring-[hsl(var(--brand))]/50 focus:border-[hsl(var(--brand))]/50 focus:outline-none"
                                >
                                    <option value="">All Statuses</option>
                                    <option value="completed">Completed (Clean)</option>
                                    <option value="pending_approval">Pending Sign-off</option>
                                    <option value="approved">Approved</option>
                                    <option value="rejected">Rejected</option>
                                </select>
                            </div>

                            <div className="space-y-1">
                                <Label className="text-xs text-slate-600 font-semibold">From Date</Label>
                                <Input
                                    type="date"
                                    value={dateFrom}
                                    onChange={(e) => setDateFrom(e.target.value)}
                                    className="bg-white border-slate-200 text-xs h-8 text-slate-800"
                                />
                            </div>

                            <div className="space-y-1">
                                <Label className="text-xs text-slate-600 font-semibold">To Date</Label>
                                <Input
                                    type="date"
                                    value={dateTo}
                                    onChange={(e) => setDateTo(e.target.value)}
                                    className="bg-white border-slate-200 text-xs h-8 text-slate-800"
                                />
                            </div>
                        </div>
                    </CardContent>
                </Card>

                {/* Print/Export buttons */}
                <div className="flex justify-between items-center print:hidden">
                    <h3 className="text-base font-bold text-slate-800 uppercase tracking-wider">Reports Log</h3>
                    <div className="flex items-center space-x-2">
                        <Button
                            onClick={handlePrint}
                            variant="outline"
                            className="border-slate-200 text-slate-700 bg-white hover:bg-slate-50 text-xs h-8 flex items-center space-x-1.5 shadow-sm font-semibold"
                        >
                            <Printer className="h-3.5 w-3.5" />
                            <span>Print Report</span>
                        </Button>
                        <Button
                            onClick={exportToCSV}
                            className="bg-[hsl(var(--brand))] hover:bg-[hsl(var(--brand))]/90 text-white font-semibold text-xs h-8 flex items-center space-x-1.5 shadow-sm"
                        >
                            <Download className="h-3.5 w-3.5" />
                            <span>Export CSV</span>
                        </Button>
                    </div>
                </div>

                {/* Reports List/Table */}
                {isLoading ? (
                    <div className="py-12 text-center text-slate-400 text-xs">Loading logs...</div>
                ) : reports.length === 0 ? (
                    <div className="py-16 text-center border border-dashed border-slate-200 rounded bg-slate-50 text-slate-500 text-xs">
                        <Search className="h-8 w-8 mx-auto text-slate-400 mb-1" />
                        <span>No compliance submission reports found matching filters.</span>
                    </div>
                ) : (
                    <div className="border border-slate-200 rounded-xl overflow-hidden shadow-sm bg-white max-w-full">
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
                                    <th className="px-4 py-3 font-semibold">Signatures</th>
                                    <th className="px-4 py-3 font-semibold text-right print:hidden">Actions</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 bg-white text-slate-700">
                                {reports.map((rep: any) => {
                                    const hasCa = rep.corrective_actions?.length > 0;
                                    const dateStr = new Date(rep.submitted_at).toLocaleDateString();
                                    const staff = rep.submitted_by_name || "Unknown";

                                    return (
                                        <tr key={rep.submission_id} className="hover:bg-slate-50/50 transition-colors">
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
                                                        let label = val.field?.label || "Value";
                                                        let displayVal = val.value_text;

                                                        // Grid parser
                                                        if (val.field?.field_type === "grid" && val.value_text) {
                                                            try {
                                                                const rowObj = JSON.parse(val.value_text);
                                                                displayVal = Object.entries(rowObj).map(([k, v]) => `${k}: ${v}`).join(", ");
                                                            } catch (e) { }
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
                                                        <span>"{rep.corrective_actions[0].action_taken}"</span>
                                                    </div>
                                                ) : (
                                                    <span className="text-[10px] text-slate-400">No exceptions logged</span>
                                                )}
                                            </td>
                                            <td className="px-4 py-3 align-top whitespace-nowrap">
                                                <div className="flex flex-col gap-1.5">
                                                    {rep.signatures?.map((sig: any) => (
                                                        <div key={sig.signature_id} className="flex items-center gap-1 text-[9px] text-slate-500">
                                                            <span className="capitalize font-medium text-slate-400 w-12">{sig.signer_role}:</span>
                                                            <div className="border border-slate-100 bg-slate-50 rounded p-0.5 max-w-20 h-6 flex items-center justify-center">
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
                                            <td className="px-4 py-3 align-top whitespace-nowrap text-right print:hidden">
                                                <Button
                                                    size="sm"
                                                    onClick={() => setLogToDelete(rep)}
                                                    className="bg-red-50 hover:bg-red-100 text-red-600 border border-red-100 shadow-sm p-1.5 h-7 w-7 rounded-lg"
                                                    title="Delete Log"
                                                >
                                                    <Trash2 className="h-3.5 w-3.5" />
                                                </Button>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>

            {/* Delete Log Confirmation Dialog */}
            <Dialog open={!!logToDelete} onOpenChange={(open) => { if (!open) setLogToDelete(null); }}>
                <DialogContent className="max-w-md bg-white border-none shadow-2xl p-6 rounded-2xl">
                    <DialogHeader className="space-y-3">
                        <DialogTitle className="text-lg font-bold flex items-center gap-2 text-red-600">
                            <AlertTriangle size={20} />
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
                    <DialogFooter className="flex sm:justify-end gap-2 pt-2">
                        <Button
                            variant="outline"
                            onClick={() => setLogToDelete(null)}
                            className="text-xs border-slate-200"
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
                            className="text-xs bg-red-600 hover:bg-red-700 text-white font-semibold"
                        >
                            Delete Log
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </DashboardLayout>
    );
}
