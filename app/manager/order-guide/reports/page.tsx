"use client";

import React, { useState, useMemo, useEffect } from "react";
import { DashboardLayout } from "@/components/layout";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useQuery } from "@tanstack/react-query";
import { apiGet } from "@/lib/api-client";
import {
    Calendar,
    Search,
    Loader2,
    Clock,
    FileDown,
    Layers,
    ClipboardList,
    MoveLeft,
    User,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/hooks/use-auth";
import { hasAccess } from "@/lib/permissions/modules";
import Link from "next/link";
import { formatInTimezone } from "@/lib/timezone-utils";
import { useRouter } from "next/navigation";

export default function OrderReports() {
    const { user, isLoading: isAuthLoading } = useAuth();
    const router = useRouter();

    // The owner, or anyone whose roles grant Order Management (View only is
    // enough — GET /api/order-reports asks for order_guide read).
    const canView = user?.role === "owner" || hasAccess(user?.permissions, "order_guide", "read");

    useEffect(() => {
        if (!isAuthLoading && user && !canView) {
            router.replace(user.role === "manager" ? "/manager/dashboard" : "/employee/dashboard");
        }
    }, [user, isAuthLoading, canView, router]);

    const basePath = user?.role === "owner" ? "/owner/order-guide" : "/manager/order-guide";
    
    const [selectedDate, setSelectedDate] = useState("");
    const [categoryFilter, setCategoryFilter] = useState("all");

    // Fetch reports history
    const { data: reports = [], isLoading, refetch } = useQuery<any[]>({
        queryKey: ["order-reports-history"],
        queryFn: () => apiGet<any[]>("/order-reports"),
        enabled: canView,
    });

    // Populate category names for filter dropdown
    const categoriesList = useMemo(() => {
        if (!canView) return [];
        const names = new Set<string>();
        reports.forEach(r => {
            if (r.categoryName) names.add(r.categoryName);
        });
        return Array.from(names);
    }, [reports, canView]);

    // Filter reports based on UI inputs
    const filteredReports = useMemo(() => {
        if (!canView) return [];
        return reports.filter((report) => {
            if (selectedDate && report.date !== selectedDate) return false;
            if (categoryFilter !== "all" && report.categoryName !== categoryFilter) return false;
            return true;
        });
    }, [reports, selectedDate, categoryFilter, canView]);

    // Group reports by date
    const reportsByDate = useMemo(() => {
        const groups: Record<string, any[]> = {};
        filteredReports.forEach((r: any) => {
            const d = r.date;
            if (!groups[d]) groups[d] = [];
            groups[d].push(r);
        });
        return groups;
    }, [filteredReports]);

    const handleExportCSV = () => {
        if (filteredReports.length === 0) {
            toast.error("No data to export");
            return;
        }

        const headers = ["Date", "Category", "Total Quantity", "Progress %", "Product Name", "Ordered Qty", "Status"];
        const rows: any[] = [];
        filteredReports.forEach((r) => {
            r.items.forEach((item: any) => {
                rows.push([
                    r.date,
                    r.categoryName,
                    r.totalQuantity,
                    r.progress,
                    item.name,
                    item.quantity,
                    item.completed ? "Ordered" : "Not Ordered"
                ]);
            });
        });

        const csvContent =
            "data:text/csv;charset=utf-8," +
            [headers.join(","), ...rows.map((e) => e.map((val: any) => `"${val}"`).join(","))].join("\n");

        const encodedUri = encodeURI(csvContent);
        const link = document.createElement("a");
        link.setAttribute("href", encodedUri);
        link.setAttribute("download", `Confirmed_Orders_Report.csv`);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    };

    if (isAuthLoading || (user && !canView)) {
        return (
            <DashboardLayout
                role={(user?.role as any) || "employee"}
                pageTitle="Access Denied"
                pageDescription=""
            >
                <div className="flex flex-col items-center justify-center h-[50vh] space-y-4">
                    <Loader2 className="h-8 w-8 animate-spin text-[hsl(var(--brand))]" />
                    <p className="text-sm font-semibold text-muted-foreground">Redirecting...</p>
                </div>
            </DashboardLayout>
        );
    }

    return (
        <DashboardLayout
            role={user?.role === "owner" ? "owner" : "manager"}
            pageTitle={
                <span className="flex items-center gap-3">
                    <Link
                        href={basePath}
                        className="inline-flex items-center text-[hsl(var(--muted-foreground))] p-1.5 -ml-1.5 transition-transform duration-200 ease-in-out hover:-translate-x-1"
                    >
                        <MoveLeft size={20} strokeWidth={2.5} />
                    </Link>
                    <span>Order Reports History</span>
                </span>
            }
            pageDescription="Review past confirmed orders, stock count data, and ordering checklist operations."
        >
            <div className="space-y-6">
                {/* Search & Filter Options */}
                <Card>
                    <CardHeader className="pb-4">
                        <CardTitle className="text-base font-bold flex items-center gap-2">
                            <Search className="h-4.5 w-4.5 text-brand" /> Report Filter Options
                        </CardTitle>
                    </CardHeader>
                    <CardContent className="pt-0">
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
                            {/* Date Selector */}
                            <div className="space-y-1.5">
                                <Label htmlFor="report_date" className="text-xs font-semibold">
                                    Filter by Date
                                </Label>
                                <Input
                                    id="report_date"
                                    type="date"
                                    value={selectedDate}
                                    onChange={(e) => setSelectedDate(e.target.value)}
                                />
                            </div>

                            {/* Category Filter */}
                            <div className="space-y-1.5">
                                <Label htmlFor="category_filter" className="text-xs font-semibold">
                                    Filter by Category
                                </Label>
                                <select
                                    id="category_filter"
                                    value={categoryFilter}
                                    onChange={(e) => setCategoryFilter(e.target.value)}
                                    className="flex h-10 w-full rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[hsl(var(--brand))]/20"
                                >
                                    <option value="all">All Categories</option>
                                    {categoriesList.map((name) => (
                                        <option key={name} value={name}>
                                            {name}
                                        </option>
                                    ))}
                                </select>
                            </div>

                            {/* Export CSV button */}
                            <Button
                                onClick={handleExportCSV}
                                disabled={isLoading || filteredReports.length === 0}
                                variant="outline"
                                className="font-semibold h-10 gap-1.5"
                            >
                                <FileDown className="h-4 w-4" /> Export CSV
                            </Button>
                        </div>
                    </CardContent>
                </Card>

                {isLoading ? (
                    <div className="flex justify-center py-12">
                        <Loader2 className="h-8 w-8 animate-spin text-brand" />
                    </div>
                ) : filteredReports.length === 0 ? (
                    <Card className="border-dashed border-2 text-center py-12 bg-muted/5">
                        <CardContent className="space-y-3">
                            <ClipboardList className="h-10 w-10 text-muted-foreground mx-auto" />
                            <h4 className="font-bold text-foreground">No Records Found</h4>
                            <p className="text-sm text-muted-foreground max-w-sm mx-auto">
                                There were no confirmed checklist reports matching your filters.
                            </p>
                        </CardContent>
                    </Card>
                ) : (
                    <div className="space-y-6">
                        {Object.entries(reportsByDate).map(([date, dateReports]: [string, any[]]) => (
                            <Card key={date} className="border border-slate-200 shadow-md rounded-2xl overflow-hidden">
                                <CardHeader className="bg-slate-50/50 border-b border-slate-100 p-4">
                                    <CardTitle className="text-sm font-black text-slate-800 flex items-center gap-2">
                                        <Calendar className="h-4.5 w-4.5 text-brand" />
                                        {formatInTimezone(date + 'T00:00:00Z', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }, user?.business?.timezone || 'Australia/Sydney')}
                                    </CardTitle>
                                </CardHeader>
                                <CardContent className="p-0 divide-y divide-slate-100">
                                    {dateReports.map((report: any, index: number) => (
                                        <div key={`${report.id || index}-${report.categoryName || ""}-${index}`} className="p-5 space-y-4">
                                            {/* Category Order Header */}
                                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                                                <div className="space-y-0.5">
                                                    <h4 className="text-base font-extrabold text-slate-900">{report.categoryName}</h4>
                                                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground font-semibold">
                                                        <span className="flex items-center gap-1">
                                                            <Clock className="h-3.5 w-3.5" />
                                                            Confirmed at {formatInTimezone(report.confirmedAt, { hour: '2-digit', minute: '2-digit', hour12: false }, user?.business?.timezone || 'Australia/Sydney')}
                                                        </span>
                                                        {report.confirmedByUserName && (
                                                            <span className="flex items-center gap-1">
                                                                <User className="h-3.5 w-3.5 text-muted-foreground" />
                                                                <span>Ordered by: {report.confirmedByUserName} ({report.confirmedByUserRole})</span>
                                                            </span>
                                                        )}
                                                    </div>
                                                </div>
                                                <div className="flex items-center gap-2 shrink-0">
                                                    <div className="px-3 py-1.5 rounded-xl border bg-green-50/20 border-green-100 text-center min-w-[100px]">
                                                        <div className="text-xs font-bold text-green-700">{report.totalQuantity} items</div>
                                                        <div className="text-[9px] font-black text-green-600 uppercase tracking-wide">Ordered</div>
                                                    </div>
                                                    <div className="px-3 py-1.5 rounded-xl border bg-brand-light border-brand/10 text-center min-w-[100px]">
                                                        <div className="text-xs font-bold text-brand">{report.progress}%</div>
                                                        <div className="text-[9px] font-black text-brand uppercase tracking-wide">Checked</div>
                                                    </div>
                                                </div>
                                            </div>

                                            {/* Complete Checklist Items Details */}
                                            <div className="border border-slate-100 rounded-xl overflow-y-auto max-h-[295px] relative">
                                                <table className="w-full text-left border-collapse text-xs">
                                                    <thead>
                                                        <tr className="border-b bg-slate-50 text-slate-500 font-bold uppercase tracking-wider sticky top-0 z-10">
                                                            <th className="p-3 pl-4 bg-slate-50">Product Name</th>
                                                            <th className="p-3 text-center w-32 bg-slate-50">Order Qty</th>
                                                            <th className="p-3 text-center w-32 bg-slate-50">Status</th>
                                                        </tr>
                                                    </thead>
                                                    <tbody className="divide-y divide-slate-100">
                                                        {report.items.map((item: any, itemIdx: number) => (
                                                            <tr key={`${item.id || itemIdx}-${itemIdx}`} className="hover:bg-slate-50/30 transition-colors">
                                                                <td className="p-3 pl-4 font-bold text-slate-800">{item.name}</td>
                                                                <td className="p-3 text-center font-extrabold text-slate-700">
                                                                    {item.completed && item.quantity > 0
                                                                        ? <>{item.quantity}{item.unit && <span className="ml-1 text-[10px] font-semibold text-slate-500">{item.unit}</span>}</>
                                                                        : "—"}
                                                                </td>
                                                                <td className="p-3 text-center">
                                                                    {item.completed ? (
                                                                        <span className="inline-flex items-center gap-1 text-[10px] font-black uppercase text-green-600 bg-green-50 px-2 py-0.5 rounded-md border border-green-200">
                                                                            ✅ Ordered
                                                                        </span>
                                                                    ) : (
                                                                        <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase text-slate-400 bg-slate-50 px-2 py-0.5 rounded-md border border-slate-200">
                                                                            ❌ Not Ordered
                                                                        </span>
                                                                    )}
                                                                </td>
                                                            </tr>
                                                        ))}
                                                    </tbody>
                                                </table>
                                            </div>
                                        </div>
                                    ))}
                                </CardContent>
                            </Card>
                        ))}
                    </div>
                )}
            </div>
        </DashboardLayout>
    );
}
