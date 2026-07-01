"use client";

import React, { useState, use } from "react";
import { DashboardLayout } from "@/components/layout";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiGet, apiPatch, apiDelete } from "@/lib/api-client";
import { toast } from "sonner";
import { MoveLeft, Loader2, ClipboardCheck, Lock, AlertTriangle, CheckCircle2, Edit, FileText, Info, Check, Search, Star, SlidersHorizontal, ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ProductOrderRow } from "@/components/order-guide/ProductOrderRow";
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

    // Local date string in YYYY-MM-DD format (prevents UTC timezone boundary drift)
    const today = new Date();
    const yyyy = today.getFullYear();
    const mm = String(today.getMonth() + 1).padStart(2, '0');
    const dd = String(today.getDate()).padStart(2, '0');
    const todayStr = `${yyyy}-${mm}-${dd}`;

    const dateParam = searchParams.get("date");
    const queryDate = dateParam === "all" ? "" : (dateParam || "");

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
    const [isFinalized, setIsFinalized] = useState<boolean>(() => {
        if (typeof window !== "undefined") {
            const stored = localStorage.getItem(`order-finalized-${categoryId}-${queryDate}`);
            return stored === "true";
        }
        return false;
    });
    const [orderReference, setOrderReference] = useState<string>(() => {
        if (typeof window !== "undefined") {
            return localStorage.getItem(`order-reference-${categoryId}-${queryDate}`) || "";
        }
        return "";
    });
    const [isReviewingFinalize, setIsReviewingFinalize] = useState(false);
    const [isOverstockConfirmOpen, setIsOverstockConfirmOpen] = useState(false);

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
    const { data: categoryData, isLoading, refetch, error, isError } = useQuery<any, Error>({
        queryKey: ["daily-orders-category", categoryId, queryDate],
        queryFn: () => apiGet(`/daily-orders?date=${queryDate}&category_id=${categoryId}`),
        retry: false,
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

    const handleTaskCompleted = (completedTaskId: string) => {
        const currentIndex = filteredAndSortedTasks.findIndex(t => t.order_task_id === completedTaskId);
        if (currentIndex !== -1) {
            const nextPendingTask = filteredAndSortedTasks
                .slice(currentIndex + 1)
                .find(t => t.order_status === "pending" || t.order_status === "not_checked");

            if (nextPendingTask) {
                setTimeout(() => {
                    const nextEl = document.getElementById(`product-card-${nextPendingTask.order_task_id}`);
                    if (nextEl) {
                        nextEl.scrollIntoView({ behavior: "smooth", block: "center" });
                    }
                }, 100);
            }
        }
    };

    const handleCompleteFinalize = () => {
        setIsFinalized(true);
        if (typeof window !== "undefined") {
            localStorage.setItem(`order-finalized-${categoryId}-${queryDate}`, "true");
            localStorage.setItem(`order-reference-${categoryId}-${queryDate}`, orderReference);
        }
        setForceShowCards(false);
        setIsOverstockConfirmOpen(false);
        toast.success("Order checklist finalized and locked!");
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

        const updates = pendingTasks.map(t => {
            const hasStockCount = t.current_stock_qty !== null && t.current_stock_qty !== undefined;
            if (hasStockCount) {
                const finalQ = t.final_qty !== null ? t.final_qty : t.suggested_qty;
                const shouldOrder = finalQ !== null && finalQ > 0;

                if (shouldOrder) {
                    return {
                        taskId: t.order_task_id,
                        updates: {
                            order_status: "ordered" as const,
                            final_qty: finalQ,
                        }
                    };
                } else {
                    return {
                        taskId: t.order_task_id,
                        updates: {
                            order_status: "not_required" as const,
                            final_qty: null,
                        }
                    };
                }
            } else {
                return {
                    taskId: t.order_task_id,
                    updates: {
                        order_status: "not_required" as const,
                        final_qty: null,
                    }
                };
            }
        });

        bulkUpdateMutation.mutate(updates);
    };

    const categoryTasks: any[] = categoryData?.tasks || [];
    const categoryInfo = categoryTasks[0]?.category;
    const catName = categoryInfo?.category_name || "Ordering Category";
    const defaultSupplier = categoryInfo?.supplier;
    const supplierPortalUrl = defaultSupplier?.portal_url;

    const overstockedTasks = useMemo(() => {
        return categoryTasks.filter((t: any) => 
            t.current_stock_qty !== null && 
            t.item?.max_stock_qty !== null && 
            t.current_stock_qty > t.item.max_stock_qty
        );
    }, [categoryTasks]);

    const isCategoryCompleted = useMemo(() => {
        if (categoryTasks.length === 0) return false;
        return categoryTasks.every((t: any) => {
            if (t.order_status === 'pending') return false;
            if (t.order_status === 'issue' && (!t.comment_reason || t.comment_reason.trim() === '')) return false;
            return true;
        });
    }, [categoryTasks]);

    // Reset forceShowCards, finalized state, and reviewing state when category tasks change to uncompleted
    React.useEffect(() => {
        if (!isCategoryCompleted) {
            setForceShowCards(false);
            setIsFinalized(false);
            setIsReviewingFinalize(false);
            if (typeof window !== "undefined") {
                localStorage.removeItem(`order-finalized-${categoryId}-${queryDate}`);
            }
        }
    }, [isCategoryCompleted, categoryId, queryDate]);

    const showSummaryView = isCategoryCompleted && isFinalized && !forceShowCards;
    const showFinalizeReviewView = isCategoryCompleted && isReviewingFinalize && !isFinalized && !forceShowCards;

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

    const isCategoryAccessRestricted = React.useMemo(() => {
        if (isError && error?.message?.includes("Access denied")) {
            return true;
        }
        if (categoryInfo) {
            const respRole = categoryInfo.responsible_role ?? 'employee';
            if (respRole === 'owner') {
                return authUser?.role !== 'owner';
            }
            if (respRole === 'manager') {
                return authUser?.role !== 'owner' && authUser?.role !== 'manager';
            }
        }
        return false;
    }, [isError, error, categoryInfo, authUser?.role]);

    if (!isLoading && isCategoryAccessRestricted) {
        return (
            <DashboardLayout
                role={(authUser?.role as any) || "employee"}
                pageTitle="Access Restricted"
                pageDescription="Role verification failed."
            >
                <Card className="max-w-md mx-auto border-red-200 bg-red-50/20 dark:border-red-950 dark:bg-red-950/10">
                    <CardHeader className="text-center pb-4 flex flex-col items-center">
                        <Lock className="h-10 w-10 text-red-500 mb-2" />
                        <CardTitle className="text-red-800 dark:text-red-400">Access Restricted</CardTitle>
                        <CardDescription>
                            Your role does not have permission to access this category checklist.
                        </CardDescription>
                    </CardHeader>
                    <CardContent className="text-center space-y-4">
                        <p className="text-xs text-muted-foreground leading-relaxed">
                            Only authorized roles can view or place orders for this category.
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
                pageTitle=""
                pageDescription=""
            >
                <div className="flex flex-col gap-6 w-full max-w-4xl mx-auto">
                    {/* Back button above content */}
                    <Button
                        variant="ghost"
                        size="sm"
                        asChild
                        className="flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted/30 w-10 h-10 rounded-full transition-colors self-start"
                    >
                        <Link href={backHref}>
                            <MoveLeft size={28} strokeWidth={2.5} />
                        </Link>
                    </Button>

                    {/* Centered Page Header */}
                    <div className="text-center space-y-1 mb-2">
                        <h1 className="text-3xl font-black text-black tracking-tight">
                            Order Checklist Completed: {catName}
                        </h1>
                        <p className="text-sm text-muted-foreground font-semibold">
                            This ordering checklist is fully checked and completed.
                        </p>
                    </div>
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

                            {/* Order Reference Number */}
                            {orderReference && (
                                <div className="max-w-md mx-auto p-3 rounded-xl border border-emerald-100 bg-emerald-50/20 text-center mt-2">
                                    <span className="text-[10px] font-bold text-emerald-800 uppercase tracking-wider block">Order Reference / PO Number</span>
                                    <span className="text-base font-extrabold text-black mt-0.5 block">{orderReference}</span>
                                </div>
                            )}

                            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-4 border-t border-dashed">
                                {supplierPortalUrl && (
                                    <Button asChild variant="outline" size="sm" className="rounded-xl font-semibold text-brand border-brand hover:bg-brand/5 h-10 px-4">
                                        <a href={supplierPortalUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1.5">
                                            <FileText className="h-4 w-4" /> Open Category Portal
                                        </a>
                                    </Button>
                                )}
                                <Button
                                    onClick={() => {
                                        setIsFinalized(false);
                                        if (typeof window !== "undefined") {
                                            localStorage.removeItem(`order-finalized-${categoryId}-${queryDate}`);
                                            localStorage.removeItem(`order-reference-${categoryId}-${queryDate}`);
                                        }
                                        setOrderReference("");
                                        setForceShowCards(true);
                                    }}
                                    variant="default"
                                    size="sm"
                                    className="rounded-xl font-semibold h-10 px-4 flex items-center gap-1.5"
                                >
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
                                                    <span className="text-xs font-bold text-black">{task.item?.product_name}</span>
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
                                                    <span className="text-xs font-bold text-black">{task.item?.product_name}</span>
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
                </div>
            </DashboardLayout>
        );
    }

    if (showFinalizeReviewView) {
        const orderedItems = categoryTasks.filter((t: any) => t.order_status === "ordered");
        const issueItems = categoryTasks.filter((t: any) => t.order_status === "issue");
        const notRequiredItems = categoryTasks.filter((t: any) => t.order_status === "not_required");

        return (
            <DashboardLayout
                role={(authUser?.role as any) || "employee"}
                pageTitle=""
                pageDescription=""
            >
                <div className="flex flex-col gap-6 w-full max-w-4xl mx-auto animate-in fade-in zoom-in-95">
                    {/* Centered Page Header */}
                    <div className="text-center space-y-1 mb-8 pt-4">
                        <h1 className="text-3xl font-black text-black tracking-tight">
                            Review & Finalize Order: {catName}
                        </h1>
                        <p className="text-sm text-muted-foreground font-semibold">
                            Review your stock checks and ordered quantities before final submission.
                        </p>
                    </div>

                    {/* Overstock Warning banner */}
                    {overstockedTasks.length > 0 && (
                        <Card className="border border-amber-200 bg-amber-50/20 dark:border-amber-900/30 rounded-2xl shadow-sm overflow-hidden animate-in fade-in duration-300">
                            <CardHeader className="pb-3 flex flex-row items-center gap-3.5 p-5">
                                <div className="p-2 rounded-xl bg-amber-500 text-white shrink-0 shadow-lg shadow-amber-500/10">
                                    <AlertTriangle className="h-5 w-5" />
                                </div>
                                <div className="space-y-0.5">
                                    <CardTitle className="text-sm font-bold text-amber-800 dark:text-amber-400">Overstock Limit Exceeded</CardTitle>
                                    <CardDescription className="text-xs text-amber-700/80 dark:text-amber-400/80">
                                        The following items exceed their configured maximum stock capacity. Please double check counts before finalizing.
                                    </CardDescription>
                                </div>
                            </CardHeader>
                            <CardContent className="px-5 pb-5 pt-0 pl-16">
                                <div className="text-xs font-semibold text-amber-700/90 dark:text-amber-400/90 space-y-1.5 max-h-[120px] overflow-y-auto pr-1">
                                    {overstockedTasks.map((t: any) => (
                                        <div key={t.order_task_id} className="flex justify-between items-center py-0.5 border-b border-amber-100/50 dark:border-amber-900/10 last:border-b-0">
                                            <span>{t.item?.product_name}</span>
                                            <span>
                                                Count: <strong className="text-amber-900 dark:text-amber-300">{t.current_stock_qty}</strong> / Max: {t.item.max_stock_qty}
                                            </span>
                                        </div>
                                    ))}
                                </div>
                            </CardContent>
                        </Card>
                    )}
                    {/* Status overview cards */}
                    <div className="grid grid-cols-3 gap-4">
                        <Card className="border border-green-100 bg-green-50/5 shadow-sm rounded-2xl">
                            <CardContent className="p-4 text-center">
                                <div className="text-2xl font-black text-green-700">{orderedItems.length}</div>
                                <div className="text-[10px] font-bold text-green-600 uppercase tracking-wide">To Order</div>
                            </CardContent>
                        </Card>
                        <Card className="border border-red-100 bg-red-50/5 shadow-sm rounded-2xl">
                            <CardContent className="p-4 text-center">
                                <div className="text-2xl font-black text-red-700">{issueItems.length}</div>
                                <div className="text-[10px] font-bold text-red-600 uppercase tracking-wide">Issues</div>
                            </CardContent>
                        </Card>
                        <Card className="border border-slate-100 shadow-sm rounded-2xl">
                            <CardContent className="p-4 text-center">
                                <div className="text-2xl font-black text-slate-600">{notRequiredItems.length}</div>
                                <div className="text-[10px] font-bold text-slate-500 uppercase tracking-wide">Not Needed</div>
                            </CardContent>
                        </Card>
                    </div>

                    {/* Order-level Reference Number */}
                    <Card className="border border-slate-150 shadow-sm rounded-2xl p-5 bg-white">
                        <div className="space-y-1.5 max-w-md">
                            <label htmlFor="order-reference-input" className="text-xs font-bold text-slate-700 uppercase tracking-wide">
                                Order Reference / PO Number (Optional)
                            </label>
                            <input
                                id="order-reference-input"
                                type="text"
                                value={orderReference}
                                onChange={(e) => setOrderReference(e.target.value)}
                                placeholder="e.g. PO-998822"
                                className="w-full text-xs h-9 border border-slate-200 rounded-lg px-3 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 bg-background font-medium"
                            />
                        </div>
                    </Card>

                    {/* Table View */}
                    {categoryTasks.some((t: any) => t.order_status === "ordered" || t.order_status === "issue") ? (
                        <Card className="border border-slate-150 shadow-md rounded-2xl overflow-hidden">
                            <div className="overflow-auto max-h-[400px]">
                                <table className="w-full border-collapse text-left text-xs">
                                    <thead>
                                        <tr className="bg-slate-50 border-b border-slate-100 text-slate-600 font-bold uppercase tracking-wider sticky top-0 z-10">
                                            <th className="p-4 text-[10px] bg-slate-50">Product Name</th>
                                            <th className="p-4 text-[10px] text-center bg-slate-50">Unit</th>
                                            <th className="p-4 text-[10px] text-center bg-slate-50">Stock Count</th>
                                            <th className="p-4 text-[10px] text-center bg-slate-50">Ordered Qty</th>
                                            <th className="p-4 text-[10px] text-center bg-slate-50">Status</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-100">
                                        {categoryTasks
                                            .filter((t: any) => t.order_status === "ordered" || t.order_status === "issue")
                                            .map((task: any) => {
                                                const finalQ = task.final_qty !== null ? task.final_qty : task.suggested_qty;
                                                const isIssue = task.order_status === "issue";

                                                return (
                                                    <tr key={task.order_task_id} className={`hover:bg-slate-50/55 transition-colors ${isIssue ? "bg-red-50/10" : ""}`}>
                                                        {/* Product Column - pure black text */}
                                                        <td className="p-4 font-bold text-black">
                                                            <div className="flex flex-col">
                                                                <div className="flex items-center gap-1.5">
                                                                    <span>{task.item?.product_name}</span>
                                                                    {task.item?.product_code && (
                                                                        <span className="text-[9px] text-muted-foreground font-semibold font-mono">
                                                                            {task.item.product_code}
                                                                        </span>
                                                                    )}
                                                                </div>
                                                                {isIssue && task.comment_reason && (
                                                                    <span className="text-[10px] text-red-600 font-semibold italic mt-1 bg-red-50/50 p-1.5 rounded border border-red-100/20 max-w-md">
                                                                        Issue Reason: "{task.comment_reason}"
                                                                    </span>
                                                                )}
                                                            </div>
                                                        </td>

                                                        {/* Unit Column */}
                                                        <td className="p-4 text-center text-slate-600 font-semibold">
                                                            {task.item?.unit}
                                                        </td>

                                                        {/* Stock Count Column */}
                                                        <td className="p-4 text-center text-slate-600 font-semibold">
                                                            {task.current_stock_qty !== null ? (
                                                                <div className="flex flex-col items-center justify-center">
                                                                    <span>{task.current_stock_qty}</span>
                                                                    {task.item?.max_stock_qty !== null && task.current_stock_qty > task.item.max_stock_qty && (
                                                                        <span className="text-[9px] text-amber-600 font-bold flex items-center gap-0.5 mt-0.5" title="Overstock Limit Exceeded">
                                                                            <AlertTriangle className="h-3 w-3 inline text-amber-500" /> Over Max ({task.item.max_stock_qty})
                                                                        </span>
                                                                    )}
                                                                </div>
                                                            ) : (
                                                                <span className="text-slate-400 font-medium">—</span>
                                                            )}
                                                        </td>

                                                        {/* Ordered Quantity Column */}
                                                        <td className="p-4 text-center">
                                                            {isIssue ? (
                                                                <span className="text-slate-400 font-medium">—</span>
                                                            ) : finalQ !== null ? (
                                                                <span className="text-green-700 font-extrabold text-sm">{finalQ}</span>
                                                            ) : (
                                                                <span className="text-slate-400 font-medium">—</span>
                                                            )}
                                                        </td>

                                                        {/* Status Badge Column */}
                                                        <td className="p-4 text-center">
                                                            {isIssue ? (
                                                                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[9px] font-bold bg-red-100 text-red-700 uppercase tracking-wide">
                                                                    Issue
                                                                </span>
                                                            ) : (
                                                                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[9px] font-bold bg-green-100 text-green-700 uppercase tracking-wide">
                                                                    Ordered
                                                                </span>
                                                            )}
                                                        </td>
                                                    </tr>
                                                );
                                            })}
                                    </tbody>
                                </table>
                            </div>
                        </Card>
                    ) : (
                        <Card className="border border-slate-150 border-dashed shadow-sm rounded-2xl p-8 text-center bg-slate-50/10">
                            <p className="text-sm font-semibold text-muted-foreground">
                                No items to order or flag. All items resolved as Not Required.
                            </p>
                        </Card>
                    )}

                    {/* Bottom Actions Row */}
                    <div className="flex items-center justify-between gap-4 pt-4 border-t border-dashed">
                        <Button
                            variant="outline"
                            onClick={() => setIsReviewingFinalize(false)}
                            className="rounded-xl font-bold h-11 px-5 flex items-center gap-1.5"
                        >
                            <MoveLeft className="h-4 w-4" /> Go Back & Edit
                        </Button>

                        <Button
                            onClick={() => {
                                if (overstockedTasks.length > 0) {
                                    setIsOverstockConfirmOpen(true);
                                } else {
                                    handleCompleteFinalize();
                                }
                            }}
                            className="rounded-xl font-bold h-11 px-6 bg-emerald-600 hover:bg-emerald-700 text-white border-none flex items-center gap-1.5 shadow-md"
                        >
                            <Check className="h-4 w-4" /> Confirm & Finalize Order
                        </Button>
                    </div>
                </div>
            </DashboardLayout>
        );
    }

    return (
        <DashboardLayout
            role={(authUser?.role as any) || "employee"}
            pageTitle=""
            pageDescription=""
        >
            <div className="flex-1 min-h-0 flex flex-col gap-4 w-full">
                <Button
                    variant="ghost"
                    size="sm"
                    asChild
                    className="flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted/30 w-10 h-10 rounded-full transition-colors self-start"
                >
                    <Link href={backHref}>
                        <MoveLeft size={28} strokeWidth={2.5} />
                    </Link>
                </Button>

                {/* Page Title & Description */}
                <div className="mb-2">
                    <h1 className="text-2xl font-bold tracking-tight text-[hsl(var(--foreground))]">
                        Order Checklist: {catName}
                    </h1>
                    {pageDescription && (
                        <p className="text-[hsl(var(--muted-foreground))] mt-1">{pageDescription}</p>
                    )}
                </div>
                {authUser?.role === "employee" && hasOrderingResponsibility && !isClockedIn && (
                    <div className="flex items-center gap-3 rounded-xl border border-[hsl(var(--danger))]/20 bg-[hsl(var(--danger-light))]/10 p-4 text-[hsl(var(--danger))]">
                        <AlertTriangle className="shrink-0" size={18} />
                        <p className="text-xs font-semibold">
                            Checklist Locked: You must clock in to edit stock counts or mark items as ordered.
                        </p>
                    </div>
                )}
                {/* Search, Action, Filter, Sort Controls */}
                {!isLoading && categoryTasks.length > 0 && (
                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 bg-transparent p-0">
                        {/* Search Input on the Left */}
                        <div className="relative flex-1 max-w-md">
                            <span className="absolute left-3 top-2.5 text-muted-foreground">
                                <Search className="h-4 w-4" />
                            </span>
                            <input
                                type="text"
                                value={searchQuery}
                                onChange={(e) => setSearchQuery(e.target.value)}
                                placeholder="Search products by name or code..."
                                className="w-full text-xs h-9 pl-9 pr-3 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-[hsl(var(--brand))]/20 bg-[hsl(var(--background))] font-semibold"
                            />
                        </div>

                        {/* Actions & Filters on the Right */}
                        <div className="flex flex-wrap items-center gap-2">
                            {supplierPortalUrl && (
                                <Button
                                    asChild
                                    variant="outline"
                                    size="sm"
                                    className="h-9 px-3 rounded-xl font-semibold text-brand border-brand hover:bg-brand/5 text-xs"
                                >
                                    <a href={supplierPortalUrl} target="_blank" rel="noopener noreferrer">
                                        Open Category Portal
                                    </a>
                                </Button>
                            )}

                            {!isCategoryCompleted ? (
                                <Button
                                    onClick={handleBulkMarkOrdered}
                                    disabled={bulkUpdateMutation.isPending || !isClockedIn}
                                    className="h-9 px-3 rounded-xl font-semibold gap-1.5 text-xs"
                                >
                                    <ClipboardCheck className="h-4.5 w-4.5" />
                                    Bulk Mark Checked as Ordered
                                </Button>
                            ) : (
                                <Button
                                    onClick={() => setIsReviewingFinalize(true)}
                                    disabled={!isClockedIn}
                                    className="h-9 px-3 rounded-xl font-bold gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white border-none shadow-sm text-xs"
                                >
                                    <Check className="h-4.5 w-4.5" />
                                    Review & Finalize Order
                                </Button>
                            )}

                            {/* Priority Toggle Icon Button */}
                            <Button
                                variant={priorityOnly ? "default" : "outline"}
                                size="sm"
                                onClick={() => setPriorityOnly(!priorityOnly)}
                                className={`h-9 px-3 rounded-xl gap-1.5 font-bold text-xs ${priorityOnly
                                    ? "bg-amber-500 hover:bg-amber-600 text-white border-none"
                                    : "text-slate-600 hover:text-slate-800"
                                    }`}
                                title="Show Priority Only"
                            >
                                <Star className={`h-4 w-4 ${priorityOnly ? "fill-white" : ""}`} />
                                <span>Priority Only</span>
                            </Button>

                            {/* Sort Dropdown Selector */}
                            <div className="relative flex items-center">
                                <span className="absolute left-2.5 text-slate-500 z-10 pointer-events-none">
                                    <SlidersHorizontal className="h-3.5 w-3.5" />
                                </span>
                                <select
                                    value={sortBy}
                                    onChange={(e) => setSortBy(e.target.value)}
                                    className="text-xs h-9 pl-8 pr-8 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-[hsl(var(--brand))]/20 bg-[hsl(var(--background))] font-bold text-slate-600 cursor-pointer appearance-none min-w-[135px]"
                                >
                                    <option value="default">Default Sort</option>
                                    <option value="priority">★ Priority First</option>
                                    <option value="name_asc">Name (A-Z)</option>
                                    <option value="name_desc">Name (Z-A)</option>
                                    <option value="stock_status">Out First</option>
                                    <option value="order_status">Pending First</option>
                                </select>
                                <span className="absolute right-2.5 text-slate-400 pointer-events-none text-[8px] font-bold">
                                    ▼
                                </span>
                            </div>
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
                    <>
                        {/* Desktop Table View */}
                        <Card className="hidden md:block border border-slate-150 shadow-md rounded-2xl overflow-hidden flex-1 min-h-0">
                            <div className="overflow-auto h-full">
                                <table className="w-full border-collapse text-left text-xs">
                                    <thead>
                                        <tr className="bg-slate-50 border-b border-slate-100 text-slate-600 font-bold uppercase tracking-wider sticky top-0 z-10">
                                            <th className="p-3 bg-slate-50">Product Name</th>
                                            <th className="p-3 bg-slate-50 text-center">Unit</th>
                                            <th className="p-3 bg-slate-50">Stock Count</th>
                                            <th className="p-3 bg-slate-50 text-center">Suggested</th>
                                            <th className="p-3 bg-slate-50">Order Qty</th>
                                            <th className="p-3 bg-slate-50">Status</th>
                                            <th className="p-3 bg-slate-50 text-center">Actions</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-100">
                                        {filteredAndSortedTasks.map((task) => (
                                            <ProductOrderRow
                                                key={task.order_task_id}
                                                item={task.item}
                                                task={task}
                                                onUpdateTask={(updates) => handleUpdateTask(task.order_task_id, updates)}
                                                isUpdating={updateTaskMutation.isPending && updateTaskMutation.variables?.taskId === task.order_task_id}
                                                disabled={!isClockedIn}
                                                onDeleteTask={isManagerOrOwner ? () => setTaskToDeleteId(task.order_task_id) : undefined}
                                            />
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </Card>

                        {/* Mobile Card-Based List View */}
                        <div className="md:hidden flex-1 min-h-0 overflow-y-auto space-y-4 pb-6">
                            {filteredAndSortedTasks.map((task) => (
                                <ProductOrderCard
                                    key={task.order_task_id}
                                    item={task.item}
                                    task={task}
                                    onUpdateTask={(updates) => handleUpdateTask(task.order_task_id, updates)}
                                    onCompleted={handleTaskCompleted}
                                    isUpdating={updateTaskMutation.isPending && updateTaskMutation.variables?.taskId === task.order_task_id}
                                    disabled={!isClockedIn}
                                    onDeleteTask={isManagerOrOwner ? () => setTaskToDeleteId(task.order_task_id) : undefined}
                                />
                            ))}
                        </div>
                    </>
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

            {/* Overstock Warning Confirmation Dialog */}
            <Dialog open={isOverstockConfirmOpen} onOpenChange={setIsOverstockConfirmOpen}>
                <DialogContent className="max-w-md">
                    <DialogHeader className="mb-4">
                        <DialogTitle className="text-xl font-bold text-[hsl(var(--foreground))] flex items-center gap-2">
                            <AlertTriangle className="text-amber-500 h-5 w-5" /> Proceed with Overstock?
                        </DialogTitle>
                        <DialogDescription className="text-sm text-muted-foreground mt-2 leading-relaxed">
                            You have <strong className="text-amber-600 font-bold">{overstockedTasks.length} product(s)</strong> that exceed their maximum configured stock limits. Are you sure you want to finalize this order anyway?
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 mt-6">
                        <Button variant="outline" onClick={() => setIsOverstockConfirmOpen(false)} className="rounded-xl font-semibold">
                            Cancel & Review
                        </Button>
                        <Button
                            className="rounded-xl font-bold bg-amber-500 hover:bg-amber-600 text-white border-none"
                            onClick={handleCompleteFinalize}
                        >
                            Yes, Finalize Order
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </DashboardLayout>
    );
}
