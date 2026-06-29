"use client";

import React, { useState, use } from "react";
import { DashboardLayout } from "@/components/layout";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiGet, apiPatch, apiDelete } from "@/lib/api-client";
import { toast } from "sonner";
import { ArrowLeft, Loader2, ClipboardCheck, Lock, AlertTriangle, CheckCircle2, Edit, FileText, Info } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ProductOrderCard } from "@/components/order-guide/ProductOrderCard";
import { OrderingInstructionModal } from "@/components/order-guide/OrderingInstructionModal";
import { OrderGuideItem, DailyOrderTask, OrderSupplier } from "@/types/database";
import { useAuth } from "@/hooks/use-auth";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { useRealtimeInvalidator } from "@/hooks/use-realtime-invalidator";
import { useMemo } from "react";

export default function EmployeeCategoryOrdering({ params }: { params: Promise<{ categoryId: string }> }) {
    const queryClient = useQueryClient();
    const { user: authUser } = useAuth();
    const isManagerOrOwner = authUser && (authUser.role === "manager" || authUser.role === "owner");
    const searchParams = useSearchParams();

    // Unwrapping Next.js params using React.use
    const resolvedParams = use(params);
    const categoryId = resolvedParams.categoryId;

    const todayStr = new Date().toISOString().split("T")[0];
    const dateParam = searchParams.get("date");
    const queryDate = dateParam || (authUser?.role === "employee" ? todayStr : "all");

    const backHref = React.useMemo(() => {
        const dateQuery = dateParam ? `?date=${dateParam}` : "";
        if (authUser?.role === "owner") return `/owner/orders${dateQuery}`;
        if (authUser?.role === "manager") return `/manager/orders${dateQuery}`;
        return `/employee/orders${dateQuery}`;
    }, [authUser?.role, dateParam]);

    // Instruction modal state
    const [selectedInstruction, setSelectedInstruction] = useState<{
        item: OrderGuideItem;
        task: DailyOrderTask;
        supplier: OrderSupplier | null;
    } | null>(null);

    const [taskToDeleteId, setTaskToDeleteId] = useState<string | null>(null);
    const [searchQuery, setSearchQuery] = useState("");
    const [priorityOnly, setPriorityOnly] = useState(false);
    const [sortBy, setSortBy] = useState("default");
    const [forceShowCards, setForceShowCards] = useState(false);

    const realtimeConfigs = useMemo(() => [
        {
            table: 'DailyOrderTask',
            queryKeys: [
                ['daily-orders-category', categoryId, queryDate]
            ]
        }
    ], [categoryId, queryDate]);

    useRealtimeInvalidator(realtimeConfigs);

    // Fetch tasks/products for this category today
    const { data: categoryData, isLoading, refetch } = useQuery<any>({
        queryKey: ["daily-orders-category", categoryId, queryDate],
        queryFn: () => apiGet(`/daily-orders?date=${queryDate}&category_id=${categoryId}`),
    });

    // Fetch employee clock status
    const { data: attendanceData } = useQuery<any>({
        queryKey: ["my-attendance", queryDate],
        queryFn: () => apiGet(`/attendance/me?date=${queryDate || todayStr}`),
        enabled: authUser?.role === "employee",
    });

    const isClockedIn = authUser?.role !== "employee" ||
        attendanceData?.current_status === "CLOCK_IN" ||
        attendanceData?.current_status === "BREAK_END";

    const hasOrderingResponsibility = authUser?.role !== "employee" ||
        attendanceData?.has_ordering_responsibility === true;

    // Mutation to update a single order task
    const updateTaskMutation = useMutation({
        mutationFn: ({ taskId, updates }: { taskId: string; updates: Partial<DailyOrderTask> }) =>
            apiPatch(`/daily-orders/${taskId}`, updates),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["daily-orders-category", categoryId, queryDate] });
            queryClient.invalidateQueries({ queryKey: ["daily-orders-today", todayStr] });
            queryClient.invalidateQueries({ queryKey: ["daily-orders-list"] });
        },
        onError: (err: any) => {
            toast.error(err.message || "Failed to save stock check");
        },
    });

    // Bulk update tasks mutation
    const bulkUpdateMutation = useMutation({
        mutationFn: async (updates: Array<{ taskId: string; updates: Partial<DailyOrderTask> }>) => {
            // Update sequentially or concurrently using axios calls
            await Promise.all(updates.map(u => apiPatch(`/daily-orders/${u.taskId}`, u.updates)));
        },
        onSuccess: () => {
            toast.success("All items updated successfully!");
            queryClient.invalidateQueries({ queryKey: ["daily-orders-category", categoryId, queryDate] });
            queryClient.invalidateQueries({ queryKey: ["daily-orders-today", todayStr] });
            queryClient.invalidateQueries({ queryKey: ["daily-orders-list"] });
        },
        onError: (err: any) => {
            toast.error(err.message || "Failed to update items");
        },
    });

    // Delete checklist task mutation
    const deleteTaskMutation = useMutation({
        mutationFn: (taskId: string) => apiDelete(`/daily-orders/${taskId}`),
        onSuccess: () => {
            toast.success("Checklist item deleted successfully");
            queryClient.invalidateQueries({ queryKey: ["daily-orders-category", categoryId, queryDate] });
            queryClient.invalidateQueries({ queryKey: ["daily-orders-today", todayStr] });
            queryClient.invalidateQueries({ queryKey: ["daily-orders-list"] });
        },
        onError: (err: any) => {
            toast.error(err.message || "Failed to delete checklist item");
        },
    });

    const handleDeleteTask = async (taskId: string) => {
        await deleteTaskMutation.mutateAsync(taskId);
    };

    const handleUpdateTask = async (taskId: string, updates: Partial<DailyOrderTask>) => {
        await updateTaskMutation.mutateAsync({ taskId, updates });
    };

    const handleBulkMarkOrdered = () => {
        const tasks: any[] = categoryData?.tasks || [];
        const pendingTasks = tasks.filter(t => t.order_status === "pending" || t.order_status === "not_checked");

        if (pendingTasks.length === 0) {
            toast.info("No pending items to mark as ordered.");
            return;
        }

        // Filter for pending items that have a stock count entered (checked)
        const checkedPendingTasks = pendingTasks.filter(
            t => t.current_stock_qty !== null && t.current_stock_qty !== undefined
        );

        if (checkedPendingTasks.length === 0) {
            toast.error("Please enter stock counts for at least one item before using bulk order.");
            return;
        }

        const updates = checkedPendingTasks.map(t => ({
            taskId: t.order_task_id,
            updates: {
                order_status: "ordered" as const,
                // Default the final_qty to suggested_qty if not already custom set
                final_qty: t.final_qty !== null ? t.final_qty : t.suggested_qty,
            }
        }));

        bulkUpdateMutation.mutate(updates);
    };

    const categoryTasks: any[] = categoryData?.tasks || [];
    const categoryInfo = categoryTasks[0]?.category;
    const catName = categoryInfo?.category_name || "Ordering Category";
    const defaultSupplier = categoryInfo?.supplier;
    const supplierPortalUrl = defaultSupplier?.portal_url;

    const isCategoryCompleted = useMemo(() => {
        if (categoryTasks.length === 0) return false;
        return categoryTasks.every((t: any) => {
            if (t.order_status === 'pending') return false;
            if (t.order_status === 'issue' && (!t.comment_reason || t.comment_reason.trim() === '')) return false;
            return true;
        });
    }, [categoryTasks]);

    // Reset forceShowCards when category tasks change to uncompleted
    React.useEffect(() => {
        if (!isCategoryCompleted) {
            setForceShowCards(false);
        }
    }, [isCategoryCompleted]);

    const showSummaryView = isCategoryCompleted && !forceShowCards;

    const taskToDelete = categoryTasks.find((t) => t.order_task_id === taskToDeleteId);
    const productToDeleteName = taskToDelete?.item?.product_name || "this item";

    const filteredAndSortedTasks = useMemo(() => {
        let tasks = [...categoryTasks];

        // 1. Search filter by product name or code
        if (searchQuery.trim()) {
            const query = searchQuery.toLowerCase().trim();
            tasks = tasks.filter((t) => {
                const name = (t.item?.product_name || "").toLowerCase();
                const code = (t.item?.product_code || "").toLowerCase();
                return name.includes(query) || code.includes(query);
            });
        }

        // 2. Priority only filter
        if (priorityOnly) {
            tasks = tasks.filter((t) => t.item?.is_priority === true);
        }

        // 3. Sort logic
        tasks.sort((a, b) => {
            if (sortBy === "priority") {
                const priorityA = a.item?.is_priority ? 1 : 0;
                const priorityB = b.item?.is_priority ? 1 : 0;
                if (priorityA !== priorityB) {
                    return priorityB - priorityA;
                }
            } else if (sortBy === "name_asc") {
                return (a.item?.product_name || "").localeCompare(b.item?.product_name || "");
            } else if (sortBy === "name_desc") {
                return (b.item?.product_name || "").localeCompare(a.item?.product_name || "");
            } else if (sortBy === "stock_status") {
                const orderMap: Record<string, number> = {
                    out_of_stock: 1,
                    low: 2,
                    enough: 3,
                    not_checked: 4
                };
                const orderA = orderMap[a.stock_status || ""] || 99;
                const orderB = orderMap[b.stock_status || ""] || 99;
                if (orderA !== orderB) return orderA - orderB;
            } else if (sortBy === "order_status") {
                const orderMap: Record<string, number> = {
                    pending: 1,
                    issue: 2,
                    not_required: 3,
                    ordered: 4
                };
                const orderA = orderMap[a.order_status || ""] || 99;
                const orderB = orderMap[b.order_status || ""] || 99;
                if (orderA !== orderB) return orderA - orderB;
            }

            const sortA = a.item?.sort_order ?? 0;
            const sortB = b.item?.sort_order ?? 0;
            if (sortA !== sortB) return sortA - sortB;
            return a.order_task_id.localeCompare(b.order_task_id);
        });

        return tasks;
    }, [categoryTasks, searchQuery, priorityOnly, sortBy]);

    // Compliance check for Liquor
    const isLiquor = catName.toLowerCase().includes("liquor");
    const hasLiquorPermission = authUser?.role === "owner" || authUser?.can_order_liquor;

    if (!isLoading && authUser?.role === "employee" && !hasOrderingResponsibility) {
        return (
            <DashboardLayout
                role="employee"
                pageTitle="Access Restricted"
                pageDescription="Assignment verification failed."
            >
                <Card className="max-w-md mx-auto border-amber-200 bg-amber-50/20 dark:border-amber-950 dark:bg-amber-950/10">
                    <CardHeader className="text-center pb-4 flex flex-col items-center">
                        <Lock className="h-10 w-10 text-amber-500 mb-2" />
                        <CardTitle className="text-amber-800 dark:text-amber-400">Ordering Tasks Locked</CardTitle>
                        <CardDescription>
                            You are not assigned to ordering tasks on this date.
                        </CardDescription>
                    </CardHeader>
                    <CardContent className="text-center space-y-4">
                        <p className="text-xs text-muted-foreground leading-relaxed">
                            Only employees with a rostered shift that has ordering responsibilities are allowed to view or complete the orders checklist.
                        </p>
                        <Button asChild variant="outline" className="w-full font-semibold">
                            <Link href={backHref}>
                                <ArrowLeft className="mr-1.5 h-4 w-4" /> Go Back
                            </Link>
                        </Button>
                    </CardContent>
                </Card>
            </DashboardLayout>
        );
    }

    if (!isLoading && isLiquor && !hasLiquorPermission) {
        return (
            <DashboardLayout
                role={(authUser?.role as any) || "employee"}
                pageTitle="Access Restricted"
                pageDescription="Compliance verification failed."
            >
                <Card className="max-w-md mx-auto border-red-200 bg-red-50/20 dark:border-red-950 dark:bg-red-950/10">
                    <CardHeader className="text-center pb-4 flex flex-col items-center">
                        <Lock className="h-10 w-10 text-red-500 mb-2" />
                        <CardTitle className="text-red-800 dark:text-red-400">Liquor Ordering Locked</CardTitle>
                        <CardDescription>
                            Ordering compliance rules prohibit access to Liquor key items.
                        </CardDescription>
                    </CardHeader>
                    <CardContent className="text-center space-y-4">
                        <p className="text-xs text-muted-foreground leading-relaxed">
                            Only store owners or managers specifically granted permission by the owner are allowed to order liquor. Contact your store owner to request permissions.
                        </p>
                        <Button asChild variant="outline" className="w-full font-semibold">
                            <Link href={backHref}>
                                <ArrowLeft className="mr-1.5 h-4 w-4" /> Go Back
                            </Link>
                        </Button>
                    </CardContent>
                </Card>
            </DashboardLayout>
        );
    }

    const pageDescription = queryDate === "all"
        ? "Perform inventory stock checks and log order placements across all dates."
        : queryDate === todayStr
        ? "Perform inventory stock checks and log order placements for today."
        : `Perform inventory stock checks and log order placements for ${queryDate}.`;

    const emptyMessage = queryDate === "all"
        ? "No products assigned for ordering across all dates."
        : queryDate === todayStr
        ? "No products assigned for ordering today."
        : `No products assigned for ordering on ${queryDate}.`;

    if (showSummaryView) {
        const orderedItems = categoryTasks.filter((t: any) => t.order_status === "ordered");
        const notRequiredItems = categoryTasks.filter((t: any) => t.order_status === "not_required");
        const issueItems = categoryTasks.filter((t: any) => t.order_status === "issue");

        return (
            <DashboardLayout
                role={(authUser?.role as any) || "employee"}
                pageTitle={`Order Checklist Completed: ${catName}`}
                pageDescription="This ordering checklist is fully checked and completed."
            >
                <div className="space-y-6 w-full max-w-4xl mx-auto">
                    {/* Completion Card */}
                    <Card className="border border-emerald-100 bg-emerald-50/5 shadow-md rounded-2xl overflow-hidden animate-in fade-in zoom-in-95">
                        <CardContent className="p-6 text-center space-y-4">
                            <div className="mx-auto w-12 h-12 rounded-full bg-emerald-100 flex items-center justify-center text-emerald-600 animate-bounce">
                                <CheckCircle2 className="h-6 w-6" />
                            </div>
                            <div className="space-y-1">
                                <h3 className="text-lg font-bold text-slate-800">Checklist Fully Checked</h3>
                                <p className="text-xs text-muted-foreground">
                                    All items in <strong className="text-slate-700">{catName}</strong> category have been counted and processed.
                                </p>
                            </div>

                            {/* Summary Badges */}
                            <div className="grid grid-cols-3 gap-3 max-w-md mx-auto pt-2">
                                <div className="p-2.5 rounded-xl border bg-green-50/20 border-green-100 dark:border-green-950/20 text-center">
                                    <div className="text-lg font-bold text-green-700">{orderedItems.length}</div>
                                    <div className="text-[10px] font-semibold text-green-600 uppercase tracking-wide">Ordered</div>
                                </div>
                                <div className="p-2.5 rounded-xl border bg-slate-50/30 border-slate-100 dark:border-slate-800 text-center">
                                    <div className="text-lg font-bold text-slate-600">{notRequiredItems.length}</div>
                                    <div className="text-[10px] font-semibold text-slate-500 uppercase tracking-wide">Not Needed</div>
                                </div>
                                <div className="p-2.5 rounded-xl border bg-red-50/20 border-red-100 dark:border-red-950/20 text-center">
                                    <div className="text-lg font-bold text-red-700">{issueItems.length}</div>
                                    <div className="text-[10px] font-semibold text-red-600 uppercase tracking-wide">Issues</div>
                                </div>
                            </div>

                            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-4 border-t border-dashed">
                                <Button asChild variant="outline" size="sm" className="rounded-xl font-semibold h-10 px-4">
                                    <Link href={backHref} className="flex items-center gap-1.5">
                                        <ArrowLeft className="h-4 w-4" /> Back to Dashboard
                                    </Link>
                                </Button>
                                {supplierPortalUrl && (
                                    <Button asChild variant="outline" size="sm" className="rounded-xl font-semibold text-brand border-brand hover:bg-brand/5 h-10 px-4">
                                        <a href={supplierPortalUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1.5">
                                            <FileText className="h-4 w-4" /> Open Category Portal
                                        </a>
                                    </Button>
                                )}
                                <Button onClick={() => setForceShowCards(true)} variant="default" size="sm" className="rounded-xl font-semibold h-10 px-4 flex items-center gap-1.5">
                                    <Edit className="h-4 w-4" /> Edit / Adjust Order
                                </Button>
                            </div>
                        </CardContent>
                    </Card>

                    {/* Ordered Items Receipt List */}
                    {orderedItems.length > 0 && (
                        <Card className="border border-slate-100 shadow-sm rounded-2xl">
                            <CardHeader className="pb-3 border-b border-slate-50">
                                <CardTitle className="text-sm font-bold text-slate-800 flex items-center gap-1.5">
                                    <ClipboardCheck className="h-4.5 w-4.5 text-green-600" />
                                    Ordered Items Summary
                                </CardTitle>
                                <CardDescription className="text-xs">
                                    Product counts and reference numbers submitted to suppliers.
                                </CardDescription>
                            </CardHeader>
                            <CardContent className="p-0">
                                <div className="divide-y divide-slate-100 max-h-[320px] overflow-y-auto pr-1">
                                    {orderedItems.map((task: any) => (
                                        <div key={task.order_task_id} className="flex justify-between items-center p-3.5 hover:bg-slate-50/50">
                                            <div className="space-y-0.5">
                                                <div className="flex items-center gap-1.5">
                                                    <span className="text-xs font-bold text-slate-800">{task.item?.product_name}</span>
                                                    {task.item?.product_code && (
                                                        <span className="text-[10px] bg-muted px-1.5 py-0.5 rounded font-medium text-slate-500">
                                                            {task.item.product_code}
                                                        </span>
                                                    )}
                                                </div>
                                                <div className="text-[10px] text-muted-foreground font-medium">
                                                    Current Stock: {task.current_stock_qty} {task.item?.unit} | Suggested: {task.suggested_qty}
                                                </div>
                                            </div>
                                            <div className="text-right space-y-0.5">
                                                <div className="text-xs font-black text-green-700">
                                                    Order: {task.final_qty} {task.item?.unit}
                                                </div>
                                                {task.order_reference && (
                                                    <div className="text-[9px] bg-green-50 text-green-700 border border-green-100 px-1 rounded inline-block font-bold">
                                                        Ref: {task.order_reference}
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </CardContent>
                        </Card>
                    )}

                    {/* Flagged Issues List */}
                    {issueItems.length > 0 && (
                        <Card className="border border-red-100 bg-red-50/5 shadow-sm rounded-2xl">
                            <CardHeader className="pb-3 border-b border-red-100/50">
                                <CardTitle className="text-sm font-bold text-red-800 flex items-center gap-1.5">
                                    <AlertTriangle className="h-4.5 w-4.5 text-red-600" />
                                    Flagged Supply Issues
                                </CardTitle>
                                <CardDescription className="text-xs text-red-700/80">
                                    Items that could not be ordered with reasons provided.
                                </CardDescription>
                            </CardHeader>
                            <CardContent className="p-0">
                                <div className="divide-y divide-red-100/50">
                                    {issueItems.map((task: any) => (
                                        <div key={task.order_task_id} className="p-3.5 hover:bg-red-50/10 space-y-1">
                                            <div className="flex justify-between items-center">
                                                <div className="flex items-center gap-1.5">
                                                    <span className="text-xs font-bold text-red-900">{task.item?.product_name}</span>
                                                    {task.item?.product_code && (
                                                        <span className="text-[10px] bg-red-100 text-red-800 px-1.5 py-0.5 rounded font-semibold">
                                                            {task.item.product_code}
                                                        </span>
                                                    )}
                                                </div>
                                                <span className="text-[10px] bg-red-100 text-red-700 px-2 py-0.5 rounded-full font-bold uppercase tracking-wider">
                                                    Issue
                                                </span>
                                            </div>
                                            <p className="text-[11px] text-red-700 font-medium italic bg-red-50/30 p-2 rounded-lg border border-red-100/20">
                                                Reason: "{task.comment_reason}"
                                            </p>
                                        </div>
                                    ))}
                                </div>
                            </CardContent>
                        </Card>
                    )}

                    {/* Not Required Summary */}
                    {notRequiredItems.length > 0 && (
                        <Card className="border border-slate-100 shadow-sm rounded-2xl opacity-80">
                            <CardHeader className="pb-2.5">
                                <CardTitle className="text-xs font-bold text-slate-500 flex items-center gap-1">
                                    <Info className="h-4 w-4 text-slate-400" />
                                    Items Not Requiring Ordering ({notRequiredItems.length})
                                </CardTitle>
                            </CardHeader>
                            <CardContent className="pb-3 text-xs text-muted-foreground">
                                <div className="flex flex-wrap gap-1.5">
                                    {notRequiredItems.map((task: any) => (
                                        <span key={task.order_task_id} className="inline-flex items-center bg-slate-50 border border-slate-100 px-2 py-1 rounded-lg text-[10px] font-semibold text-slate-600">
                                            {task.item?.product_name} ({task.current_stock_qty} in stock)
                                        </span>
                                    ))}
                                </div>
                            </CardContent>
                        </Card>
                    )}
                </div>
            </DashboardLayout>
        );
    }

    return (
        <DashboardLayout
            role={(authUser?.role as any) || "employee"}
            pageTitle={`Order Checklist: ${catName}`}
            pageDescription={pageDescription}
        >
            <div className="space-y-6 w-full">
                {authUser?.role === "employee" && hasOrderingResponsibility && !isClockedIn && (
                    <div className="flex items-center gap-3 rounded-xl border border-[hsl(var(--danger))]/20 bg-[hsl(var(--danger-light))]/10 p-4 text-[hsl(var(--danger))]">
                        <AlertTriangle className="shrink-0" size={18} />
                        <p className="text-xs font-semibold">
                            Checklist Locked: You must clock in to edit stock counts or mark items as ordered.
                        </p>
                    </div>
                )}
                {/* Navigation and Bulk actions */}
                <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
                    <Button asChild variant="ghost" size="sm" className="text-muted-foreground hover:text-foreground">
                        <Link href={backHref} className="flex items-center gap-1">
                            <ArrowLeft className="h-4 w-4" /> Back to Dashboard
                        </Link>
                    </Button>

                    <div className="flex flex-col sm:flex-row gap-2 w-full sm:w-auto items-center">
                        {supplierPortalUrl && (
                            <Button
                                asChild
                                variant="outline"
                                size="sm"
                                className="w-full sm:w-auto font-semibold text-brand border-brand hover:bg-brand/5"
                            >
                                <a href={supplierPortalUrl} target="_blank" rel="noopener noreferrer">
                                    Open Category Portal
                                </a>
                            </Button>
                        )}
                        {!isLoading && categoryTasks.length > 0 && (
                            <Button
                                onClick={handleBulkMarkOrdered}
                                disabled={bulkUpdateMutation.isPending || !isClockedIn}
                                className="w-full sm:w-auto font-semibold gap-1.5"
                            >
                                <ClipboardCheck className="h-4.5 w-4.5" />
                                Bulk Mark Checked as Ordered
                            </Button>
                        )}
                    </div>
                </div>

                {/* Search, Filter, Sort Controls */}
                {!isLoading && categoryTasks.length > 0 && (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 bg-muted/20 border p-4 rounded-2xl">
                        {/* Search Input */}
                        <div className="space-y-1">
                            <span className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider">Search Products</span>
                            <input
                                type="text"
                                value={searchQuery}
                                onChange={(e) => setSearchQuery(e.target.value)}
                                placeholder="Search by name or code..."
                                className="w-full text-xs h-9 border rounded-lg px-3 focus:outline-none focus:ring-2 focus:ring-[hsl(var(--brand))]/20 bg-[hsl(var(--background))]"
                            />
                        </div>

                        {/* Sort Dropdown */}
                        <div className="space-y-1">
                            <span className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider">Sort By</span>
                            <select
                                value={sortBy}
                                onChange={(e) => setSortBy(e.target.value)}
                                className="w-full text-xs h-9 border rounded-lg px-3 focus:outline-none focus:ring-2 focus:ring-[hsl(var(--brand))]/20 bg-[hsl(var(--background))]"
                            >
                                <option value="default">Default Order</option>
                                <option value="priority">Priority First</option>
                                <option value="name_asc">Name (A-Z)</option>
                                <option value="name_desc">Name (Z-A)</option>
                                <option value="stock_status">Stock Status (Out First)</option>
                                <option value="order_status">Order Status (Pending First)</option>
                            </select>
                        </div>

                        {/* Show Priority Only checkbox */}
                        <div className="flex items-center sm:justify-center pt-5 sm:pt-0">
                            <label className="flex items-center gap-2 text-xs font-semibold cursor-pointer select-none text-muted-foreground hover:text-foreground">
                                <input
                                    type="checkbox"
                                    checked={priorityOnly}
                                    onChange={(e) => setPriorityOnly(e.target.checked)}
                                    className="rounded border-gray-300 text-brand focus:ring-brand h-4 w-4 cursor-pointer"
                                />
                                <span>Show Priority / Best Sellers Only</span>
                            </label>
                        </div>
                    </div>
                )}

                {isLoading ? (
                    <div className="flex justify-center py-12">
                        <Loader2 className="h-8 w-8 animate-spin text-brand" />
                    </div>
                ) : filteredAndSortedTasks.length === 0 ? (
                    <Card className="text-center py-12">
                        <CardContent>
                            <p className="text-muted-foreground font-semibold">
                                {searchQuery || priorityOnly ? "No matching products found." : emptyMessage}
                            </p>
                        </CardContent>
                    </Card>
                ) : (
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                        {filteredAndSortedTasks.map((task) => (
                            <ProductOrderCard
                                key={task.order_task_id}
                                item={task.item}
                                task={task}
                                onUpdateTask={(updates) => handleUpdateTask(task.order_task_id, updates)}
                                onShowInstructions={() =>
                                    setSelectedInstruction({
                                        item: task.item,
                                        task,
                                        supplier: task.supplier,
                                    })
                                }
                                isUpdating={updateTaskMutation.isPending && updateTaskMutation.variables?.taskId === task.order_task_id}
                                disabled={!isClockedIn}
                                showDateBadge={queryDate === "all"}
                                onDeleteTask={isManagerOrOwner ? () => setTaskToDeleteId(task.order_task_id) : undefined}
                            />
                        ))}
                    </div>
                )}

                {/* Instruction Modal */}
                {selectedInstruction && (
                    <OrderingInstructionModal
                        isOpen={!!selectedInstruction}
                        onClose={() => setSelectedInstruction(null)}
                        item={selectedInstruction.item}
                        supplier={selectedInstruction.supplier}
                        suggestedQty={
                            selectedInstruction.task.final_qty !== null
                                ? selectedInstruction.task.final_qty
                                : selectedInstruction.task.suggested_qty
                        }
                    />
                )}
            </div>

            <Dialog open={!!taskToDeleteId} onOpenChange={(open) => !open && setTaskToDeleteId(null)}>
                <DialogContent className="max-w-md bg-white border-none shadow-2xl rounded-2xl p-6">
                    <DialogHeader className="mb-4">
                        <DialogTitle className="text-xl font-bold text-[hsl(var(--foreground))]">Delete Checklist Item?</DialogTitle>
                        <DialogDescription className="text-sm text-muted-foreground mt-2">
                            Are you sure you want to delete <strong className="text-foreground">"{productToDeleteName}"</strong> from today's ordering checklist? This action cannot be undone.
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 mt-6">
                        <Button variant="outline" onClick={() => setTaskToDeleteId(null)} className="rounded-xl font-semibold">
                            Cancel
                        </Button>
                        <Button
                            variant="danger"
                            className="rounded-xl font-semibold"
                            onClick={async () => {
                                if (taskToDeleteId) {
                                    try {
                                        await handleDeleteTask(taskToDeleteId);
                                        setTaskToDeleteId(null);
                                    } catch (err) {
                                        // Mutation onError handles this, but we catch to avoid unhandled rejection warning
                                    }
                                }
                            }}
                            loading={deleteTaskMutation.isPending}
                        >
                            Delete Item
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </DashboardLayout>
    );
}
