"use client";

import React, { useState } from "react";
import { DashboardLayout } from "@/components/layout";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiGet, apiPost, apiDelete } from "@/lib/api-client";
import { toast } from "sonner";
import Link from "next/link";
import {
    ClipboardList,
    Layers,
    Truck,
    Upload,
    BarChart3,
    Plus,
    CheckCircle2,
    Clock,
    AlertCircle,
    ArrowRight,
    Loader2,
    Trash2,
    CalendarCheck,
    CalendarX,
    Zap,
    AlertTriangle,
    X,
    Info,
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { useAuth } from "@/hooks/use-auth";
import { Badge } from "@/components/ui/badge";

export default function OrderGuideDashboard() {
    const { user } = useAuth();
    const basePath = user?.role === "owner" ? "/owner/order-guide" : "/manager/order-guide";
    const queryClient = useQueryClient();
    const todayStr = new Date().toISOString().split("T")[0];

    const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
    const [forceCategory, setForceCategory] = useState<{ id: string; name: string } | null>(null);
    const [generationResult, setGenerationResult] = useState<{
        created: number;
        skipped: number;
        templateCreated: boolean;
        templateName: string | null;
        shiftsAssigned: number;
    } | null>(null);

    // Fetch stats & details
    const { data: categories = [], isLoading: catsLoading } = useQuery({
        queryKey: ["order-categories"],
        queryFn: () => apiGet<any[]>("/order-categories"),
    });

    const { data: suppliers = [], isLoading: supsLoading } = useQuery({
        queryKey: ["order-suppliers"],
        queryFn: () => apiGet<any[]>("/order-suppliers"),
    });

    const { data: ordersData, isLoading: ordersLoading } = useQuery({
        queryKey: ["daily-orders", todayStr],
        queryFn: () => apiGet<any>(`/daily-orders?date=${todayStr}`),
    });

    // Fetch today's category schedule (Gap 2)
    const { data: scheduleData = [], isLoading: scheduleLoading } = useQuery<any[]>({
        queryKey: ["order-category-schedule", todayStr],
        queryFn: () => apiGet(`/order-categories/schedule?date=${todayStr}`),
    });

    const scheduledCategories = scheduleData.filter((c) => c.scheduled_today);
    const skippedCategories = scheduleData.filter((c) => !c.scheduled_today);
    const pendingForceCategories = skippedCategories.filter((c) => !c.force_ordered);
    const forceOrderedCategories = skippedCategories.filter((c) => c.force_ordered);

    const dailyOrders: any[] = ordersData?.tasks || [];

    // Mutation to generate today's order tasks
    const generateTasksMutation = useMutation({
        mutationFn: (forceCategoryIds?: string[]) =>
            apiPost("/daily-orders", { date: todayStr, force_category_ids: forceCategoryIds ?? [] }),
        onSuccess: (data: any) => {
            const created = data?.created ?? 0;
            const skipped = data?.skipped ?? 0;

            // Store result for confirmation callout (Gap 1)
            setGenerationResult({
                created,
                skipped,
                templateCreated: data?.templateCreated ?? false,
                templateName: data?.templateName ?? null,
                shiftsAssigned: data?.shiftsAssigned ?? 0,
            });

            if (created === 0) {
                if (skipped > 0) {
                    toast.info("All ordering tasks for today have already been generated.");
                } else {
                    toast.info("No tasks generated: Your active categories do not contain any active products scheduled to order today.");
                }
            } else {
                toast.success(`Successfully generated ${created} ordering task(s) for today!`);
            }
            queryClient.invalidateQueries({ queryKey: ["daily-orders"] });
            queryClient.invalidateQueries({ queryKey: ["order-category-schedule"] });
        },
        onError: (err: any) => {
            toast.error(err.message || "Failed to generate ordering tasks");
        },
    });

    // Force override mutation (Gap 3)
    const forceGenerateMutation = useMutation({
        mutationFn: (categoryId: string) =>
            apiPost("/daily-orders", { date: todayStr, force_category_ids: [categoryId] }),
        onSuccess: (data: any) => {
            const created = data?.created ?? 0;
            toast.success(
                created > 0
                    ? `Force-generated ${created} task(s) for "${forceCategory?.name}".`
                    : `Tasks for "${forceCategory?.name}" already existed.`
            );
            setForceCategory(null);
            queryClient.invalidateQueries({ queryKey: ["daily-orders"] });
            queryClient.invalidateQueries({ queryKey: ["order-category-schedule"] });
        },
        onError: (err: any) => {
            toast.error(err.message || "Failed to force-generate tasks");
        },
    });

    // Mutation to delete today's generated checklist tasks
    const deleteTodayTasksMutation = useMutation({
        mutationFn: () => apiDelete(`/daily-orders?date=${todayStr}`),
        onSuccess: () => {
            toast.success("Successfully deleted today's generated ordering tasks.");
            setGenerationResult(null);
            queryClient.invalidateQueries({ queryKey: ["daily-orders"] });
            queryClient.invalidateQueries({ queryKey: ["order-category-schedule"] });
        },
        onError: (err: any) => {
            toast.error(err.message || "Failed to delete today's ordering tasks");
        },
    });

    const isLoading = catsLoading || supsLoading || ordersLoading;

    // Calculate daily order stats
    const totalItems = dailyOrders.length;
    const completedItems = dailyOrders.filter(
        (t) => t.order_status !== "pending" && (t.order_status !== "issue" || t.comment_reason)
    ).length;
    const issueItems = dailyOrders.filter((t) => t.order_status === "issue").length;
    const pendingItems = totalItems - completedItems;

    const completionPercent = totalItems > 0 ? Math.round((completedItems / totalItems) * 100) : 0;

    const statsCards = [
        {
            title: "Order Categories",
            value: categories.length,
            description: "Active product groups",
            icon: Layers,
            color: "text-blue-500 bg-blue-50 dark:bg-blue-950/20",
            href: `${basePath}/categories`,
        },
        {
            title: "Active Suppliers",
            value: suppliers.filter((s) => s.is_active).length,
            description: "Registered delivery partners",
            icon: Truck,
            color: "text-indigo-500 bg-indigo-50 dark:bg-indigo-950/20",
            href: `${basePath}/suppliers`,
        },
        {
            title: "Checklist Items",
            value: totalItems,
            description: `${pendingItems} pending checks`,
            icon: ClipboardList,
            color: "text-amber-500 bg-amber-50 dark:bg-amber-950/20",
            href: user?.role === "owner" ? "/owner/orders" : "/manager/orders",
        },
    ];

    const quickLinks = [
        {
            title: "Manage Categories & Items",
            description: "Create or modify categories and list product catalogs, min/max limits.",
            href: `${basePath}/categories`,
            icon: Layers,
            actionText: "Go to Categories",
        },
        {
            title: "Manage Suppliers",
            description: "Add or edit supplier contact info, cutoff times, and order methods.",
            href: `${basePath}/suppliers`,
            icon: Truck,
            actionText: "Go to Suppliers",
        },
        {
            title: "Import Spreadsheet",
            description: "Bulk import or update categories and items using Excel sheets or Google Sheets.",
            href: `${basePath}/import`,
            icon: Upload,
            actionText: "Import Data",
        },
        {
            title: "Order Reports",
            description: "View historical order completions, issues, and delivery compliance logs.",
            href: `${basePath}/reports`,
            icon: BarChart3,
            actionText: "View Reports",
        },
    ];

    return (
        <DashboardLayout
            role={user?.role === "owner" ? "owner" : "manager"}
            pageTitle="Product Order Guide"
            pageDescription="Setup product catalogs, track stock counts, and monitor daily supplier ordering checklists."
        >
            <div className="space-y-8">
                <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                    {statsCards.map((card, idx) => {
                        const Icon = card.icon;
                        return (
                            <motion.div
                                key={card.title}
                                initial={{ opacity: 0, y: 15 }}
                                animate={{ opacity: 1, y: 0 }}
                                transition={{ duration: 0.3, delay: idx * 0.08 }}
                            >
                                <Link href={card.href} className="block group">
                                    <Card className="hover:shadow-md hover:border-brand/40 group-hover:border-brand/40 transition-all cursor-pointer">
                                        <CardContent className="p-6 flex items-center justify-between">
                                            <div className="space-y-1">
                                                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                                                    {card.title}
                                                </p>
                                                <p className="text-3xl font-extrabold text-foreground">{isLoading ? "..." : card.value}</p>
                                                <p className="text-xs text-muted-foreground font-medium">{card.description}</p>
                                            </div>
                                            <div className={`p-4 rounded-xl ${card.color}`}>
                                                <Icon className="h-6 w-6" />
                                            </div>
                                        </CardContent>
                                        <div className="px-6 py-3 border-t bg-muted/10 flex justify-between items-center text-xs font-semibold text-brand group-hover:bg-muted/20 group-hover:text-brand-hover transition-colors">
                                            <span className="flex items-center gap-1">
                                                View Details <ArrowRight className="h-3 w-3 group-hover:translate-x-0.5 transition-transform" />
                                            </span>
                                        </div>
                                    </Card>
                                </Link>
                            </motion.div>
                        );
                    })}
                </div>

                {/* ── Gap 1: Post-Generation Confirmation Callout ─────────────────── */}
                <AnimatePresence>
                    {generationResult && generationResult.created > 0 && (
                        <motion.div
                            initial={{ opacity: 0, y: -8 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, y: -8 }}
                            transition={{ duration: 0.25 }}
                        >
                            <div className="relative flex gap-4 items-start p-4 rounded-xl border border-green-200 dark:border-green-900/40 bg-green-50/60 dark:bg-green-950/10">
                                <CheckCircle2 className="h-5 w-5 text-green-600 dark:text-green-400 mt-0.5 shrink-0" />
                                <div className="flex-1 space-y-1">
                                    <p className="font-bold text-sm text-green-800 dark:text-green-300">
                                        {generationResult.created} task(s) generated for today
                                    </p>
                                    <div className="flex flex-wrap gap-2 mt-1.5">
                                        {generationResult.templateCreated && generationResult.templateName && (
                                            <Badge variant="outline" className="text-[11px] border-green-300 text-green-700 dark:text-green-400 bg-white/60 dark:bg-green-950/20 gap-1">
                                                <ClipboardList className="h-3 w-3" />
                                                Template created: {generationResult.templateName}
                                            </Badge>
                                        )}
                                        {!generationResult.templateCreated && generationResult.templateName && (
                                            <Badge variant="outline" className="text-[11px] border-blue-300 text-blue-700 dark:text-blue-400 bg-white/60 dark:bg-blue-950/20 gap-1">
                                                <Info className="h-3 w-3" />
                                                Existing template used: {generationResult.templateName}
                                            </Badge>
                                        )}
                                        {generationResult.shiftsAssigned > 0 && (
                                            <Badge variant="outline" className="text-[11px] border-indigo-300 text-indigo-700 dark:text-indigo-400 bg-white/60 dark:bg-indigo-950/20 gap-1">
                                                <CalendarCheck className="h-3 w-3" />
                                                Assigned to {generationResult.shiftsAssigned} shift(s)
                                            </Badge>
                                        )}
                                    </div>
                                </div>
                                <button
                                    onClick={() => setGenerationResult(null)}
                                    className="text-green-600/60 hover:text-green-700 transition-colors"
                                    aria-label="Dismiss"
                                >
                                    <X className="h-4 w-4" />
                                </button>
                            </div>
                        </motion.div>
                    )}
                </AnimatePresence>

                {/* Today's Order Checklist Status */}
                <Card className="border border-[hsl(var(--border))]">
                    <CardHeader className="flex flex-col sm:flex-row justify-between sm:items-center gap-4">
                        <div>
                            <CardTitle className="flex items-center gap-2">
                                <Clock className="h-5 w-5 text-brand" /> Today's Ordering Status
                            </CardTitle>
                            <CardDescription>
                                Monitor stocktaking and order placement progression for today ({todayStr}).
                            </CardDescription>
                        </div>

                        {!isLoading && (
                            <div className="flex flex-col sm:flex-row gap-2 w-full sm:w-auto">
                                <Button
                                    onClick={() => generateTasksMutation.mutate(undefined)}
                                    loading={generateTasksMutation.isPending}
                                    className="w-full sm:w-auto font-semibold"
                                    variant={totalItems > 0 ? "outline" : "default"}
                                >
                                    <Plus className="mr-2 h-4 w-4" /> {totalItems > 0 ? "Update Today's Checklist" : "Generate Ordering Tasks"}
                                </Button>
                                {totalItems > 0 && (
                                    <Button
                                        onClick={() => setIsDeleteDialogOpen(true)}
                                        loading={deleteTodayTasksMutation.isPending}
                                        className="w-full sm:w-auto font-semibold text-red-600 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-950/20 border-red-200 dark:border-red-900/30"
                                        variant="outline"
                                    >
                                        <Trash2 className="mr-2 h-4 w-4" /> Delete Today's Checklist
                                    </Button>
                                )}
                            </div>
                        )}
                    </CardHeader>

                    <CardContent className="p-6 pt-0">
                        {isLoading ? (
                            <div className="flex justify-center py-8">
                                <Loader2 className="h-8 w-8 animate-spin text-brand" />
                            </div>
                        ) : totalItems === 0 ? (
                            <div className="text-center py-10 space-y-3 rounded-xl border-2 border-dashed bg-muted/10">
                                <ClipboardList className="h-10 w-10 text-muted-foreground mx-auto" />
                                <div className="space-y-1">
                                    <h4 className="font-bold text-foreground">No tasks generated for today</h4>
                                    <p className="text-sm text-muted-foreground max-w-sm mx-auto">
                                        Ordering tasks are automatically triggered during staff clock-in or can be manually initialized below.
                                    </p>
                                </div>
                                <Button
                                    onClick={() => generateTasksMutation.mutate(undefined)}
                                    loading={generateTasksMutation.isPending}
                                    variant="outline"
                                    className="mt-2 font-semibold"
                                >
                                    Generate Tasks Now
                                </Button>
                            </div>
                        ) : (
                            <div className="space-y-6">
                                {/* Progress bar */}
                                <div className="space-y-2">
                                    <div className="flex justify-between items-center text-sm font-semibold">
                                        <span className="text-muted-foreground">Checklist Progress</span>
                                        <span className="text-foreground">{completionPercent}% Complete</span>
                                    </div>
                                    <div className="w-full h-3 bg-muted rounded-full overflow-hidden">
                                        <div
                                            className="h-full bg-brand rounded-full transition-all duration-500"
                                            style={{ width: `${completionPercent}%` }}
                                        />
                                    </div>
                                </div>

                                {/* Status indicators */}
                                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                                    <div className="flex items-center gap-3 p-3.5 rounded-xl border bg-green-50/10 dark:bg-green-950/5">
                                        <CheckCircle2 className="h-5 w-5 text-green-500" />
                                        <div>
                                            <p className="text-xs text-muted-foreground font-semibold">Completed Checks</p>
                                            <p className="text-lg font-bold">{completedItems} Items</p>
                                        </div>
                                    </div>

                                    <div className="flex items-center gap-3 p-3.5 rounded-xl border bg-amber-50/10 dark:bg-amber-950/5">
                                        <Clock className="h-5 w-5 text-amber-500" />
                                        <div>
                                            <p className="text-xs text-muted-foreground font-semibold">Pending Checks</p>
                                            <p className="text-lg font-bold">{pendingItems} Items</p>
                                        </div>
                                    </div>

                                    <div className="flex items-center gap-3 p-3.5 rounded-xl border bg-red-50/10 dark:bg-red-950/5">
                                        <AlertCircle className="h-5 w-5 text-red-500" />
                                        <div>
                                            <p className="text-xs text-muted-foreground font-semibold">Reported Issues</p>
                                            <p className="text-lg font-bold">{issueItems} Items</p>
                                        </div>
                                    </div>
                                </div>

                                <div className="flex justify-end pt-2">
                                    <Button asChild variant="outline" className="font-semibold text-xs h-8">
                                        <Link href={user?.role === "owner" ? "/owner/orders" : "/manager/orders"}>
                                            Open Today's Checklist <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
                                        </Link>
                                    </Button>
                                </div>
                            </div>
                        )}
                    </CardContent>
                </Card>

                {/* ── Gap 2 & 3: Today's Category Schedule Preview ───────────────── */}
                {!scheduleLoading && scheduleData.length > 0 && (
                    <Card className="border border-[hsl(var(--border))]">
                        <CardHeader>
                            <CardTitle className="flex items-center gap-2 text-base">
                                <CalendarCheck className="h-5 w-5 text-brand" /> Today's Category Schedule
                            </CardTitle>
                            <CardDescription>
                                {totalItems === 0
                                    ? `Preview of what will be generated — ${scheduledCategories.length} category(ies) scheduled today.`
                                    : `Force-order a skipped category if you need emergency stock today.`
                                }
                            </CardDescription>
                        </CardHeader>
                        <CardContent className="p-6 pt-0 space-y-3">
                            {/* Scheduled — only show as preview when no tasks have been generated */}
                            {totalItems === 0 && scheduledCategories.length > 0 && (
                                <div className="space-y-2">
                                    <p className="text-xs font-bold text-muted-foreground uppercase tracking-wider">
                                        Will Be Included When Generated ({scheduledCategories.length})
                                    </p>
                                    <div className="space-y-1.5">
                                        {scheduledCategories.map((cat) => (
                                            <div
                                                key={cat.category_id}
                                                className="flex items-center justify-between px-3 py-2 rounded-lg border border-green-200 dark:border-green-900/30 bg-green-50/30 dark:bg-green-950/10"
                                            >
                                                <div className="flex items-center gap-2.5">
                                                    <CalendarCheck className="h-4 w-4 text-green-600 dark:text-green-400 shrink-0" />
                                                    <span className="font-semibold text-sm text-foreground">{cat.category_name}</span>
                                                    {cat.supplier?.supplier_name && (
                                                        <span className="text-[11px] text-muted-foreground hidden sm:inline">
                                                            via {cat.supplier.supplier_name}
                                                        </span>
                                                    )}
                                                </div>
                                                <div className="flex items-center gap-2">
                                                    {cat.order_days?.length === 0 && (
                                                        <Badge variant="outline" className="text-[10px] border-green-300 text-green-700 dark:text-green-400">Daily</Badge>
                                                    )}
                                                    <Badge variant="outline" className="text-[10px] text-muted-foreground">
                                                        {cat.item_count} items
                                                    </Badge>
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            )}

                            {/* Skipped / Not Scheduled */}
                            {skippedCategories.length > 0 && (
                                <div className="space-y-2 pt-2">
                                    <p className="text-xs font-bold text-muted-foreground uppercase tracking-wider">
                                        Not Scheduled Today ({pendingForceCategories.length} remaining
                                        {forceOrderedCategories.length > 0 && `, ${forceOrderedCategories.length} force-ordered`})
                                    </p>
                                    <div className="space-y-1.5">
                                        {skippedCategories.map((cat) => (
                                            <div
                                                key={cat.category_id}
                                                className="flex items-center justify-between px-3 py-2 rounded-lg border"
                                                style={cat.force_ordered
                                                    ? { borderColor: '#f59e0b', backgroundColor: 'rgba(251,191,36,0.12)' }
                                                    : { borderColor: '#cbd5e1', backgroundColor: 'rgba(241,245,249,0.7)' }
                                                }
                                            >
                                                <div className="flex items-center gap-2.5">
                                                    {cat.force_ordered ? (
                                                        <Zap className="h-4 w-4 shrink-0" style={{ color: '#d97706' }} />
                                                    ) : (
                                                        <CalendarX className="h-4 w-4 shrink-0" style={{ color: '#64748b' }} />
                                                    )}
                                                    <span
                                                        className="font-semibold text-sm"
                                                        style={{ color: cat.force_ordered ? '#92400e' : '#1e293b' }}
                                                    >
                                                        {cat.category_name}
                                                    </span>
                                                    {cat.order_days?.length > 0 && !cat.force_ordered && (
                                                        <span
                                                            className="hidden sm:inline text-[11px] font-medium"
                                                            style={{ color: '#64748b' }}
                                                        >
                                                            (orders on: {cat.order_days.join(", ")})
                                                        </span>
                                                    )}
                                                </div>
                                                {cat.force_ordered ? (
                                                    <Badge
                                                        variant="outline"
                                                        className="text-[10px] font-bold gap-1"
                                                        style={{ borderColor: '#f59e0b', color: '#78350f', backgroundColor: '#fef3c7' }}
                                                    >
                                                        <CheckCircle2 className="h-3 w-3" /> Force Ordered Today
                                                    </Badge>
                                                ) : (
                                                    <button
                                                        className="inline-flex items-center gap-1 h-7 px-2.5 rounded-md text-[11px] font-bold cursor-pointer"
                                                        style={{ backgroundColor: '#f59e0b', color: '#fff', border: 'none' }}
                                                        onMouseEnter={e => (e.currentTarget.style.backgroundColor = '#d97706')}
                                                        onMouseLeave={e => (e.currentTarget.style.backgroundColor = '#f59e0b')}
                                                        onClick={() => setForceCategory({ id: cat.category_id, name: cat.category_name })}
                                                    >
                                                        <Zap className="h-3 w-3" /> Force Order
                                                    </button>
                                                )}
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            )}
                        </CardContent>
                    </Card>
                )}

                {/* Management Sections Grid */}
                <div className="space-y-4">
                    <h3 className="font-bold text-lg text-foreground">Management Console</h3>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                        {quickLinks.map((link, idx) => {
                            const Icon = link.icon;
                            return (
                                <motion.div
                                    key={link.title}
                                    initial={{ opacity: 0, scale: 0.98 }}
                                    animate={{ opacity: 1, scale: 1 }}
                                    transition={{ duration: 0.25, delay: 0.15 + idx * 0.05 }}
                                >
                                    <Link href={link.href} className="block group h-full">
                                        <Card className="hover:shadow-md hover:border-brand/40 group-hover:border-brand/40 transition-all flex flex-col justify-between h-full cursor-pointer">
                                            <CardHeader className="flex flex-row gap-4 items-start pb-4">
                                                <div className="p-3 bg-brand/5 rounded-xl text-brand shrink-0">
                                                    <Icon className="h-6 w-6" />
                                                </div>
                                                <div className="space-y-1">
                                                    <CardTitle className="text-base font-bold">{link.title}</CardTitle>
                                                    <CardDescription className="leading-relaxed">
                                                        {link.description}
                                                    </CardDescription>
                                                </div>
                                            </CardHeader>
                                            <CardContent className="pt-0 flex justify-end">
                                                <div className="text-xs font-semibold text-brand flex items-center gap-1 group-hover:text-brand-hover transition-colors">
                                                    {link.actionText} <ArrowRight className="h-3.5 w-3.5 group-hover:translate-x-0.5 transition-transform" />
                                                </div>
                                            </CardContent>
                                        </Card>
                                    </Link>
                                </motion.div>
                            );
                        })}
                    </div>
                </div>
            </div>

            {/* Delete Checklist Dialog */}
            <Dialog open={isDeleteDialogOpen} onOpenChange={setIsDeleteDialogOpen}>
                <DialogContent className="max-w-md bg-white border-none shadow-2xl rounded-2xl p-6">
                    <DialogHeader className="mb-4">
                        <DialogTitle className="text-xl font-bold text-[hsl(var(--foreground))]">Delete Today's Checklist?</DialogTitle>
                        <DialogDescription className="text-sm text-muted-foreground mt-2">
                            Are you sure you want to delete today's generated checklist tasks? This will permanently delete today's stock check data and order placements. This action cannot be undone.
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
                                deleteTodayTasksMutation.mutate(undefined, {
                                    onSuccess: () => {
                                        setIsDeleteDialogOpen(false);
                                    }
                                });
                            }}
                            loading={deleteTodayTasksMutation.isPending}
                        >
                            Delete Checklist
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* ── Gap 3: Force Override Warning Dialog ──────────────────────── */}
            <Dialog open={!!forceCategory} onOpenChange={(open) => !open && setForceCategory(null)}>
                <DialogContent className="max-w-md bg-white border-none shadow-2xl rounded-2xl p-6">
                    <DialogHeader className="mb-2">
                        <div className="flex items-center gap-3 mb-3">
                            <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800">
                                <AlertTriangle className="h-5 w-5 text-amber-600 dark:text-amber-400" />
                            </div>
                            <DialogTitle className="text-xl font-bold text-[hsl(var(--foreground))]">
                                Force Order Override
                            </DialogTitle>
                        </div>
                        <DialogDescription asChild>
                            <div className="space-y-3 text-sm">
                                <p style={{ color: '#334155' }}>
                                    You are about to force-generate ordering tasks for{" "}
                                    <strong style={{ color: '#0f172a', fontWeight: 700 }}>"{forceCategory?.name}"</strong>{" "}even though it is{" "}
                                    <strong style={{ color: '#b45309', fontWeight: 700 }}>not scheduled to order today</strong>.
                                </p>
                                <div
                                    className="p-3 rounded-lg text-xs font-semibold leading-relaxed"
                                    style={{ border: '2px solid #f59e0b', backgroundColor: '#fef3c7', color: '#78350f' }}
                                >
                                    ⚠️ This is typically used in emergency re-stock situations. Make sure you have confirmed with your supplier that they can fulfil an unscheduled order.
                                </div>
                            </div>
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 mt-5">
                        <Button variant="outline" onClick={() => setForceCategory(null)} className="rounded-xl font-semibold">
                            Cancel
                        </Button>
                        <Button
                            className="rounded-xl font-semibold bg-amber-600 hover:bg-amber-700 text-white"
                            onClick={() => forceCategory && forceGenerateMutation.mutate(forceCategory.id)}
                            loading={forceGenerateMutation.isPending}
                        >
                            <Zap className="mr-1.5 h-4 w-4" /> Yes, Force Order
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </DashboardLayout>
    );
}
