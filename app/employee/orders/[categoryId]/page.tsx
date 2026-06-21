"use client";

import React, { useState, use } from "react";
import { DashboardLayout } from "@/components/layout";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiGet, apiPatch, apiDelete } from "@/lib/api-client";
import { toast } from "sonner";
import { ArrowLeft, Loader2, ClipboardCheck, Lock, AlertTriangle } from "lucide-react";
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
        queryKey: ["my-attendance"],
        queryFn: () => apiGet("/attendance/me"),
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

        // Before bulk ordering, verify if they all have a stock checked. If not, alert them to enter stock count.
        const unchecked = pendingTasks.filter(t => t.current_stock_qty === null || t.current_stock_qty === undefined);
        if (unchecked.length > 0) {
            toast.error("Please enter current stock counts for all items before marking as Ordered.");
            return;
        }

        const updates = pendingTasks.map(t => ({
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

    const taskToDelete = categoryTasks.find((t) => t.order_task_id === taskToDeleteId);
    const productToDeleteName = taskToDelete?.item?.product_name || "this item";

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
                            You are not assigned to ordering tasks today.
                        </CardDescription>
                    </CardHeader>
                    <CardContent className="text-center space-y-4">
                        <p className="text-xs text-muted-foreground leading-relaxed">
                            Only employees with a rostered shift that has ordering responsibilities are allowed to complete today's orders checklist.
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

                {isLoading ? (
                    <div className="flex justify-center py-12">
                        <Loader2 className="h-8 w-8 animate-spin text-brand" />
                    </div>
                ) : categoryTasks.length === 0 ? (
                    <Card className="text-center py-12">
                        <CardContent>
                            <p className="text-muted-foreground font-semibold">{emptyMessage}</p>
                        </CardContent>
                    </Card>
                ) : (
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                        {categoryTasks.map((task) => (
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
