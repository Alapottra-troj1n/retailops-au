"use client";

import React, { useState, useMemo } from "react";
import { DashboardLayout } from "@/components/layout";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiGet, apiPost, apiDelete } from "@/lib/api-client";
import { toast } from "sonner";
import { ClipboardList, Plus, Loader2, RefreshCw, ArrowLeft, MoveLeft, AlertTriangle, Lock, Trash2 } from "lucide-react";
import { CategoryCard } from "@/components/order-guide/CategoryCard";
import { useAuth } from "@/hooks/use-auth";
import { useRouter, useSearchParams } from "next/navigation";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { useRealtimeInvalidator } from "@/hooks/use-realtime-invalidator";

export default function EmployeeOrdersDashboard() {
    const router = useRouter();
    const searchParams = useSearchParams();
    const queryClient = useQueryClient();
    const { user: authUser } = useAuth();
    const isManagerOrOwner = authUser && (authUser.role === "manager" || authUser.role === "owner");
    const todayStr = new Date().toISOString().split("T")[0];

    const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);

    // Filter states
    const [dateFilter, setDateFilter] = useState<string>(() => {
        const urlDate = searchParams.get("date");
        if (urlDate) return urlDate === "all" ? "" : urlDate;
        return authUser?.role === "employee" ? todayStr : "";
    });
    const [categoryFilter, setCategoryFilter] = useState<string>(() => {
        return searchParams.get("category_id") || "all";
    });
    const [statusFilter, setStatusFilter] = useState<string>(() => {
        return searchParams.get("status") || "all";
    });

    const realtimeConfigs = useMemo(() => [
        {
            table: 'DailyOrderTask',
            queryKeys: [
                ['daily-orders-list', dateFilter, categoryFilter, statusFilter]
            ]
        },
        {
            table: 'OrderCategory',
            queryKeys: [
                ['daily-orders-list', dateFilter, categoryFilter, statusFilter],
                ['order-categories-active']
            ]
        }
    ], [dateFilter, categoryFilter, statusFilter]);

    useRealtimeInvalidator(realtimeConfigs);

    const updateFilters = (newDate: string, newCategory: string, newStatus: string) => {
        const params = new URLSearchParams();
        if (newDate) {
            params.set("date", newDate);
        } else {
            params.set("date", "all");
        }
        if (newCategory && newCategory !== "all") {
            params.set("category_id", newCategory);
        }
        if (newStatus && newStatus !== "all") {
            params.set("status", newStatus);
        }
        router.replace(`${window.location.pathname}?${params.toString()}`);
    };

    // Fetch dynamic category list for manager/owner filtering dropdown
    const { data: categoriesList = [] } = useQuery<any[]>({
        queryKey: ["order-categories-active"],
        queryFn: () => apiGet("/order-categories?is_active=true"),
        enabled: !!isManagerOrOwner,
    });

    // Fetch daily orders with current filters
    const queryParams = new URLSearchParams();
    if (dateFilter) queryParams.append("date", dateFilter);
    if (categoryFilter && categoryFilter !== "all") queryParams.append("category_id", categoryFilter);
    if (statusFilter && statusFilter !== "all") queryParams.append("status", statusFilter);

    const { data: reportData, isLoading, refetch } = useQuery<any>({
        queryKey: ["daily-orders-list", dateFilter, categoryFilter, statusFilter],
        queryFn: () => apiGet(`/daily-orders?${queryParams.toString()}`),
    });

    // Fetch employee clock status
    const { data: attendanceData } = useQuery<any>({
        queryKey: ["my-attendance", dateFilter],
        queryFn: () => apiGet(`/attendance/me?date=${dateFilter || todayStr}`),
        enabled: authUser?.role === "employee",
    });

    const isClockedIn = authUser?.role !== "employee" ||
        attendanceData?.current_status === "CLOCK_IN" ||
        attendanceData?.current_status === "BREAK_END";

    const hasOrderingResponsibility = authUser?.role !== "employee" ||
        attendanceData?.has_ordering_responsibility === true;

    // Mutation to generate today's order tasks
    const generateTasksMutation = useMutation({
        mutationFn: () => apiPost("/daily-orders", { date: todayStr }),
        onSuccess: (data: any) => {
            const created = data?.created ?? 0;
            const skipped = data?.skipped ?? 0;
            if (created === 0) {
                if (skipped > 0) {
                    toast.info("All ordering tasks for today have already been generated.");
                } else {
                    toast.info("No tasks generated: Your active categories do not contain any active products scheduled to order today.");
                }
            } else {
                toast.success(`Successfully generated ${created} ordering task(s) for today!`);
            }
            queryClient.invalidateQueries({ queryKey: ["daily-orders-list"] });
        },
        onError: (err: any) => {
            toast.error(err.message || "Failed to generate ordering tasks");
        },
    });

    // Mutation to delete generated order tasks for the selected date
    const deleteTasksMutation = useMutation({
        mutationFn: () => apiDelete(`/daily-orders?date=${dateFilter || "all"}`),
        onSuccess: () => {
            toast.success(dateFilter ? `Successfully deleted all ordering tasks for ${dateFilter}.` : "Successfully deleted all ordering tasks.");
            queryClient.invalidateQueries({ queryKey: ["daily-orders-list"] });
        },
        onError: (err: any) => {
            toast.error(err.message || "Failed to delete ordering tasks");
        },
    });

    const categoriesGrouped = reportData?.grouped || [];
    const tasks = reportData?.tasks || [];

    const totalTasks = tasks.length;
    const completedTasks = tasks.filter(
        (t: any) => t.order_status !== "pending" && (t.order_status !== "issue" || t.comment_reason)
    ).length;
    const completionPercent = totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0;
    const globalOrderedCount = tasks.filter((t: any) => t.order_status === "ordered").length;
    const globalIssueCount = tasks.filter((t: any) => t.order_status === "issue").length;
    const globalNotRequiredCount = tasks.filter((t: any) => t.order_status === "not_required").length;
    const globalOrderedPercent = totalTasks > 0 ? (globalOrderedCount / totalTasks) * 100 : 0;
    const globalIssuePercent = totalTasks > 0 ? (globalIssueCount / totalTasks) * 100 : 0;
    const globalNotRequiredPercent = totalTasks > 0 ? (globalNotRequiredCount / totalTasks) * 100 : 0;
    const isGlobalCompleted = completedTasks === totalTasks && totalTasks > 0;


    return (
        <DashboardLayout
            role={(authUser?.role as any) || "employee"}
            pageTitle=""
            pageDescription=""
        >
            <div className="space-y-6">
                {authUser?.role !== "employee" && (
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                            const target = authUser?.role === "owner"
                                ? "/owner/order-guide"
                                : "/manager/order-guide";
                            router.push(target);
                        }}
                        className="flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted/30 w-10 h-10 rounded-full transition-colors self-start mb-2"
                    >
                        <MoveLeft size={28} strokeWidth={2.5} />
                    </Button>
                )}

                {/* Page Title & Description */}
                <div className="mb-6">
                    <h1 className="text-2xl font-bold tracking-tight text-[hsl(var(--foreground))]">
                        {isManagerOrOwner ? "Checklist Items" : "Orders"}
                    </h1>
                    <p className="text-[hsl(var(--muted-foreground))] mt-1">
                        {isManagerOrOwner
                            ? "Replenishment checklist items across all dates. Filter by date, category, or status."
                            : `Replenishment checklist for ${todayStr}. Verify counts and confirm supplier order placement.`}
                    </p>
                </div>

                {authUser?.role === "employee" && hasOrderingResponsibility && !isClockedIn && (
                    <div className="flex items-center gap-3 rounded-xl border border-[hsl(var(--danger))]/20 bg-[hsl(var(--danger-light))]/10 p-4 text-[hsl(var(--danger))]">
                        <AlertTriangle className="shrink-0" size={18} />
                        <p className="text-xs font-semibold">
                            Checklist Locked: You must clock in to edit stock counts or mark items as ordered.
                        </p>
                    </div>
                )}

                {/* Filters Row (Managers/Owners Only) */}
                {isManagerOrOwner && (
                    <Card className="border border-[hsl(var(--border))]">
                        <CardContent className="p-4 grid grid-cols-1 sm:grid-cols-3 gap-4">
                            {/* Date Filter */}
                            <div className="space-y-1.5">
                                <label className="text-xs font-bold text-muted-foreground uppercase">Filter by Date</label>
                                <input
                                    type="date"
                                    value={dateFilter}
                                    onChange={(e) => {
                                        const val = e.target.value;
                                        setDateFilter(val);
                                        updateFilters(val, categoryFilter, statusFilter);
                                    }}
                                    className="flex h-10 w-full rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[hsl(var(--brand))]/20 focus:border-[hsl(var(--brand))]"
                                />
                            </div>

                            {/* Category Filter */}
                            <div className="space-y-1.5">
                                <label className="text-xs font-bold text-muted-foreground uppercase">Filter by Category</label>
                                <select
                                    value={categoryFilter}
                                    onChange={(e) => {
                                        const val = e.target.value;
                                        setCategoryFilter(val);
                                        updateFilters(dateFilter, val, statusFilter);
                                    }}
                                    className="flex h-10 w-full rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[hsl(var(--brand))]/20 focus:border-[hsl(var(--brand))]"
                                >
                                    <option value="all">All Categories</option>
                                    {categoriesList.map((cat: any) => (
                                        <option key={cat.category_id} value={cat.category_id}>
                                            {cat.category_name}
                                        </option>
                                    ))}
                                </select>
                            </div>

                            {/* Status Filter */}
                            <div className="space-y-1.5">
                                <label className="text-xs font-bold text-muted-foreground uppercase">Filter by Status</label>
                                <select
                                    value={statusFilter}
                                    onChange={(e) => {
                                        const val = e.target.value;
                                        setStatusFilter(val);
                                        updateFilters(dateFilter, categoryFilter, val);
                                    }}
                                    className="flex h-10 w-full rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[hsl(var(--brand))]/20 focus:border-[hsl(var(--brand))]"
                                >
                                    <option value="all">All Statuses</option>
                                    <option value="pending">Pending</option>
                                    <option value="ordered">Ordered</option>
                                    <option value="not_required">Not Required</option>
                                    <option value="issue">Issue</option>
                                </select>
                            </div>
                        </CardContent>
                    </Card>
                )}
                {/* Global Progress Bar */}
                {totalTasks > 0 && (hasOrderingResponsibility || isManagerOrOwner) && (
                    <Card className="border border-[hsl(var(--border))]">
                        <CardContent className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                            <div className="space-y-1.5 flex-1">
                                <div className="flex justify-between items-center text-xs font-semibold">
                                    <span className="text-muted-foreground">Overall Stocktake Progress</span>
                                    <span className="text-foreground font-semibold">
                                        {isGlobalCompleted ? (
                                            <span>
                                                {globalOrderedCount} ordered
                                                {globalIssueCount > 0 && ` · ${globalIssueCount} issue${globalIssueCount > 1 ? 's' : ''}`}
                                                {globalNotRequiredCount > 0 && ` · ${globalNotRequiredCount} not needed`}
                                                {` (100% checked)`}
                                            </span>
                                        ) : (
                                            <span>
                                                {completedTasks} / {totalTasks} items ({completionPercent}% checked)
                                            </span>
                                        )}
                                    </span>
                                </div>
                                <div className="w-full h-2.5 bg-muted rounded-full overflow-hidden flex">
                                    <div
                                        className="h-full bg-green-500 transition-all duration-300"
                                        style={{ width: `${globalOrderedPercent}%` }}
                                    />
                                    <div
                                        className="h-full bg-amber-500 transition-all duration-300"
                                        style={{ width: `${globalIssuePercent}%` }}
                                    />
                                    <div
                                        className="h-full bg-slate-300 dark:bg-slate-700 transition-all duration-300"
                                        style={{ width: `${globalNotRequiredPercent}%` }}
                                    />
                                </div>
                            </div>
                            <div className="flex gap-2 shrink-0 flex-wrap">
                                {authUser && (
                                    <>
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            onClick={() => generateTasksMutation.mutate()}
                                            loading={generateTasksMutation.isPending}
                                            className="h-9 gap-1.5 font-bold text-xs bg-[hsl(var(--brand))] text-white border-none hover:bg-[hsl(var(--brand))]/90"
                                        >
                                            <Plus className="h-3.5 w-3.5" />
                                            Add Checklist
                                        </Button>
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            onClick={() => generateTasksMutation.mutate()}
                                            loading={generateTasksMutation.isPending}
                                            className="h-9 gap-1.5 font-bold text-xs"
                                        >
                                            <RefreshCw className={`h-3.5 w-3.5 ${generateTasksMutation.isPending ? "animate-spin" : ""}`} />
                                            Update Checklist
                                        </Button>
                                    </>
                                )}
                                {isManagerOrOwner && (
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        onClick={() => setIsDeleteDialogOpen(true)}
                                        loading={deleteTasksMutation.isPending}
                                        className="h-9 gap-1.5 font-semibold text-xs text-red-600 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-950/20 border-red-200 dark:border-red-900/30"
                                    >
                                        <Trash2 className="h-3.5 w-3.5" />
                                        Delete Checklist
                                    </Button>
                                )}
                                <Button
                                    variant="outline"
                                    size="sm"
                                    onClick={() => refetch()}
                                    className="h-9 gap-1.5 font-semibold text-xs"
                                    disabled={isLoading}
                                >
                                    <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? "animate-spin" : ""}`} />
                                    Sync Status
                                </Button>
                            </div>
                        </CardContent>
                    </Card>
                )}

                {isLoading ? (
                    <div className="flex justify-center py-12">
                        <Loader2 className="h-8 w-8 animate-spin text-brand" />
                    </div>
                ) : authUser?.role === "employee" && !hasOrderingResponsibility ? (
                    <Card className="border-dashed border-2 text-center py-12 bg-muted/5">
                        <CardContent className="space-y-3">
                            <Lock className="h-10 w-10 text-muted-foreground mx-auto" />
                            <h4 className="font-bold text-foreground">Access Restricted</h4>
                            <p className="text-sm text-muted-foreground max-w-sm mx-auto">
                                You do not have a published rostered shift with ordering responsibility on this date.
                                Only the assigned employee can view the daily orders checklist.
                            </p>
                        </CardContent>
                    </Card>
                ) : categoriesGrouped.length === 0 ? (
                    <Card className="border-dashed border-2 text-center py-12 bg-muted/5">
                        <CardContent className="space-y-3">
                            <ClipboardList className="h-10 w-10 text-muted-foreground mx-auto" />
                            <h4 className="font-bold text-foreground">
                                {dateFilter === todayStr
                                    ? "No tasks generated for today"
                                    : dateFilter
                                    ? `No tasks generated for ${dateFilter}`
                                    : "No tasks generated yet"}
                            </h4>
                            <p className="text-sm text-muted-foreground max-w-sm mx-auto">
                                Tasks are automatically triggered when staff clock in for shifts assigned with ordering checklists.
                            </p>
                            {authUser && (
                                <Button
                                    onClick={() => generateTasksMutation.mutate()}
                                    loading={generateTasksMutation.isPending}
                                    className="mt-2 font-semibold"
                                >
                                    <Plus className="mr-1.5 h-4 w-4" /> Generate Tasks Now
                                </Button>
                            )}
                        </CardContent>
                    </Card>
                ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                        {categoriesGrouped.map((cat: any) => {
                            const completedCount = cat.tasks.filter(
                                (t: any) => t.order_status !== "pending" && (t.order_status !== "issue" || t.comment_reason)
                            ).length;
                            const issueCount = cat.tasks.filter((t: any) => t.order_status === "issue").length;
                            const orderedCount = cat.tasks.filter((t: any) => t.order_status === "ordered").length;
                            const notRequiredCount = cat.tasks.filter((t: any) => t.order_status === "not_required").length;

                            const getCategoryHref = (categoryId: string) => {
                                const dateParam = dateFilter ? `?date=${dateFilter}` : "?date=all";
                                if (authUser?.role === "owner") return `/owner/orders/${categoryId}${dateParam}`;
                                if (authUser?.role === "manager") return `/manager/orders/${categoryId}${dateParam}`;
                                return `/employee/orders/${categoryId}${dateParam}`;
                            };

                            return (
                                <CategoryCard
                                    key={cat.category_id}
                                    categoryId={cat.category_id}
                                    categoryName={cat.category_name}
                                    cutoffTime={cat.cutoff_time}
                                    totalItems={cat.tasks.length}
                                    completedItems={completedCount}
                                    issueCount={issueCount}
                                    orderedCount={orderedCount}
                                    notRequiredCount={notRequiredCount}
                                    href={getCategoryHref(cat.category_id)}
                                />
                            );
                        })}
                    </div>
                )}
            </div>

            <Dialog open={isDeleteDialogOpen} onOpenChange={setIsDeleteDialogOpen}>
                <DialogContent className="max-w-md bg-white border-none shadow-2xl rounded-2xl p-6">
                    <DialogHeader className="mb-4">
                        <DialogTitle className="text-xl font-bold text-[hsl(var(--foreground))]">Delete Checklist?</DialogTitle>
                        <DialogDescription className="text-sm text-muted-foreground mt-2">
                            Are you sure you want to delete all generated ordering tasks for this date? This will permanently delete all stock counts and order references recorded for this date. This action cannot be undone.
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 mt-6">
                        <Button variant="outline" onClick={() => setIsDeleteDialogOpen(false)} className="rounded-xl font-semibold">
                            Cancel
                        </Button>
                        <Button
                            variant="danger"
                            className="rounded-xl font-semibold"
                            onClick={() => {
                                deleteTasksMutation.mutate(undefined, {
                                    onSuccess: () => {
                                        setIsDeleteDialogOpen(false);
                                    }
                                });
                            }}
                            loading={deleteTasksMutation.isPending}
                        >
                            Delete Checklist
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </DashboardLayout>
    );
}
