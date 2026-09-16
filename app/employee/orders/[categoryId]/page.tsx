"use client";

import React, { useState, useEffect, use, useMemo } from "react";
import { DashboardLayout } from "@/components/layout";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiGet, apiPatch, apiPost, apiUpload } from "@/lib/api-client";
import { compressImage } from "@/lib/image-compress";
import { toast } from "sonner";
import { MoveLeft, Loader2, ClipboardCheck, Lock, AlertTriangle, CheckCircle2, FileText, Check, Search, Star, SlidersHorizontal, ArrowLeft, X, Edit3, Camera, Trash2, Image } from "lucide-react";
import Link from "next/link";
import { useSearchParams, useRouter } from "next/navigation";
import { ProductOrderRow } from "@/components/order-guide/ProductOrderRow";
import { ProductOrderCard } from "@/components/order-guide/ProductOrderCard";
import { OrderingInstructionModal } from "@/components/order-guide/OrderingInstructionModal";
import { OrderGuideItem, DailyOrderTask, OrderSupplier } from "@/types/database";
import { useAuth } from "@/hooks/use-auth";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { useRealtimeInvalidator } from "@/hooks/use-realtime-invalidator";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { getDateInTimezone, formatInTimezone } from "@/lib/timezone-utils";

export default function EmployeeCategoryOrdering({ params }: { params: Promise<{ categoryId: string }> }) {
    const queryClient = useQueryClient();
    const router = useRouter();
    const { user: authUser, isLoading: isAuthLoading } = useAuth();
    const isManagerOrOwner = !!(authUser && authUser.role === "owner");
    const searchParams = useSearchParams();

    // Unwrapping Next.js params using React.use
    const resolvedParams = use(params);
    const categoryId = resolvedParams.categoryId;

    // Local date string in YYYY-MM-DD format (will be populated on mount to avoid SSR timezone hydration mismatches)

    const dateParam = searchParams.get("date");
    const shiftIdParam = searchParams.get("shift_id") || "";
    // Show all generated category task items respecting date query constraint from dashboard
    const queryDate = dateParam || "";

    const backHref = React.useMemo(() => {
        if (shiftIdParam) {
            if (authUser?.role === "manager") return `/manager/shifts`;
            if (authUser?.role === "employee") return `/employee/shifts`;
        }
        if (authUser?.role === "owner") return `/owner/orders`;
        if (authUser?.role === "manager") return `/manager/dashboard`;
        return `/employee/dashboard`;
    }, [authUser?.role, shiftIdParam]);

    // Instruction modal state
    const [selectedInstruction, setSelectedInstruction] = useState<{
        item: OrderGuideItem;
        task: DailyOrderTask;
        supplier: OrderSupplier | null;
    } | null>(null);

    const [searchQuery, setSearchQuery] = useState("");
    const [priorityOnly, setPriorityOnly] = useState(false);
    const [sortBy, setSortBy] = useState("default");
    const [orderReference, setOrderReference] = useState<string>("");
    const [isReviewingFinalize, setIsReviewingFinalize] = useState(false);
    const [isOverstockConfirmOpen, setIsOverstockConfirmOpen] = useState(false);
    const [isCelebrationOpen, setIsCelebrationOpen] = useState(false);
    const [selectedTaskIds, setSelectedTaskIds] = useState<Set<string>>(new Set());
    const [isSearchExpanded, setIsSearchExpanded] = useState(false);
    const [isForceEditing, setIsForceEditing] = useState(false);
    const [localProofUrl, setLocalProofUrl] = useState<string | null>(null);
    const [isUploadingProof, setIsUploadingProof] = useState(false);
    const [activeImageUrl, setActiveImageUrl] = useState<string | null>(null);
    const [isMounted, setIsMounted] = useState(false);
    useEffect(() => {
        setIsMounted(true);
    }, []);

    const todayStr = useMemo(() => {
        if (!isMounted) return "";
        const timezone = authUser?.business?.timezone || "Australia/Sydney";
        return getDateInTimezone(new Date().toISOString(), timezone);
    }, [isMounted, authUser?.business?.timezone]);

    const [resetCounter, setResetCounter] = useState(0);

    const realtimeConfigs = useMemo(() => [
        {
            table: 'DailyOrderTask',
            queryKeys: [
                ['daily-orders-category', categoryId, queryDate, shiftIdParam]
            ]
        }
    ], [categoryId, queryDate, shiftIdParam]);

    useRealtimeInvalidator(realtimeConfigs);

    // Fetch tasks/products for this category today
    const { data: categoryData, isLoading, error, isError } = useQuery<any, Error>({
        queryKey: ["daily-orders-category", categoryId, queryDate, shiftIdParam],
        queryFn: () => apiGet(`/daily-orders?date=${queryDate}&category_id=${categoryId}&shift_id=${shiftIdParam}`),
        retry: false,
        staleTime: 0,
        gcTime: 0,
    });

    const [localTasks, setLocalTasks] = useState<any[]>([]);

    // Derive isFinalized directly from the backend API response
    const isFinalized = categoryData?.is_finalized === true && !isForceEditing;

    // Fetch employee clock status
    const attendanceQueryParams = new URLSearchParams();
    attendanceQueryParams.append("date", queryDate || todayStr);
    if (shiftIdParam) {
        attendanceQueryParams.append("shift_id", shiftIdParam);
    }
    const { data: attendanceData, isLoading: isAttendanceLoading } = useQuery<any>({
        queryKey: ["my-attendance", queryDate, shiftIdParam],
        queryFn: () => apiGet(`/attendance/me?${attendanceQueryParams.toString()}`),
        enabled: authUser?.role === "employee" || authUser?.role === "manager",
    });

    const isClockedIn = (authUser?.role !== "employee" && authUser?.role !== "manager") ||
        attendanceData?.current_status === "CLOCK_IN" ||
        attendanceData?.current_status === "BREAK_END";

    const hasOrderingResponsibility = (authUser?.role !== "employee" && authUser?.role !== "manager") ||
        attendanceData?.has_ordering_responsibility === true;

    // Invalidate and reload when tasks load (populates selected items based on saved statuses)
    React.useEffect(() => {
        if (categoryData?.tasks) {
            const initialSelected = new Set<string>();
            let initialPO = "";
            categoryData.tasks.forEach((t: any) => {
                if (t.order_status === "ordered" || (t.final_qty !== null && t.final_qty > 0)) {
                    initialSelected.add(t.order_task_id);
                }
                if (t.order_reference) {
                    initialPO = t.order_reference;
                }
            });
            setSelectedTaskIds(initialSelected);
            setOrderReference(initialPO);
            setLocalTasks(JSON.parse(JSON.stringify(categoryData.tasks)));
        }
    }, [categoryData?.tasks]);

    // Unsaved changes check
    const hasUnsavedChanges = useMemo(() => {
        if (!categoryData?.tasks || localTasks.length === 0) return false;

        return localTasks.some((t: any) => {
            const orig = categoryData.tasks.find((ot: any) => ot.item_id === t.item_id);
            if (!orig) return false;

            const currentStockNum = t.current_stock_qty === "" ? null : t.current_stock_qty;
            const origStockNum = orig.current_stock_qty === "" ? null : orig.current_stock_qty;

            const currentFinalNum = t.final_qty === "" ? null : t.final_qty;
            const origFinalNum = orig.final_qty === "" ? null : orig.final_qty;

            return currentStockNum !== origStockNum ||
                currentFinalNum !== origFinalNum ||
                t.order_status !== orig.order_status ||
                t.comment_reason !== orig.comment_reason;
        });
    }, [categoryData?.tasks, localTasks]);

    // Mutation to save draft progress in bulk
    const saveDraftMutation = useMutation({
        mutationFn: () => {
            const itemsToSave = localTasks
                .filter((t: any) => {
                    return t.current_stock_qty !== null ||
                        t.final_qty !== null ||
                        t.order_status !== 'pending';
                })
                .map((t: any) => ({
                    item_id: t.item_id,
                    supplier_id: t.supplier_id || null,
                    suggested_qty: t.suggested_qty,
                    current_stock_qty: t.current_stock_qty,
                    final_qty: t.final_qty,
                    stock_status: t.stock_status,
                    order_status: t.order_status,
                    comment_reason: t.comment_reason,
                    order_reference: t.order_reference
                }));

            return apiPost(`/daily-orders/draft`, {
                date: queryDate || todayStr,
                category_id: categoryId,
                items: itemsToSave,
                shift_id: shiftIdParam || undefined
            });
        },
        onSuccess: () => {
            toast.success("Draft progress saved successfully!");
            queryClient.invalidateQueries({ queryKey: ["daily-orders-category", categoryId, queryDate, shiftIdParam] });
            queryClient.invalidateQueries({ queryKey: ["daily-orders-list"] });
        },
        onError: (err: any) => {
            toast.error(err.message || "Failed to save draft");
        }
    });

    // Mutation to bulk finalize/confirm tasks and save order report
    const finalizeMutation = useMutation({
        mutationFn: () => {
            const totalQuantity = selectedTaskIds.size;

            const totalTasks = categoryTasks.length;
            const completedTasks = categoryTasks.filter((t: any) => t.current_stock_qty !== null).length;
            const progress = totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0;

            const itemsPayload = categoryTasks.map((t: any) => {
                const finalQ = t.final_qty !== null ? t.final_qty : t.suggested_qty;
                const qty = selectedTaskIds.has(t.order_task_id)
                    ? (finalQ !== null ? Number(finalQ) : (t.item?.default_order_qty !== null ? Number(t.item.default_order_qty) : 0))
                    : 0;
                return {
                    id: t.item_id,
                    name: t.item?.product_name || '',
                    quantity: qty,
                    // Captured with the order so "10" reads as 10 boxes or 10 kg
                    // forever, even if the guide item is re-united or deleted.
                    unit: t.item?.unit ?? null,
                    completed: selectedTaskIds.has(t.order_task_id)
                };
            });

            return apiPost(`/order-reports`, {
                date: categoryTasks[0]?.order_date || queryDate || todayStr,
                categoryId,
                categoryName: catName,
                totalQuantity,
                progress,
                items: itemsPayload,
                shiftId: shiftIdParam || undefined,
                proofImageUrl: localProofUrl || categoryData?.proof_image_url || null,
                orderReference
            });
        },
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["daily-orders-category", categoryId, queryDate] });
            queryClient.invalidateQueries({ queryKey: ["daily-orders-today", todayStr] });
            queryClient.invalidateQueries({ queryKey: ["daily-orders-list"] });
            setIsReviewingFinalize(false);
            setIsOverstockConfirmOpen(false);
            setSelectedTaskIds(new Set());
            setResetCounter((prev) => prev + 1);
            setIsForceEditing(false);

            if (authUser?.role === "employee" || authUser?.role === "manager") {
                setIsCelebrationOpen(true);
                import("canvas-confetti").then((confetti) => {
                    confetti.default({
                        particleCount: 150,
                        spread: 80,
                        origin: { y: 0.6 }
                    });
                });
            } else {
                toast.success("Order confirmed and saved successfully!");
                /*
                  Only an OWNER goes on to the report archive.

                  This pushed everyone in this branch to
                  /owner/order-guide/reports — Order Management. That page and
                  its API are owner-gated, so a supervisor or a custom role
                  confirming an order was bounced straight back out, having been
                  told the confirmation worked and then dumped somewhere else
                  entirely. It is also the second half of the "ordering sends me
                  to Order Management" report: the link in was fine, the way out
                  was not.

                  Anyone else returns to the order they just placed it from.
                */
                router.push(authUser?.role === "owner" ? "/owner/order-guide/reports" : backHref);
            }
        },
        onError: (err: any) => {
            toast.error(err.message || "Failed to confirm order");
        },
    });

    const handleUpdateTask = async (taskId: string, updates: Partial<DailyOrderTask>) => {
        setLocalTasks(prev => prev.map(t => {
            if (t.order_task_id === taskId) {
                // Pass order_date and category_id in case we need to map to virtual items
                return {
                    ...t,
                    ...updates,
                    order_date: t.order_date || queryDate || todayStr,
                    category_id: t.category_id || categoryId,
                    item_id: t.item_id || t.item?.item_id
                };
            }
            return t;
        }));
    };

    const handleSelectChange = (taskId: string, selected: boolean) => {
        setSelectedTaskIds((prev) => {
            const next = new Set(prev);
            if (selected) {
                next.add(taskId);
            } else {
                next.delete(taskId);
            }
            return next;
        });
    };

    React.useEffect(() => {
        if (categoryData?.proof_image_url) {
            setLocalProofUrl(categoryData.proof_image_url);
        }
    }, [categoryData?.proof_image_url]);

    const handleUploadProof = async (file: File) => {
        setIsUploadingProof(true);
        try {
            const compressed = await compressImage(file);
            const formData = new FormData();
            formData.append("file", compressed);

            const res = await apiUpload<any>("/upload/checklist-proof", formData);
            if (!res.url) {
                throw new Error("Failed to get public URL");
            }
            const currentUrls = localProofUrl ? localProofUrl.split(',') : [];
            const nextUrls = [...currentUrls, res.url].join(',');
            setLocalProofUrl(nextUrls);
            toast.success("Proof image uploaded successfully!");
        } catch (err: any) {
            console.error("Upload proof error:", err);
            toast.error(err.message || "Failed to upload proof image");
        } finally {
            setIsUploadingProof(false);
        }
    };

    const handleDeleteProof = (targetUrl: string) => {
        const currentUrls = localProofUrl ? localProofUrl.split(',') : [];
        const nextUrls = currentUrls.filter((u: string) => u !== targetUrl).join(',');
        setLocalProofUrl(nextUrls || null);
        toast.success("Proof image removed");
    };

    const handleCompleteFinalize = () => {
        finalizeMutation.mutate();
    };

    const categoryTasks: any[] = localTasks;
    const matchedCategory = categoryData?.grouped?.find((c: any) => c.category_id === categoryId);
    const draftSavedBy = matchedCategory?.draft_saved_by_name;
    const draftSavedByRole = matchedCategory?.draft_saved_by_role;
    const draftSavedAt = matchedCategory?.draft_saved_at;
    const categoryInfo = categoryTasks[0]?.category;
    const catName = categoryInfo?.category_name || "Ordering Category";
    const defaultSupplier = categoryInfo?.supplier;
    const supplierPortalUrl = defaultSupplier?.portal_url;

    // Validate if at least one selected item has a valid quantity (> 0)
    const hasValidSelectedItems = useMemo(() => {
        return categoryTasks.some((t: any) => {
            if (!selectedTaskIds.has(t.order_task_id)) return false;
            const finalQ = t.final_qty !== null ? t.final_qty : t.suggested_qty;
            const q = finalQ !== null ? Number(finalQ) : (t.item?.default_order_qty !== null ? Number(t.item.default_order_qty) : 0);
            return q > 0 && !isNaN(q);
        });
    }, [categoryTasks, selectedTaskIds]);

    // Filter overstocked tasks only from the items the user selected to order
    const overstockedTasks = useMemo(() => {
        return categoryTasks.filter((t: any) => {
            if (!selectedTaskIds.has(t.order_task_id)) return false;
            const finalQ = t.final_qty !== null ? t.final_qty : t.suggested_qty;
            const q = finalQ !== null ? Number(finalQ) : (t.item?.default_order_qty !== null ? Number(t.item.default_order_qty) : 0);
            const currentStock = t.current_stock_qty !== null ? Number(t.current_stock_qty) : 0;
            const maxStock = t.item?.max_stock_qty !== null ? Number(t.item.max_stock_qty) : null;
            return maxStock !== null && (currentStock + q) > maxStock;
        });
    }, [categoryTasks, selectedTaskIds]);

    const showSummaryView = isFinalized && !isReviewingFinalize;
    const showFinalizeReviewView = isReviewingFinalize && !isFinalized;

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

    // Select All logic for counted products only
    const countedSelectableTasks = filteredAndSortedTasks.filter(t => t.current_stock_qty !== null && t.current_stock_qty !== undefined);
    const isAllSelected = countedSelectableTasks.length > 0 && countedSelectableTasks.every(t => selectedTaskIds.has(t.order_task_id));

    const handleSelectAllChange = (checked: boolean) => {
        setSelectedTaskIds((prev) => {
            const next = new Set(prev);
            countedSelectableTasks.forEach(t => {
                if (checked) {
                    next.add(t.order_task_id);
                } else {
                    next.delete(t.order_task_id);
                }
            });
            return next;
        });
    };

    // Compliance check for Liquor
    const isLiquor = catName.toLowerCase().includes("liquor");
    const hasLiquorPermission = authUser?.role === "owner" || authUser?.can_order_liquor;

    // NOTE: This useMemo MUST remain above all early returns to satisfy React's Rules of Hooks.
    const isCategoryAccessRestricted = React.useMemo(() => {
        if (isError && error?.message?.toLowerCase().includes("access denied")) {
            return true;
        }
        if ((authUser?.role === "employee" || authUser?.role === "manager") && attendanceData?.current_status === "CLOCK_OUT") {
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
    }, [isError, error, categoryInfo, authUser?.role, isClockedIn, attendanceData?.current_status]);

    if (isLoading || isAuthLoading || isAttendanceLoading) {
        return (
            <DashboardLayout
                role={(authUser?.role as any) || "employee"}
                pageTitle="Loading Checklist..."
                pageDescription="Please wait while we load your checklist tasks."
            >
                <div className="flex justify-center items-center h-[50vh]">
                    <Loader2 className="h-10 w-10 animate-spin text-brand" />
                </div>
            </DashboardLayout>
        );
    }

    if ((authUser?.role === "employee" || authUser?.role === "manager") && !hasOrderingResponsibility) {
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

    if (isLiquor && !hasLiquorPermission) {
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

    if (isCategoryAccessRestricted) {
        return (
            <DashboardLayout
                role={(authUser?.role as any) || "employee"}
                pageTitle="Access Restricted"
                pageDescription="Verification failed."
            >
                <Card className="max-w-md mx-auto border-red-200 bg-red-50/20 dark:border-red-950 dark:bg-red-950/10">
                    <CardHeader className="text-center pb-4 flex flex-col items-center">
                        <Lock className="h-10 w-10 text-red-500 mb-2" />
                        <CardTitle className="text-red-800 dark:text-red-400">Access Restricted</CardTitle>
                        <CardDescription>
                            {(authUser?.role === "employee" || authUser?.role === "manager") && attendanceData?.current_status === "CLOCK_OUT"
                                ? "You have clocked out and can no longer access this category checklist."
                                : (authUser?.role === "employee" || authUser?.role === "manager") && !isClockedIn
                                    ? "You must clock in for your shift to access this category checklist."
                                    : "Your role does not have permission to access this category checklist."}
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

    const pageDescription = "Perform inventory stock checks and log order placements.";
    const emptyMessage = "No products assigned for ordering.";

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
                    <div className="text-center space-y-1 mb-2 hidden md:block">
                        <h1 className="text-3xl font-black text-slate-900 tracking-tight">
                            Order Checklist Completed: {catName}
                        </h1>
                        <p className="text-sm text-muted-foreground font-semibold">
                            This ordering checklist is fully completed and locked.
                        </p>
                    </div>

                    {/* Completion Card */}
                    <Card className="border border-emerald-100 bg-emerald-50/5 shadow-md rounded-2xl overflow-hidden animate-in fade-in zoom-in-95">
                        <CardContent className="p-6 text-center space-y-4">
                            <div className="mx-auto w-12 h-12 rounded-full bg-emerald-100 flex items-center justify-center text-emerald-600 animate-bounce">
                                <CheckCircle2 className="h-6 w-6" />
                            </div>
                            <div className="space-y-1">
                                <h3 className="text-lg font-bold text-slate-800">Checklist Locked</h3>
                                <p className="text-xs text-muted-foreground">
                                    All items in <strong className="text-slate-700">{catName}</strong> category have been confirmed and ordered.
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

                            {supplierPortalUrl && (
                                <div className="flex justify-center pt-2">
                                    <Button asChild variant="outline" size="sm" className="rounded-xl font-semibold text-brand border-brand hover:bg-brand/5 h-10 px-4">
                                        <a href={supplierPortalUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1.5">
                                            <FileText className="h-4 w-4" /> Open Category Portal
                                        </a>
                                    </Button>
                                </div>
                            )}

                            {isClockedIn && hasOrderingResponsibility && (
                                <div className="pt-4 border-t border-slate-100 flex justify-center mt-4">
                                    <Button
                                        onClick={() => {
                                            setIsCelebrationOpen(false);
                                            setIsForceEditing(true);
                                        }}
                                        className="rounded-xl font-bold flex items-center gap-2 px-6 h-10 shadow-md shadow-[hsl(var(--brand))]/10 transition-all hover:scale-[1.02]"
                                    >
                                        <Edit3 size={16} />
                                        Edit Order
                                    </Button>
                                </div>
                            )}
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
                            </CardHeader>
                            <CardContent className="p-0">
                                <div className="divide-y divide-slate-100 max-h-80 overflow-y-auto pr-1">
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
        // Show only items that are checked/selected to be ordered
        const selectedTasks = categoryTasks.filter((t: any) => selectedTaskIds.has(t.order_task_id));

        return (
            <DashboardLayout
                role={(authUser?.role as any) || "employee"}
                pageTitle=""
                pageDescription=""
            >
                <div className="flex flex-col gap-6 w-full max-w-4xl mx-auto animate-in fade-in zoom-in-95">
                    {/* Centered Page Header */}
                    <div className="text-center space-y-1 mb-8 pt-4">
                        <h1 className="text-xl md:text-3xl font-black text-black tracking-tight">
                            Review & Finalize Order: {catName}
                        </h1>
                        <p className="hidden md:block text-sm text-muted-foreground font-semibold">
                            Review your stock checks and ordered quantities before final submission.
                        </p>
                    </div>

                    {/* Overstock Warning banner - Desktop Only */}
                    {overstockedTasks.length > 0 && (
                        <Card className="hidden md:block border border-red-200 bg-red-50/10 dark:border-red-900/30 rounded-2xl shadow-sm overflow-hidden animate-in fade-in duration-300">
                            <CardHeader className="pb-3 flex flex-row items-center gap-3.5 p-5">
                                <div className="p-2 rounded-xl bg-red-500 text-white shrink-0 shadow-lg shadow-red-500/10">
                                    <AlertTriangle className="h-5 w-5" />
                                </div>
                                <div className="space-y-0.5">
                                    <CardTitle className="text-sm font-bold text-red-800 dark:text-red-400">Overstock Limit Exceeded</CardTitle>
                                    <CardDescription className="text-xs text-red-700/80 dark:text-red-400/80">
                                        The following items exceed their configured maximum stock capacity. Please double check counts before finalizing.
                                    </CardDescription>
                                </div>
                            </CardHeader>
                            <CardContent className="px-5 pb-5 pt-0 pl-16">
                                <div className="text-xs font-semibold text-red-700/90 dark:text-red-400/90 space-y-1.5 max-h-30 overflow-y-auto pr-1">
                                    {overstockedTasks.map((t: any) => {
                                        const finalQ = t.final_qty !== null ? t.final_qty : t.suggested_qty;
                                        const q = finalQ !== null ? Number(finalQ) : (t.item?.default_order_qty !== null ? Number(t.item.default_order_qty) : 0);
                                        const currentStock = t.current_stock_qty !== null ? Number(t.current_stock_qty) : 0;
                                        const maxStock = Number(t.item.max_stock_qty);
                                        const overstockAmount = (currentStock + q) - maxStock;

                                        return (
                                            <div key={t.order_task_id} className="flex justify-between items-center py-0.5 border-b border-red-100/50 dark:border-red-900/10 last:border-b-0">
                                                <span>{t.item?.product_name}</span>
                                                <span className="text-right">
                                                    Ordered: <strong className="text-red-900 dark:text-red-300">{q}</strong> {t.current_stock_qty !== null && `(Stock: ${currentStock})`} / Max: {maxStock} • <strong className="text-red-600 font-extrabold">{overstockAmount} unit{overstockAmount > 1 ? 's' : ''} overstock</strong>
                                                </span>
                                            </div>
                                        );
                                    })}
                                </div>
                            </CardContent>
                        </Card>
                    )}

                    {/* Selected items review table */}
                    {selectedTasks.length > 0 ? (
                        <Card className="border border-slate-150 shadow-md rounded-2xl overflow-hidden">
                            <div className="overflow-auto max-h-100">
                                <table className="w-full border-collapse text-left text-xs">
                                    <thead>
                                        <tr className="bg-slate-50 border-b border-slate-100 text-slate-600 font-bold uppercase tracking-wider sticky top-0 z-10">
                                            <th className="p-4 text-[10px] bg-slate-50">Product Name</th>
                                            <th className="p-4 text-[10px] text-center bg-slate-50">Current Stock</th>
                                            <th className="p-4 text-[10px] text-center bg-slate-50">Order Qty</th>
                                            <th className="p-4 text-[10px] text-center bg-slate-50">Unit</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-100">
                                        {selectedTasks.map((task: any) => {
                                            const finalQ = task.final_qty !== null ? task.final_qty : task.suggested_qty;
                                            const q = finalQ !== null ? Number(finalQ) : (task.item?.default_order_qty !== null ? Number(task.item.default_order_qty) : 0);
                                            const currentStock = task.current_stock_qty !== null ? Number(task.current_stock_qty) : 0;
                                            const maxStock = task.item?.max_stock_qty !== null ? Number(task.item.max_stock_qty) : null;
                                            const isOverstocked = maxStock !== null && (currentStock + q) > maxStock;
                                            const overstockAmount = isOverstocked ? (currentStock + q) - maxStock : 0;

                                            return (
                                                <tr key={task.order_task_id} className={`hover:bg-slate-50/55 transition-colors ${isOverstocked ? "bg-red-50/30 hover:bg-red-50/50" : ""}`}>
                                                    <td className="p-4 font-bold text-black">
                                                        <div className="flex flex-col gap-0.5">
                                                            <div className="flex items-center gap-1.5">
                                                                <span className={`font-bold text-black ${isOverstocked ? "text-red-700" : ""}`}>{task.item?.product_name}</span>
                                                                {task.item?.product_code && (
                                                                    <span className="text-[9px] text-muted-foreground font-semibold font-mono">
                                                                        {task.item.product_code}
                                                                    </span>
                                                                )}
                                                            </div>
                                                            {isOverstocked && (
                                                                <span className="text-[10px] text-red-650 font-bold flex items-center gap-1 mt-0.5">
                                                                    <AlertTriangle className="h-3 w-3 shrink-0" />
                                                                    Overstock: max {maxStock} ({overstockAmount} unit{overstockAmount > 1 ? 's' : ''} over)
                                                                </span>
                                                            )}
                                                        </div>
                                                    </td>
                                                    <td className="p-4 text-center text-slate-800 font-bold">
                                                        {task.current_stock_qty !== null ? task.current_stock_qty : "—"}
                                                    </td>
                                                    <td className="p-4 text-center">
                                                        <span className={`text-green-700 font-extrabold text-sm ${isOverstocked ? "text-red-700 font-black" : ""}`}>{finalQ}</span>
                                                    </td>
                                                    <td className="p-4 text-center text-slate-600 font-semibold">{task.item?.unit}</td>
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
                                No items selected to order. All items will be marked as Not Required.
                            </p>
                        </Card>
                    )}

                    {/* Total items and Reference number at the bottom of the list */}
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-1">
                        {/* Total Items to Order */}
                        <div className="text-sm font-bold text-slate-700 flex items-center">
                            <span>Total items to order:</span>
                            <span className="text-lg font-black text-emerald-600 ml-1.5">{selectedTasks.length}</span>
                        </div>

                        {/* Order Reference Input */}
                        <div className="w-full sm:max-w-xs space-y-1">
                            <label htmlFor="order-reference-input" className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">
                                Order Reference / PO Number (Optional)
                            </label>
                            <input
                                id="order-reference-input"
                                type="text"
                                value={orderReference}
                                onChange={(e) => setOrderReference(e.target.value)}
                                placeholder="e.g. PO-998822"
                                className="w-full text-xs h-9 border border-slate-200 rounded-lg px-3 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 bg-background font-semibold text-black"
                            />
                        </div>
                    </div>

                    {/* Photo Proof Verification Section */}
                    {(categoryData?.proof_image_required || localProofUrl) && (
                        <div className="p-5 rounded-2xl border border-dashed border-slate-200 bg-slate-50/30 space-y-3.5 mt-4">
                            <div className="flex items-start justify-between gap-4">
                                <div className="space-y-1">
                                    <div className="flex items-center gap-2">
                                        <span className="p-1 rounded-md bg-rose-500/10 text-rose-600">
                                            <Camera size={15} />
                                        </span>
                                        <h4 className="text-sm font-bold text-slate-800">Verification Proof Required</h4>
                                    </div>
                                    <p className="text-xs text-muted-foreground font-semibold">
                                        A photo proof is required to finalize order completion for this category.
                                    </p>
                                </div>
                                {categoryData?.proof_image_required && !localProofUrl && !categoryData?.proof_image_url && (
                                    <span className="text-[10px] uppercase font-black tracking-wider text-rose-650 bg-rose-50 border border-rose-250 px-2 py-0.5 rounded-full animate-pulse shrink-0">
                                        Action Required
                                    </span>
                                )}
                            </div>

                            {/* Upload UI */}
                            <div className="flex flex-wrap items-center gap-3">
                                {(() => {
                                    const urls = localProofUrl ? localProofUrl.split(',') : [];
                                    return (
                                        <>
                                            {urls.map((url: string, index: number) => (
                                                <div key={index} className="relative group shrink-0 border border-slate-200 rounded-xl overflow-hidden w-20 h-20 bg-slate-50 shadow-md hover:scale-105 transition-transform">
                                                    <img
                                                        src={url}
                                                        alt={`proof-${index}`}
                                                        className="w-full h-full object-cover cursor-zoom-in"
                                                        onClick={() => setActiveImageUrl(url)}
                                                    />
                                                    <button
                                                        type="button"
                                                        className="absolute inset-0 bg-black/40 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity text-white animate-in fade-in duration-200"
                                                        onClick={() => handleDeleteProof(url)}
                                                    >
                                                        <Trash2 size={16} className="hover:scale-110 transition-transform" />
                                                    </button>
                                                </div>
                                            ))}
                                            {isUploadingProof ? (
                                                <div className="flex items-center gap-2 px-4 py-2 border border-slate-150 rounded-xl text-xs font-semibold text-slate-400 bg-slate-50 animate-pulse">
                                                    <Loader2 className="animate-spin text-emerald-650 h-4 w-4" />
                                                    Uploading...
                                                </div>
                                            ) : (
                                                <DropdownMenu>
                                                    <DropdownMenuTrigger asChild>
                                                        <button className="flex items-center gap-2 px-4 py-2.5 rounded-xl border border-dashed border-slate-355 text-xs font-bold text-slate-650 hover:text-emerald-600 hover:border-emerald-500/50 hover:bg-emerald-50/5 cursor-pointer transition-all shadow-sm">
                                                            <Camera size={14} />
                                                            <span>{urls.length > 0 ? "Add Another" : "Add Photo"}</span>
                                                        </button>
                                                    </DropdownMenuTrigger>
                                                    <DropdownMenuContent align="end" className="bg-white border border-slate-100 shadow-lg rounded-xl p-1 z-99999">
                                                        <DropdownMenuItem className="flex items-center gap-2 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-emerald-550 hover:text-white rounded-lg cursor-pointer transition-colors" onClick={() => {
                                                            const input = document.createElement('input');
                                                            input.type = 'file';
                                                            input.accept = 'image/*';
                                                            input.capture = 'environment';
                                                            input.onchange = (e) => {
                                                                const file = (e.target as HTMLInputElement).files?.[0];
                                                                if (file) handleUploadProof(file);
                                                            };
                                                            input.click();
                                                        }}>
                                                            <Camera size={14} />
                                                            Take Photo
                                                        </DropdownMenuItem>
                                                        <DropdownMenuItem className="flex items-center gap-2 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-emerald-550 hover:text-white rounded-lg cursor-pointer transition-colors" onClick={() => {
                                                            const input = document.createElement('input');
                                                            input.type = 'file';
                                                            input.accept = 'image/*';
                                                            input.onchange = (e) => {
                                                                const file = (e.target as HTMLInputElement).files?.[0];
                                                                if (file) handleUploadProof(file);
                                                            };
                                                            input.click();
                                                        }}>
                                                            <Image size={14} />
                                                            Choose Photo
                                                        </DropdownMenuItem>
                                                    </DropdownMenuContent>
                                                </DropdownMenu>
                                            )}
                                        </>
                                    );
                                })()}
                            </div>
                        </div>
                    )}

                    {/* Actions */}
                    <div className="flex items-center justify-between gap-4 pt-4 border-t border-dashed">
                        <Button
                            variant="outline"
                            onClick={() => setIsReviewingFinalize(false)}
                            className="rounded-xl font-bold h-11 px-5 flex items-center gap-1.5"
                            disabled={finalizeMutation.isPending}
                        >
                            <MoveLeft className="h-4 w-4" /> Go Back & Edit
                        </Button>

                        <Button
                            onClick={() => {
                                if (categoryData?.proof_image_required && !localProofUrl && !categoryData?.proof_image_url) {
                                    toast.error("A photo proof is required to complete this order checklist. Please upload a photo proof first!");
                                    return;
                                }
                                if (overstockedTasks.length > 0) {
                                    setIsOverstockConfirmOpen(true);
                                } else {
                                    handleCompleteFinalize();
                                }
                            }}
                            className="rounded-xl font-bold h-11 px-6 bg-emerald-600 hover:bg-emerald-700 text-white border-none flex items-center gap-1.5 shadow-md"
                            disabled={finalizeMutation.isPending || !hasValidSelectedItems}
                        >
                            {finalizeMutation.isPending ? (
                                <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                                <Check className="h-4 w-4" />
                            )}
                            Confirm Order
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
            <div className="w-full space-y-4 md:space-y-0 md:flex md:flex-col md:gap-4 md:flex-1 md:min-h-0">
                {/* Page Title */}
                <div className="mb-2 hidden md:block">
                    <h1 className="text-2xl font-bold tracking-tight text-[hsl(var(--foreground))]">
                        Order Checklist: {catName}
                    </h1>
                    {pageDescription && (
                        <p className="text-[hsl(var(--muted-foreground))] mt-1">{pageDescription}</p>
                    )}
                </div>

                {(authUser?.role === "employee" || authUser?.role === "manager") && hasOrderingResponsibility && !isClockedIn && (
                    <div className="flex items-center gap-3 rounded-xl border border-[hsl(var(--danger))]/20 bg-[hsl(var(--danger-light))]/10 p-4 text-[hsl(var(--danger))]">
                        <AlertTriangle className="shrink-0" size={18} />
                        <p className="text-xs font-semibold">
                            Checklist Locked: You must clock in to edit stock counts or select items.
                        </p>
                    </div>
                )}

                {isMounted && (authUser?.role === "employee" || authUser?.role === "manager") && queryDate !== todayStr && (
                    <div className="flex items-center gap-3 rounded-xl border border-amber-250 bg-amber-50/20 p-4 text-amber-800">
                        <Lock className="shrink-0 text-amber-600" size={18} />
                        <p className="text-xs font-semibold">
                            Checklist Locked: You are viewing a checklist for a different date ({queryDate || todayStr}). It is view-only.
                        </p>
                    </div>
                )}

                {draftSavedBy && (
                    <div className="flex items-center gap-3 rounded-xl border border-[hsl(var(--brand))]/25 bg-[hsl(var(--brand-light))]/10 p-4 text-[hsl(var(--brand))]">
                        <ClipboardCheck className="shrink-0 text-[hsl(var(--brand))]" size={18} />
                        <p className="text-xs font-semibold">
                            💾 Draft saved by <strong className="font-extrabold capitalize">{draftSavedBy}</strong> ({draftSavedByRole}) at {isMounted ? formatInTimezone(draftSavedAt, { hour: '2-digit', minute: '2-digit', hour12: true }, authUser?.business?.timezone || 'Australia/Sydney') : ""}.
                        </p>
                    </div>
                )}

                {/* Sticky Header Panel on Mobile (Back Button + Filters + Select All) */}
                <div className="sticky -top-3.25 -mx-6 px-6 bg-[hsl(var(--background))] z-30 pb-3.5 pt-0 space-y-4 md:mt-0 md:pt-0 md:relative md:top-auto md:bg-transparent md:z-0 md:p-0 md:space-y-0 md:mb-4 md:mx-0 md:px-0">
                    {/* Back Button */}
                    <Button
                        variant="ghost"
                        size="sm"
                        className="flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted/30 w-10 h-10 rounded-full transition-colors self-start"
                        onClick={() => {
                            if (isForceEditing) {
                                setIsForceEditing(false);
                            } else if (shiftIdParam) {
                                const target = authUser?.role === "manager" ? "/manager/shifts" : "/employee/shifts";
                                router.push(target);
                            } else {
                                router.push(backHref);
                            }
                        }}
                    >
                        <MoveLeft size={28} strokeWidth={2.5} />
                    </Button>
                    {/* Filters Row */}
                    {!isLoading && categoryTasks.length > 0 && (
                        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 bg-transparent p-0">
                            {/* Toggleable Mobile Search Input (Visible only when expanded on mobile) */}
                            {isSearchExpanded && (
                                <div className="relative flex items-center w-full sm:hidden animate-in fade-in duration-200">
                                    <span className="absolute left-3 top-2.5 text-muted-foreground">
                                        <Search className="h-4 w-4" />
                                    </span>
                                    <input
                                        type="text"
                                        value={searchQuery}
                                        onChange={(e) => setSearchQuery(e.target.value)}
                                        placeholder="Search products..."
                                        autoFocus
                                        className="w-full text-xs h-9 pl-9 pr-8 border-transparent rounded-xl focus:outline-none focus:ring-2 focus:ring-[hsl(var(--brand))]/20 bg-slate-50 font-semibold"
                                    />
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        className="absolute right-1 top-1/2 -translate-y-1/2 h-7 w-7 hover:bg-transparent"
                                        onClick={() => {
                                            setIsSearchExpanded(false);
                                            setSearchQuery("");
                                        }}
                                    >
                                        <X className="h-4 w-4 text-slate-400" />
                                    </Button>
                                </div>
                            )}

                            {/* Always show search bar on desktop */}
                            <div className="hidden sm:block relative flex-1 max-w-md w-full">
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
                            {/* Action controls (including inline Mobile Search trigger button) */}
                            <div className="flex flex-row items-center justify-between w-full sm:w-auto gap-2">
                                {/* Left Side: Select All (Mobile Only) */}
                                <div className="flex items-center gap-2 sm:hidden bg-slate-50/70 py-1.5 px-2.5 rounded-xl text-xs font-bold text-slate-600 select-none shrink-0 border border-slate-200/50">
                                    <input
                                        type="checkbox"
                                        checked={isAllSelected}
                                        onChange={(e) => handleSelectAllChange(e.target.checked)}
                                        className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                                        disabled={isClockedIn === false}
                                    />
                                    <span>Select All</span>
                                </div>

                                {/* Right Side: Buttons */}
                                <div className={`flex items-center justify-end gap-1.5 sm:gap-2 ml-auto ${isSearchExpanded ? "hidden sm:flex" : "flex"}`}>
                                    {/* Mobile Search Trigger Button - Inline on same row, borderless */}
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        className="sm:hidden h-9 w-9 rounded-xl bg-slate-50 border-none shadow-none text-slate-600 hover:bg-slate-100 active:scale-95 transition-all duration-100"
                                        onClick={() => setIsSearchExpanded(true)}
                                        title="Search Products"
                                    >
                                        <Search className="h-4.5 w-4.5 text-slate-500" />
                                    </Button>

                                    {supplierPortalUrl && (
                                        <Button
                                            asChild
                                            variant="ghost"
                                            size="sm"
                                            className="h-9 w-9 sm:w-auto px-0 sm:px-3 rounded-xl font-semibold text-brand border-none sm:border sm:border-brand bg-slate-50 sm:bg-transparent hover:bg-brand/5 text-xs flex items-center justify-center shadow-none active:scale-95 transition-all duration-100"
                                            title="Open Category Portal"
                                        >
                                            <a href={supplierPortalUrl} target="_blank" rel="noopener noreferrer" className="flex items-center justify-center gap-1.5">
                                                <FileText className="h-4.5 w-4.5" />
                                                <span className="hidden sm:inline">Open Category Portal</span>
                                            </a>
                                        </Button>
                                    )}

                                    <Button
                                        onClick={() => saveDraftMutation.mutate()}
                                        disabled={!isClockedIn || ((authUser?.role === 'employee' || authUser?.role === 'manager') && queryDate !== todayStr) || saveDraftMutation.isPending || !hasUnsavedChanges}
                                        className={`h-9 px-4 rounded-xl font-bold gap-1.5 text-xs flex items-center justify-center active:scale-95 transition-all duration-150 border-none shadow-md ${hasUnsavedChanges
                                            ? "bg-blue-600 hover:bg-blue-700 text-white ring-2 ring-blue-500/25 font-black"
                                            : "bg-slate-200 text-slate-500 hover:bg-slate-300"
                                            }`}
                                        title="Save Draft Progress"
                                    >
                                        {saveDraftMutation.isPending ? (
                                            <Loader2 className="h-4 w-4 animate-spin" />
                                        ) : (
                                            <FileText className="h-4.5 w-4.5" />
                                        )}
                                        <span className="hidden sm:inline">Save Draft</span>
                                    </Button>

                                    <Button
                                        onClick={() => setIsReviewingFinalize(true)}
                                        disabled={!isClockedIn || ((authUser?.role === 'employee' || authUser?.role === 'manager') && queryDate !== todayStr) || !hasValidSelectedItems}
                                        className="h-9 px-3 rounded-xl font-bold gap-1 bg-emerald-600 hover:bg-emerald-700 text-white border-none shadow-sm text-xs disabled:opacity-50 flex items-center justify-center active:scale-95 transition-all duration-100"
                                        title={`Review & Confirm Order (${selectedTaskIds.size})`}
                                    >
                                        <Check className="h-4.5 w-4.5" />
                                        <span className="hidden sm:inline">Review & Confirm Order</span>
                                        <span>({selectedTaskIds.size})</span>
                                    </Button>

                                    <Button
                                        variant={priorityOnly ? "default" : "ghost"}
                                        size="sm"
                                        onClick={() => setPriorityOnly(!priorityOnly)}
                                        className={`h-9 w-9 sm:w-auto px-0 sm:px-3 rounded-xl gap-1.5 font-bold text-xs flex items-center justify-center active:scale-95 transition-all duration-100 ${priorityOnly
                                            ? "bg-amber-500 hover:bg-amber-600 text-white border-none"
                                            : "text-slate-600 hover:text-slate-800 border-none sm:border sm:border-slate-250 bg-slate-50 sm:bg-transparent shadow-none"
                                            }`}
                                        title="Show Priority Only"
                                    >
                                        <Star className={`h-4 w-4 ${priorityOnly ? "fill-white" : ""}`} />
                                        <span className="hidden sm:inline">Priority Only</span>
                                    </Button>

                                    <DropdownMenu>
                                        <DropdownMenuTrigger asChild>
                                            <Button
                                                variant="ghost"
                                                className="h-9 w-9 sm:w-auto px-0 sm:pl-8 sm:pr-8 rounded-xl font-bold text-xs flex items-center justify-center bg-slate-50 sm:bg-[hsl(var(--background))] text-transparent sm:text-slate-600 border-none shadow-none active:scale-95 transition-all duration-100 relative"
                                                title="Sort Products"
                                            >
                                                <span className="absolute left-1/2 sm:left-3 top-1/2 -translate-x-1/2 sm:translate-x-0 -translate-y-1/2 text-slate-500 z-10 pointer-events-none">
                                                    <SlidersHorizontal className="h-4 w-4" />
                                                </span>
                                                <span className="hidden sm:inline">
                                                    {sortBy === "default" && "Default Sort"}
                                                    {sortBy === "name_asc" && "Name (A-Z)"}
                                                    {sortBy === "name_desc" && "Name (Z-A)"}
                                                    {sortBy === "stock_status" && "Out of Stock First"}
                                                </span>
                                                <span className="absolute right-2.5 text-slate-400 pointer-events-none text-[8px] font-bold hidden sm:inline">
                                                    ▼
                                                </span>
                                            </Button>
                                        </DropdownMenuTrigger>
                                        <DropdownMenuContent align="end" className="border-none shadow-lg bg-white rounded-xl py-1 text-xs">
                                            <DropdownMenuItem onClick={() => setSortBy("default")} className={`cursor-pointer px-3 py-2 text-[11px] text-slate-700 font-medium hover:bg-slate-50 focus:bg-slate-50 ${sortBy === "default" ? "bg-slate-50/50" : ""}`}>
                                                Default Sort
                                            </DropdownMenuItem>
                                            <DropdownMenuItem onClick={() => setSortBy("name_asc")} className={`cursor-pointer px-3 py-2 text-[11px] text-slate-700 font-medium hover:bg-slate-50 focus:bg-slate-50 ${sortBy === "name_asc" ? "bg-slate-50/50" : ""}`}>
                                                Name (A-Z)
                                            </DropdownMenuItem>
                                            <DropdownMenuItem onClick={() => setSortBy("name_desc")} className={`cursor-pointer px-3 py-2 text-[11px] text-slate-700 font-medium hover:bg-slate-50 focus:bg-slate-50 ${sortBy === "name_desc" ? "bg-slate-50/50" : ""}`}>
                                                Name (Z-A)
                                            </DropdownMenuItem>
                                            <DropdownMenuItem onClick={() => setSortBy("stock_status")} className={`cursor-pointer px-3 py-2 text-[11px] text-slate-700 font-medium hover:bg-slate-50 focus:bg-slate-50 ${sortBy === "stock_status" ? "bg-slate-50/50" : ""}`}>
                                                Out of Stock First
                                            </DropdownMenuItem>
                                        </DropdownMenuContent>
                                    </DropdownMenu>
                                </div>
                            </div>
                        </div>
                    )}
                </div>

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
                                            {/* Select All Checkbox */}
                                            <th className="p-3 bg-slate-50 text-center w-12">
                                                <input
                                                    type="checkbox"
                                                    checked={isAllSelected}
                                                    onChange={(e) => handleSelectAllChange(e.target.checked)}
                                                    className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                                                    disabled={isClockedIn === false}
                                                />
                                            </th>
                                            <th className="p-3 bg-slate-50">Product Name</th>
                                            <th className="p-3 bg-slate-50 text-center w-28">Current Stock</th>
                                            <th className="p-3 bg-slate-50 text-center w-24">Suggested</th>
                                            <th className="p-3 bg-slate-50 text-center w-28">Order Qty</th>
                                            <th className="p-3 bg-slate-50 text-center">Unit</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-100">
                                        {filteredAndSortedTasks.map((task) => (
                                            <ProductOrderRow
                                                key={`${task.order_task_id}-${resetCounter}`}
                                                item={task.item}
                                                task={task}
                                                onUpdateTask={(updates) => handleUpdateTask(task.order_task_id, updates)}
                                                isUpdating={false}
                                                disabled={!isClockedIn || ((authUser?.role === "employee" || authUser?.role === "manager") && queryDate !== todayStr)}
                                                isSelected={selectedTaskIds.has(task.order_task_id)}
                                                onSelectChange={(selected) => handleSelectChange(task.order_task_id, selected)}
                                                isFinalized={isFinalized}
                                            />
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </Card>

                        {/* Mobile Card-Based List View */}
                        <div className="md:hidden flex-1 min-h-0 overflow-y-visible pb-6 relative" style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}>
                            <div className="space-y-2">
                                {filteredAndSortedTasks.map((task) => (
                                    <ProductOrderCard
                                        key={`${task.order_task_id}-${resetCounter}`}
                                        item={task.item}
                                        task={task}
                                        onUpdateTask={(updates) => handleUpdateTask(task.order_task_id, updates)}
                                        isUpdating={false}
                                        disabled={!isClockedIn || ((authUser?.role === "employee" || authUser?.role === "manager") && queryDate !== todayStr)}
                                        isSelected={selectedTaskIds.has(task.order_task_id)}
                                        onSelectChange={(selected) => handleSelectChange(task.order_task_id, selected)}
                                        isFinalized={isFinalized}
                                    />
                                ))}
                            </div>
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

            {/* Overstock Warning Confirmation Dialog */}
            <Dialog open={isOverstockConfirmOpen} onOpenChange={setIsOverstockConfirmOpen}>
                <DialogContent className="max-w-md">
                    <DialogHeader className="mb-4">
                        <DialogTitle className="text-xl font-bold text-[hsl(var(--foreground))] flex items-center gap-2">
                            <AlertTriangle className="text-amber-500 h-5 w-5" /> Proceed with Overstock?
                        </DialogTitle>
                        <DialogDescription className="text-sm text-muted-foreground mt-2 leading-relaxed">
                            You have <strong className="text-amber-600 font-bold">{overstockedTasks.length} product(s)</strong> that exceed their maximum configured stock limits. Are you sure you want to confirm this order anyway?
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 mt-6">
                        <Button variant="outline" onClick={() => setIsOverstockConfirmOpen(false)} className="rounded-xl font-semibold">
                            Cancel & Review
                        </Button>
                        <Button
                            className="rounded-xl font-bold bg-amber-500 hover:bg-amber-600 text-white border-none"
                            onClick={handleCompleteFinalize}
                            disabled={finalizeMutation.isPending || !hasValidSelectedItems}
                        >
                            {finalizeMutation.isPending ? (
                                <Loader2 className="h-4 w-4 animate-spin mx-auto" />
                            ) : (
                                "Yes, Confirm Order"
                            )}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* Celebration Modal */}
            <Dialog open={isCelebrationOpen} onOpenChange={setIsCelebrationOpen}>
                <DialogContent className="max-w-md bg-white border-none shadow-2xl rounded-2xl p-6 text-center">
                    <DialogHeader className="mb-4 flex flex-col items-center">
                        <div className="h-16 w-16 bg-green-50 border border-green-100 rounded-full flex items-center justify-center text-green-600 mb-2 animate-bounce">
                            <Check className="h-8 w-8" strokeWidth={3} />
                        </div>
                        <DialogTitle className="text-2xl font-black text-slate-900">Success!</DialogTitle>
                    </DialogHeader>

                    <p className="text-sm text-muted-foreground mt-2 leading-relaxed font-semibold">
                        🎉 Great job! Your order has been submitted successfully. Your shift task has been marked as completed, and your manager has been notified.
                    </p>

                    <DialogFooter className="mt-8 flex justify-center w-full">
                        <Button
                            onClick={() => {
                                setIsCelebrationOpen(false);
                                if (shiftIdParam) {
                                    const target = authUser?.role === "manager" ? "/manager/shifts" : "/employee/shifts";
                                    router.push(target);
                                } else {
                                    router.push(backHref);
                                }
                            }}
                            className="rounded-xl font-bold bg-green-600 hover:bg-green-700 text-white border-none px-8 mx-auto"
                        >
                            Done
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* Lightbox Modal for Proof Images */}
            <Dialog open={!!activeImageUrl} onOpenChange={(open) => { if (!open) setActiveImageUrl(null); }}>
                <DialogContent className="max-w-3xl p-1 bg-black border-none shadow-2xl rounded-xl flex items-center justify-center overflow-hidden z-9999">
                    <DialogTitle className="sr-only">Verification Proof</DialogTitle>
                    {activeImageUrl && (
                        <div className="relative w-full h-[60vh] sm:h-[80vh] flex items-center justify-center">
                            <img
                                src={activeImageUrl}
                                alt="Verification Proof"
                                className="w-full h-full object-contain rounded-lg"
                            />
                        </div>
                    )}
                </DialogContent>
            </Dialog>
        </DashboardLayout>
    );
}
