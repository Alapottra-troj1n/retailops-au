"use client";

import React, { useState, useEffect, useMemo } from "react";
import { DashboardLayout } from "@/components/layout";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiGet, apiPost, apiDelete } from "@/lib/api-client";
import { toast } from "sonner";
import { ClipboardList, Plus, Loader2, RefreshCw, ArrowLeft, MoveLeft, AlertTriangle, Lock, Trash2, Check, AlertCircle, History } from "lucide-react";
import Link from "next/link";
import { ManualOrderDialog } from "@/components/order-guide/manual-order-dialog";
import { CategoryCard } from "@/components/order-guide/CategoryCard";
import { useAuth } from "@/hooks/use-auth";
import { useRouter, useSearchParams } from "next/navigation";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { useRealtimeInvalidator } from "@/hooks/use-realtime-invalidator";
import { getDateInTimezone } from "@/lib/timezone-utils";
import { ordersBasePath } from "@/lib/orders/shift-link";

export default function EmployeeOrdersDashboard() {
    const router = useRouter();
    const searchParams = useSearchParams();
    const queryClient = useQueryClient();
    const { user: authUser, isLoading: isAuthLoading } = useAuth();
    const isManagerOrOwner = authUser && authUser.role === "owner";

    const [isMounted, setIsMounted] = useState(false);
    useEffect(() => {
        setIsMounted(true);
    }, []);

    const todayStr = useMemo(() => {
        if (!isMounted) return "";
        const timezone = authUser?.business?.timezone || "Australia/Sydney";
        return getDateInTimezone(new Date().toISOString(), timezone);
    }, [isMounted, authUser?.business?.timezone]);

    const [categoryToDelete, setCategoryToDelete] = useState<{ id: string; name: string } | null>(null);
    const [isSelectCategoryOpen, setIsSelectCategoryOpen] = useState(false);
    const [selectedCategoryIds, setSelectedCategoryIds] = useState<string[]>([]);
    const [isManualOrderOpen, setIsManualOrderOpen] = useState(false);

    // Filter states
    const [dateFilter, setDateFilter] = useState<string>(() => {
        return searchParams.get("date") || "";
    });
    const targetGenDate = dateFilter || todayStr;
    const [categoryFilter, setCategoryFilter] = useState<string>(() => {
        return searchParams.get("category_id") || "all";
    });
    const [statusFilter, setStatusFilter] = useState<string>("all");

    const getClientDayAbbreviation = (dateStr: string) => {
        const days = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
        const d = new Date(dateStr);
        return days[d.getDay()];
    };

    const handleOpenAddChecklist = () => {
        const dayName = getClientDayAbbreviation(dateFilter || todayStr);
        // Pre-select categories scheduled for today
        const scheduledIds = categoriesList
            .filter((c: any) => {
                const days = c.order_days || [];
                return days.includes("daily") || days.includes(dayName);
            })
            .map((c: any) => c.category_id);

        setSelectedCategoryIds(scheduledIds);
        setIsSelectCategoryOpen(true);
    };

    const realtimeConfigs = useMemo(() => [
        {
            table: 'DailyOrderTask',
            queryKeys: [
                ['daily-orders-list', dateFilter, categoryFilter, statusFilter],
                ['daily-orders-modal-active', targetGenDate]
            ]
        },
        {
            table: 'OrderCategory',
            queryKeys: [
                ['daily-orders-list', dateFilter, categoryFilter, statusFilter],
                ['order-categories-active'],
                ['daily-orders-modal-active', targetGenDate]
            ]
        },
        {
            table: 'Shift',
            queryKeys: [
                ['daily-orders-list', dateFilter, categoryFilter, statusFilter],
                ['daily-orders-modal-active', targetGenDate],
                ['my-attendance', dateFilter]
            ]
        },
        {
            table: 'ShiftChecklistItem',
            queryKeys: [
                ['daily-orders-list', dateFilter, categoryFilter, statusFilter],
                ['daily-orders-modal-active', targetGenDate]
            ]
        }
    ], [dateFilter, categoryFilter, statusFilter, targetGenDate]);

    useRealtimeInvalidator(realtimeConfigs);

    const shiftIdParam = searchParams.get("shift_id") || searchParams.get("shiftId") || "";

    const updateFilters = (newDate: string, newCategory: string, newStatus: string, newShiftId?: string) => {
        const params = new URLSearchParams();
        if (newDate) {
            params.set("date", newDate);
        }
        if (newCategory && newCategory !== "all") {
            params.set("category_id", newCategory);
        }
        const sid = newShiftId !== undefined ? newShiftId : shiftIdParam;
        if (sid) {
            params.set("shift_id", sid);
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
    if (shiftIdParam) queryParams.append("shift_id", shiftIdParam);

    const { data: reportData, isLoading, refetch } = useQuery<any>({
        queryKey: ["daily-orders-list", dateFilter, categoryFilter, statusFilter, shiftIdParam],
        queryFn: () => apiGet(`/daily-orders?${queryParams.toString()}`),
    });

    // Fetch employee clock status
    const attendanceQueryParams = new URLSearchParams();
    attendanceQueryParams.append("date", dateFilter || todayStr);
    if (shiftIdParam) attendanceQueryParams.append("shift_id", shiftIdParam);
    const { data: attendanceData, isLoading: isAttendanceLoading } = useQuery<any>({
        queryKey: ["my-attendance", dateFilter, shiftIdParam],
        queryFn: () => apiGet(`/attendance/me?${attendanceQueryParams.toString()}`),
        enabled: authUser?.role === "employee" || authUser?.role === "manager",
    });
    const isClockedIn = (authUser?.role !== "employee" && authUser?.role !== "manager") ||
        attendanceData?.current_status === "CLOCK_IN" ||
        attendanceData?.current_status === "BREAK_END";

    const hasOrderingResponsibility = (authUser?.role !== "employee" && authUser?.role !== "manager") ||
        attendanceData?.has_ordering_responsibility === true;
    const categoriesGrouped = reportData?.grouped || [];
    const tasks = reportData?.tasks || [];

    React.useEffect(() => {
        if (!isLoading && !isAuthLoading && !isAttendanceLoading && (authUser?.role === "employee" || authUser?.role === "manager") && categoriesGrouped.length === 1) {
            const cat = categoriesGrouped[0];
            const shiftId = searchParams.get("shift_id") || searchParams.get("shiftId");
            const shiftParam = shiftId ? `&shift_id=${shiftId}` : "";
            const dateParam = dateFilter ? `?date=${dateFilter}` : `?date=${todayStr}`;
            // Was manager-or-employee only, so an owner would have been sent to
            // /employee/orders. The role guard above means that cannot happen
            // today, but the two path builders on this page disagreeing is how
            // it would start.
            const basePath = ordersBasePath(authUser?.role);
            const targetPath = `${basePath}/${cat.category_id}${dateParam}${shiftParam}`;
            console.log(`[Orders Dashboard] Auto-redirecting to single category: ${targetPath}`);
            router.replace(targetPath);
        }
    }, [isLoading, isAuthLoading, isAttendanceLoading, categoriesGrouped, dateFilter, searchParams, authUser?.role, router, todayStr]);

    if (isLoading || isAuthLoading || isAttendanceLoading) {
        return (
            <DashboardLayout
                role={(authUser?.role as any) || "employee"}
                pageTitle="Orders"
                pageDescription="Loading today's order…"
            >
                <div className="flex justify-center items-center h-[50vh]">
                    <Loader2 className="h-10 w-10 animate-spin text-[hsl(var(--brand))]" />
                </div>
            </DashboardLayout>
        );
    }

    return (
        <DashboardLayout
            role={(authUser?.role as any) || "employee"}
            /*
              The page says its own name.

              It rendered with an empty title, and DashboardLayout drops the
              whole header block when there is none — so the only name on screen
              was whatever the sidebar happened to call this row. That is how
              "Go to Orders" got reported as landing in Order Management: the
              destination was right and simply never introduced itself.
            */
            pageTitle="Orders"
            pageDescription={
                dateFilter && dateFilter !== todayStr
                    ? `The daily stock order for ${dateFilter}`
                    : "Today's daily stock order"
            }
        >
            <div className="space-y-6">
                <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                        if (shiftIdParam) {
                            const target = authUser?.role === "manager" ? "/manager/shifts" : "/employee/shifts";
                            router.push(target);
                        } else {
                            const target = authUser?.role === "owner"
                                ? "/owner/order-guide"
                                : authUser?.role === "manager"
                                    ? "/manager/dashboard"
                                    : "/employee/dashboard";
                            router.push(target);
                        }
                    }}
                    className="flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted/30 w-10 h-10 rounded-full transition-colors self-start mb-2"
                >
                    <MoveLeft size={28} strokeWidth={2.5} />
                </Button>

                {/* Page Title & Description */}
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-6">
                    <div className="hidden md:block">
                        <h1 className="text-2xl font-bold tracking-tight text-[hsl(var(--foreground))]">
                            {isManagerOrOwner ? "Checklist Items" : "Orders"}
                        </h1>
                        <p className="text-[hsl(var(--muted-foreground))] mt-1">
                            Select a category below to manage and process daily ordering checklists.
                        </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0 flex-wrap">
                        {/* Category filter select styled as a button */}
                        <select
                            value={categoryFilter}
                            onChange={(e) => {
                                const val = e.target.value;
                                setCategoryFilter(val);
                                updateFilters(dateFilter, val, "all");
                            }}
                            className="flex h-9 rounded-xl border border-input bg-background px-3 py-1.5 text-xs font-bold hover:bg-accent hover:text-accent-foreground cursor-pointer focus:outline-none focus:ring-2 focus:ring-brand/20 transition-colors"
                        >
                            <option value="all">All Categories</option>
                            {categoriesList.map((cat: any) => (
                                <option key={cat.category_id} value={cat.category_id}>
                                    {cat.category_name}
                                </option>
                            ))}
                        </select>

                        {/* Rostered staff only: owners already see every category. */}
                        {(authUser?.role === "employee" || authUser?.role === "manager") && (
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={() => setIsManualOrderOpen(true)}
                                className="h-9 rounded-xl text-xs font-bold gap-1.5"
                            >
                                <Plus size={14} /> Manual order
                            </Button>
                        )}
                        {authUser?.role === "employee" && (
                            <Button asChild variant="outline" size="sm" className="h-9 rounded-xl text-xs font-bold gap-1.5">
                                <Link href="/employee/orders/history">
                                    <History size={14} /> My orders
                                </Link>
                            </Button>
                        )}




                    </div>
                </div>

                {(authUser?.role === "employee" || authUser?.role === "manager") && hasOrderingResponsibility && !isClockedIn && (
                    <div className="flex items-center gap-3 rounded-xl border border-[hsl(var(--danger))]/20 bg-[hsl(var(--danger-light))]/10 p-4 text-[hsl(var(--danger))]">
                        <AlertTriangle className="shrink-0" size={18} />
                        <p className="text-xs font-semibold">
                            Checklist Locked: You must clock in to edit stock counts or mark items as ordered.
                        </p>
                    </div>
                )}




                {(authUser?.role === "employee" || authUser?.role === "manager") && !hasOrderingResponsibility ? (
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
                                {(authUser?.role === "employee" || authUser?.role === "manager")
                                    ? "No ordering checklists assigned"
                                    : "No ordering checklists found"}
                            </h4>
                            <p className="text-sm text-muted-foreground max-w-sm mx-auto">
                                {(authUser?.role === "employee" || authUser?.role === "manager")
                                    ? "No active ordering categories are currently assigned to your shift on this date."
                                    : "No active ordering categories have been set up yet. Please define ordering categories in the Order Guide."}
                            </p>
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
                                const shiftId = searchParams.get("shift_id") || searchParams.get("shiftId");
                                const dateParam = dateFilter ? `?date=${dateFilter}` : `?date=${todayStr}`;
                                const shiftParam = shiftId ? `&shift_id=${shiftId}` : "";
                                return `${ordersBasePath(authUser?.role)}/${categoryId}${dateParam}${shiftParam}`;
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
                                    isFinalized={cat.is_finalized}
                                />
                            );
                        })}
                    </div>
                )}
            </div>
            {isManualOrderOpen && <ManualOrderDialog onClose={() => setIsManualOrderOpen(false)} />}
        </DashboardLayout>
    );
}
