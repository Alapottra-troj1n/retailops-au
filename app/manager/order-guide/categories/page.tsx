"use client";

import React, { useState } from "react";
import { DashboardLayout } from "@/components/layout";
import { ConfirmationModal } from "@/components/ui/confirmation-modal";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiGet, apiPost, apiPatch, apiDelete } from "@/lib/api-client";
import { useModulePermissions } from "@/hooks/use-permissions";
import { toast } from "sonner";
import { useApplyToOngoingPrompt } from "@/components/shifts/apply-to-ongoing-prompt";
import Link from "next/link";
import { CategoryForm } from "@/components/order-guide/CategoryForm";
import {
    Plus,
    Layers,
    Clock,
    User,
    ArrowRight,
    Edit2,
    Trash2,
    Loader2,
    SlidersHorizontal,
    ListFilter,
    ShieldAlert,
    MoveLeft,
    Archive,
    ArchiveRestore,
    ClipboardList,
    Search,
    X,
    Copy,
} from "lucide-react";
import { useAuth } from "@/hooks/use-auth";

export default function CategoryManagement() {
    const queryClient = useQueryClient();
    const { user: authUser } = useAuth();
    const basePath = authUser?.role === "owner" ? "/owner/order-guide" : "/manager/order-guide";
    const isOwner = authUser?.role === "owner";

    /*
      Built-in roles keep the rules this page already had; only a custom role,
      which actually has a matrix, is asked. See the same note on the suppliers
      page -- useModulePermissions is blanket-true for built-ins, so applying it
      to the owner-only Delete without this branch would hand managers a button
      they have never had.

      isOwner keeps its OTHER job below untouched: liquor categories are an
      owner-only concept, which is a rule about the category, not about access.
    */
    const { canWrite, canDelete, isCustomRole } = useModulePermissions("order_guide");
    const mayEditCategories = isCustomRole ? canWrite : true;
    const mayDeleteCategories = isCustomRole ? canDelete : isOwner;

    const [isCreateOpen, setIsCreateOpen] = useState(false);
    const [editingCategory, setEditingCategory] = useState<any | null>(null);
    const [isDeletingId, setIsDeletingId] = useState<string | null>(null);
    const [categoryToDelete, setCategoryToDelete] = useState<{ id: string; name: string } | null>(null);
    const [categoryToArchive, setCategoryToArchive] = useState<{ id: string; name: string; isArchived: boolean } | null>(null);

    const [showArchived, setShowArchived] = useState(false);
    const [searchQuery, setSearchQuery] = useState("");
    const [roleFilter, setRoleFilter] = useState("all");

    const [linkingCategory, setLinkingCategory] = useState<any | null>(null);
    const [tempMappings, setTempMappings] = useState<Record<string, boolean>>({});

    const [duplicatingCategory, setDuplicatingCategory] = useState<any | null>(null);
    const [duplicateName, setDuplicateName] = useState("");
    const [duplicateItems, setDuplicateItems] = useState(true);
    const [duplicateLinks, setDuplicateLinks] = useState(true);

    // Fetch checklist templates
    const { data: checklistTemplates = [], isLoading: templatesLoading } = useQuery({
        queryKey: ["checklist-templates"],
        queryFn: () => apiGet<any[]>("/checklist-templates"),
    });

    const hasActiveTemplates = checklistTemplates.some((t: any) => t.category === "ordering" && t.is_active);

    const updateTemplateMutation = useMutation({
        mutationFn: ({ id, updates }: { id: string; updates: any }) =>
            apiPatch(`/checklist-templates/${id}`, updates),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["checklist-templates"] });
        },
        onError: (err: any) => {
            toast.error(err.message || "Failed to update checklist template mapping");
        }
    });

    const openLinkDialog = (cat: any) => {
        setLinkingCategory(cat);
        const orderingTemplates = checklistTemplates.filter((t: any) => t.category === "ordering" && t.is_active);
        const initialMappings: Record<string, boolean> = {};
        orderingTemplates.forEach((t: any) => {
            const isLinked = !t.selected_categories || t.selected_categories.length === 0 || t.selected_categories.includes(cat.category_id);
            initialMappings[t.template_id] = isLinked;
        });
        setTempMappings(initialMappings);
    };

    // Fetch categories and suppliers
    const { data: categories = [], isLoading: catsLoading } = useQuery({
        queryKey: ["order-categories", "all"],
        queryFn: () => apiGet<any[]>("/order-categories?is_archived=all"),
    });

    const { data: suppliers = [], isLoading: supsLoading } = useQuery({
        queryKey: ["order-suppliers"],
        queryFn: () => apiGet<any[]>("/order-suppliers"),
    });

    const createMutation = useMutation({
        mutationFn: (newCat: any) => apiPost("/order-categories", newCat),
        onSuccess: () => {
            toast.success("Category created successfully!");
            queryClient.invalidateQueries({ queryKey: ["order-categories"] });
            setIsCreateOpen(false);
        },
        onError: (err: any) => {
            toast.error(err.message || "Failed to create category");
        },
    });

    // After a category change, offer to apply it to shifts already in progress.
    const { changed: categoryChanged, prompt: applyOngoingPrompt } = useApplyToOngoingPrompt("/order-categories", "order category");

    const updateMutation = useMutation({
        mutationFn: ({ id, updates }: { id: string; updates: any }) =>
            apiPatch(`/order-categories/${id}`, updates),
        onSuccess: (res: unknown, variables) => {
            categoryChanged(variables.id);
            toast.success("Category updated successfully!");
            const syncWarning = (res as { sync_warning?: string | null } | null)?.sync_warning;
            if (syncWarning) toast.warning(syncWarning);
            queryClient.invalidateQueries({ queryKey: ["order-categories"] });
            setEditingCategory(null);
        },
        onError: (err: any) => {
            toast.error(err.message || "Failed to update category");
        },
    });

    const duplicateMutation = useMutation({
        mutationFn: ({ id, payload }: { id: string; payload: any }) =>
            apiPost(`/order-categories/${id}/duplicate`, payload),
        onSuccess: (created: any) => {
            toast.success(
                `Created "${created?.category_name}"` +
                (created?.items_copied ? ` with ${created.items_copied} product(s)` : "")
            );
            queryClient.invalidateQueries({ queryKey: ["order-categories"] });
            queryClient.invalidateQueries({ queryKey: ["checklist-templates"] });
            setDuplicatingCategory(null);
        },
        onError: (err: any) => {
            toast.error(err.message || "Failed to duplicate category");
        },
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) =>
            apiDelete<{ archived?: boolean; sync_warning?: string | null } | null>(`/order-categories/${id}`),
        onSuccess: (res, id) => {
            // An archived category's order task should leave shifts in progress too.
            if (res?.archived) categoryChanged(id);
            // A category with order history is archived, not deleted, so its
            // past orders and ticked tasks are kept.
            toast.success(res?.archived
                ? "Category archived — it has order history, so its past orders are kept"
                : "Category deleted");
            if (res?.sync_warning) toast.warning(res.sync_warning);
            queryClient.invalidateQueries({ queryKey: ["order-categories"] });
            setIsDeletingId(null);
            setCategoryToDelete(null);
        },
        onError: (err: any) => {
            toast.error(err.message || "Failed to delete category");
        },
    });

    const handleCreateCategory = (formData: any) => {
        // Enforce that only owners can create Liquor categories
        const isLiquor = formData.category_name.toLowerCase().includes("liquor");
        if (isLiquor && !isOwner) {
            toast.error("Only store owners can manage Liquor categories");
            return;
        }
        createMutation.mutate(formData);
    };

    const handleUpdateCategory = (formData: any) => {
        if (!editingCategory) return;
        const isLiquor = formData.category_name.toLowerCase().includes("liquor");
        if (isLiquor && !isOwner) {
            toast.error("Only store owners can manage Liquor categories");
            return;
        }
        updateMutation.mutate({ id: editingCategory.category_id, updates: formData });
    };

    // Mirrors the server's naming rule so the dialog shows the name it would pick:
    // "Dairy" → "Dairy (Copy)", and a copy of a copy → "Dairy (Copy 2)".
    const suggestDuplicateName = (sourceName: string) => {
        const base = sourceName.replace(/\s*\(Copy(?:\s+\d+)?\)\s*$/i, "").trim() || sourceName.trim();
        const taken = new Set(
            categories.map((c: any) => (c.category_name || "").toLowerCase().trim())
        );
        if (!taken.has(`${base} (copy)`)) return `${base} (Copy)`;
        for (let n = 2; n < 1000; n++) {
            const candidate = `${base} (Copy ${n})`;
            if (!taken.has(candidate.toLowerCase())) return candidate;
        }
        return `${base} (Copy)`;
    };

    const openDuplicateDialog = (cat: any) => {
        setDuplicatingCategory(cat);
        setDuplicateName(suggestDuplicateName(cat.category_name));
        setDuplicateItems(true);
        setDuplicateLinks(true);
    };

    const handleDuplicateConfirm = () => {
        if (!duplicatingCategory) return;
        const trimmed = duplicateName.trim();

        // The server rejects a manager-owned Liquor category too — catching it here
        // saves the round trip and matches the create/edit flows above.
        if (trimmed.toLowerCase().includes("liquor") && !isOwner) {
            toast.error("Only store owners can manage Liquor categories");
            return;
        }

        duplicateMutation.mutate({
            id: duplicatingCategory.category_id,
            payload: {
                // Blank means "let the server pick the next free name".
                category_name: trimmed || undefined,
                copy_items: duplicateItems,
                copy_checklist_links: duplicateLinks,
            },
        });
    };

    const handleDeleteClick = (id: string, name: string) => {
        if (!mayDeleteCategories) {
            toast.error(
                isCustomRole
                    ? "Your role can add and edit categories, but not delete them."
                    : "Only owners can delete categories."
            );
            return;
        }
        setIsDeletingId(id);
        setCategoryToDelete({ id, name });
    };

    const isLoading = catsLoading || supsLoading;

    // Helper to get supplier name
    const getSupplierName = (supplierId: string) => {
        const found = suppliers.find((s) => s.supplier_id === supplierId);
        return found ? found.supplier_name : "None (Ad-Hoc)";
    };

    const filteredCategories = React.useMemo(() => {
        let list = categories.filter((c: any) => showArchived || !c.is_archived);

        if (roleFilter !== "all") {
            list = list.filter((c: any) => c.responsible_role === roleFilter);
        }

        if (searchQuery.trim()) {
            const query = searchQuery.toLowerCase().trim();
            list = list.filter((c: any) => {
                const name = (c.category_name || "").toLowerCase();
                const supplierName = getSupplierName(c.default_supplier_id).toLowerCase();
                return name.includes(query) || supplierName.includes(query);
            });
        }

        return list;
    }, [categories, showArchived, searchQuery, roleFilter, suppliers]);

    return (
        <DashboardLayout
            role={authUser?.role === "owner" ? "owner" : "manager"}
            pageTitle={
                <span className="flex items-center gap-3">
                    <Link
                        href={basePath}
                        className="inline-flex items-center text-[hsl(var(--muted-foreground))] p-1.5 -ml-1.5 transition-transform duration-200 ease-in-out hover:-translate-x-1"
                    >
                        <MoveLeft size={20} strokeWidth={2.5} />
                    </Link>
                    <span>Product Categories</span>
                </span>
            }
            pageDescription="Group products into checklists (e.g. Fruit & Veg, Liquor, Dairy) to allocate stocktakes to daily shifts."
        >
            <div className="space-y-6">
                {/* Header Action Bar */}
                <div className="flex flex-col gap-4 bg-muted/20 border p-4 rounded-2xl">
                    <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
                        <div className="flex items-center gap-2">
                            <ListFilter className="h-4 w-4 text-muted-foreground" />
                            <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                                Total Groups: {filteredCategories.length}
                            </span>
                        </div>
                        {mayEditCategories && (
                            <Button onClick={() => setIsCreateOpen(true)} className="w-full sm:w-auto font-semibold">
                                <Plus className="mr-1.5 h-4 w-4" /> Add Category
                            </Button>
                        )}
                    </div>

                    <div className="flex flex-col sm:flex-row flex-wrap items-center gap-3 pt-2 border-t border-muted/50 w-full">
                        {/* Search Input */}
                        <div className="relative w-full sm:max-w-xs">
                            <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                            <Input
                                placeholder="Search categories or default suppliers..."
                                value={searchQuery}
                                onChange={(e) => setSearchQuery(e.target.value)}
                                className="pl-9 h-9 text-xs"
                            />
                            {searchQuery && (
                                <button
                                    onClick={() => setSearchQuery("")}
                                    className="absolute right-3 top-2.5 text-muted-foreground hover:text-foreground"
                                >
                                    <X className="h-4 w-4" />
                                </button>
                            )}
                        </div>

                        {/* Role Filter */}
                        <div className="flex items-center gap-2 w-full sm:w-auto">
                            <span className="text-xs font-semibold text-muted-foreground shrink-0">Role:</span>
                            <select
                                value={roleFilter}
                                onChange={(e) => setRoleFilter(e.target.value)}
                                className="flex h-9 w-full sm:w-36 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-3 py-1 text-xs focus:outline-none focus:ring-2 focus:ring-[hsl(var(--brand))]/20 disabled:opacity-50"
                            >
                                <option value="all">All Roles</option>
                                <option value="manager">Managers Only</option>
                                <option value="owner">Owners Only</option>
                            </select>
                        </div>

                        {/* Show Archived Checkbox */}
                        <label className="flex items-center gap-2 text-xs font-semibold cursor-pointer select-none text-muted-foreground hover:text-foreground sm:ml-auto">
                            <input
                                type="checkbox"
                                checked={showArchived}
                                onChange={(e) => setShowArchived(e.target.checked)}
                                className="rounded border-gray-300 text-brand focus:ring-brand h-4 w-4 cursor-pointer"
                            />
                            <span>Show Archived Categories</span>
                        </label>
                    </div>
                </div>

                {isLoading ? (
                    <div className="flex justify-center py-12">
                        <Loader2 className="h-8 w-8 animate-spin text-brand" />
                    </div>
                ) : filteredCategories.length === 0 ? (
                    <Card className="border-dashed border-2 text-center py-12 bg-muted/5">
                        <CardContent className="space-y-3">
                            <Layers className="h-10 w-10 text-muted-foreground mx-auto" />
                            <h4 className="font-bold text-foreground">No Categories Added</h4>
                            <p className="text-sm text-muted-foreground max-w-sm mx-auto">
                                Add your first order guide category to start managing items and stocktakes.
                            </p>
                            {mayEditCategories && (
                                <Button onClick={() => setIsCreateOpen(true)} className="mt-2 font-semibold">
                                    <Plus className="mr-1.5 h-4 w-4" /> Add First Category
                                </Button>
                            )}
                        </CardContent>
                    </Card>
                ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                        {filteredCategories.map((category) => {
                            const supplierName = getSupplierName(category.default_supplier_id);
                            const itemCount = category.item_count ?? 0;
                            const isLiquor = category.category_name.toLowerCase().includes("liquor");

                            return (
                                <Card
                                    key={category.category_id}
                                    className={`flex flex-col justify-between hover:shadow-md transition-all border ${category.is_active ? "border-border" : "border-dashed opacity-60"
                                        }`}
                                >
                                    <CardHeader className="pb-3 flex flex-row items-start justify-between gap-4">
                                        <div className="space-y-1">
                                            <div className="flex items-center gap-1.5">
                                                <CardTitle className="text-base font-bold truncate max-w-50">
                                                    {category.category_name}
                                                </CardTitle>
                                                {!category.is_active && (
                                                    <span className="text-[10px] bg-muted text-muted-foreground px-1.5 py-0.5 rounded font-semibold uppercase">
                                                        Inactive
                                                    </span>
                                                )}
                                                {category.is_archived && (
                                                    <span className="text-[10px] bg-amber-100 text-amber-800 px-1.5 py-0.5 rounded font-semibold uppercase">
                                                        Archived
                                                    </span>
                                                )}
                                                {isLiquor && (
                                                    <span className="text-[10px] bg-red-100 text-red-800 px-1.5 py-0.5 rounded font-semibold uppercase flex items-center gap-0.5">
                                                        <ShieldAlert className="h-2.5 w-2.5" /> Owner Only
                                                    </span>
                                                )}
                                            </div>
                                            <p className="text-xs text-muted-foreground">
                                                Default Supplier: <span className="font-semibold text-foreground">{supplierName}</span>
                                            </p>
                                        </div>
                                        <div className="bg-brand/5 text-brand px-2.5 py-1 rounded-lg text-xs font-extrabold shrink-0">
                                            {itemCount} {itemCount === 1 ? "item" : "items"}
                                        </div>
                                    </CardHeader>

                                    <CardContent className="space-y-4 text-xs font-semibold pb-4">
                                        <div className="grid grid-cols-2 gap-2 text-muted-foreground pt-3 border-t border-dashed">
                                            <div className="flex items-center gap-1">
                                                <Clock className="h-3.5 w-3.5" />
                                                <span>Cut-off: {category.cutoff_time ? category.cutoff_time.substring(0, 5) : "N/A"}</span>
                                            </div>
                                            <div className="flex items-center gap-1">
                                                <User className="h-3.5 w-3.5" />
                                                <span className="capitalize">{category.responsible_role}s</span>
                                            </div>
                                        </div>

                                        <div className="space-y-1 pt-1">
                                            <div className="text-[10px] text-muted-foreground uppercase tracking-wide">Schedule</div>
                                            <div className="flex flex-wrap gap-1">
                                                {category.order_days && category.order_days.length > 0 ? (
                                                    category.order_days.map((day: string) => (
                                                        <span key={day} className="bg-muted px-1.5 py-0.5 rounded text-[10px] text-foreground">
                                                            {day}
                                                        </span>
                                                    ))
                                                ) : (
                                                    <span className="bg-brand/10 px-1.5 py-0.5 rounded text-[10px] text-brand font-bold">
                                                        Daily
                                                    </span>
                                                )}
                                            </div>
                                        </div>

                                        <div className="flex items-center justify-between gap-2 pt-3 border-t">
                                            <div className="flex items-center gap-1">
                                                {/* Edit, duplicate, archive and link all write to
                                                    the category, so they travel together on
                                                    mayEditCategories. Delete is separate: it is the
                                                    one the 'Add & edit' level does not get. */}
                                                {mayEditCategories && (
                                                    <>
                                                        <Button
                                                            variant="ghost"
                                                            size="icon"
                                                            onClick={() => setEditingCategory(category)}
                                                            className="h-8 w-8 text-muted-foreground hover:text-foreground"
                                                            title="Edit Category Settings"
                                                        >
                                                            <Edit2 className="h-3.5 w-3.5" />
                                                        </Button>
                                                        <Button
                                                            variant="ghost"
                                                            size="icon"
                                                            onClick={() => openDuplicateDialog(category)}
                                                            disabled={duplicateMutation.isPending}
                                                            className="h-8 w-8 text-muted-foreground hover:text-foreground"
                                                            title="Duplicate Category"
                                                        >
                                                            <Copy className="h-3.5 w-3.5" />
                                                        </Button>
                                                        <Button
                                                            variant="ghost"
                                                            size="icon"
                                                            onClick={() => {
                                                                setCategoryToArchive({
                                                                    id: category.category_id,
                                                                    name: category.category_name,
                                                                    isArchived: category.is_archived
                                                                });
                                                            }}
                                                            className="h-8 w-8 text-muted-foreground hover:text-foreground"
                                                            title={category.is_archived ? "Unarchive Category" : "Archive Category"}
                                                        >
                                                            {category.is_archived ? (
                                                                <ArchiveRestore className="h-3.5 w-3.5" />
                                                            ) : (
                                                                <Archive className="h-3.5 w-3.5" />
                                                            )}
                                                        </Button>
                                                        <Button
                                                            variant="ghost"
                                                            size="icon"
                                                            onClick={() => openLinkDialog(category)}
                                                            disabled={!hasActiveTemplates}
                                                            className="h-8 w-8 text-muted-foreground hover:text-foreground disabled:opacity-30 disabled:pointer-events-none"
                                                            title={hasActiveTemplates ? "Link to Checklist Templates" : "No active checklist templates found"}
                                                        >
                                                            <ClipboardList className="h-3.5 w-3.5" />
                                                        </Button>
                                                    </>
                                                )}
                                                {mayDeleteCategories && (
                                                    <Button
                                                        variant="ghost"
                                                        size="icon"
                                                        onClick={() => handleDeleteClick(category.category_id, category.category_name)}
                                                        disabled={deleteMutation.isPending && isDeletingId === category.category_id}
                                                        className="h-8 w-8 text-muted-foreground hover:text-red-600 hover:bg-red-50"
                                                        title="Delete Category"
                                                    >
                                                        <Trash2 className="h-3.5 w-3.5" />
                                                    </Button>
                                                )}
                                            </div>

                                            <Button asChild size="sm" variant="ghost" className="text-brand hover:text-brand-hover hover:bg-brand/5 text-xs">
                                                <Link href={`${basePath}/categories/${category.category_id}`} className="flex items-center gap-1">
                                                    Manage Items <ArrowRight className="h-3.5 w-3.5" />
                                                </Link>
                                            </Button>
                                        </div>
                                    </CardContent>
                                </Card>
                            );
                        })}
                    </div>
                )}

                {/* Create Modal */}
                <Dialog open={isCreateOpen} onOpenChange={setIsCreateOpen}>
                    <DialogContent className="max-w-lg">
                        <DialogHeader>
                            <DialogTitle>Create New Category</DialogTitle>
                            <DialogDescription>
                                Set up a new product category group and establish order parameters.
                            </DialogDescription>
                        </DialogHeader>
                        <CategoryForm
                            suppliers={suppliers}
                            onSubmit={handleCreateCategory}
                            onCancel={() => setIsCreateOpen(false)}
                            isLoading={createMutation.isPending}
                        />
                    </DialogContent>
                </Dialog>

                {/* Edit Modal */}
                <Dialog open={!!editingCategory} onOpenChange={(open) => !open && setEditingCategory(null)}>
                    <DialogContent className="max-w-lg">
                        <DialogHeader>
                            <DialogTitle>Edit Category Settings</DialogTitle>
                            <DialogDescription>
                                Modify configurations for the selected order category.
                            </DialogDescription>
                        </DialogHeader>
                        {editingCategory && (
                            <CategoryForm
                                initialData={editingCategory}
                                suppliers={suppliers}
                                onSubmit={handleUpdateCategory}
                                onCancel={() => setEditingCategory(null)}
                                isLoading={updateMutation.isPending}
                            />
                        )}
                    </DialogContent>
                </Dialog>

                {/* Duplicate Category Dialog */}
                <Dialog
                    open={!!duplicatingCategory}
                    onOpenChange={(open) => !open && !duplicateMutation.isPending && setDuplicatingCategory(null)}
                >
                    <DialogContent className="max-w-md">
                        <DialogHeader>
                            <DialogTitle>Duplicate Category</DialogTitle>
                            <DialogDescription>
                                Creates a copy of &quot;{duplicatingCategory?.category_name}&quot; with the same
                                supplier, schedule, cut-off time and responsible role.
                            </DialogDescription>
                        </DialogHeader>

                        <div className="space-y-4 py-2">
                            <div className="space-y-2">
                                <Label htmlFor="duplicate_name" className="text-sm font-semibold">
                                    New Category Name
                                </Label>
                                <Input
                                    id="duplicate_name"
                                    value={duplicateName}
                                    onChange={(e) => setDuplicateName(e.target.value)}
                                    placeholder="Leave blank to name it automatically"
                                    disabled={duplicateMutation.isPending}
                                    autoFocus
                                />
                            </div>

                            <label className="flex items-start gap-3 p-3 border rounded-lg cursor-pointer select-none hover:bg-muted/10 transition-colors">
                                <input
                                    type="checkbox"
                                    checked={duplicateItems}
                                    onChange={(e) => setDuplicateItems(e.target.checked)}
                                    disabled={duplicateMutation.isPending}
                                    className="rounded border-gray-300 text-brand focus:ring-brand h-4 w-4 mt-0.5 cursor-pointer"
                                />
                                <div className="flex flex-col">
                                    <span className="text-sm font-semibold">Copy products</span>
                                    <span className="text-xs text-muted-foreground">
                                        Copies all {duplicatingCategory?.item_count ?? 0} product(s), including
                                        min/max levels and supplier overrides.
                                    </span>
                                </div>
                            </label>

                            <label className={`flex items-start gap-3 p-3 border rounded-lg transition-colors ${(!hasActiveTemplates || duplicateMutation.isPending) ? "opacity-50 cursor-not-allowed" : "cursor-pointer hover:bg-muted/10"}`}>
                                <input
                                    type="checkbox"
                                    checked={duplicateLinks && hasActiveTemplates}
                                    onChange={(e) => setDuplicateLinks(e.target.checked)}
                                    disabled={duplicateMutation.isPending || !hasActiveTemplates}
                                    className="rounded border-gray-300 text-brand focus:ring-brand h-4 w-4 mt-0.5 cursor-pointer"
                                />
                                <div className="flex flex-col">
                                    <span className="text-sm font-semibold">Keep checklist links</span>
                                    <span className="text-xs text-muted-foreground">
                                        Adds the copy to the same ordering checklist templates as the original.
                                    </span>
                                </div>
                            </label>
                        </div>

                        <DialogFooter className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
                            <Button
                                variant="outline"
                                onClick={() => setDuplicatingCategory(null)}
                                disabled={duplicateMutation.isPending}
                            >
                                Cancel
                            </Button>
                            <Button onClick={handleDuplicateConfirm} loading={duplicateMutation.isPending}>
                                Duplicate
                            </Button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>

                {/* Link Checklists Dialog */}
                <Dialog open={!!linkingCategory} onOpenChange={(open) => !open && setLinkingCategory(null)}>
                    <DialogContent className="max-w-md bg-white border-none shadow-2xl rounded-2xl p-6">
                        <DialogHeader className="mb-4">
                            <DialogTitle className="text-xl font-bold text-[hsl(var(--foreground))]">
                                Link "{linkingCategory?.category_name}" to Checklists
                            </DialogTitle>
                            <DialogDescription className="text-sm text-muted-foreground mt-2 leading-relaxed">
                                Assign which ordering checklist templates should include this product category when generating tasks.
                            </DialogDescription>
                        </DialogHeader>

                        {templatesLoading ? (
                            <div className="flex justify-center py-6">
                                <Loader2 className="h-6 w-6 animate-spin text-brand" />
                            </div>
                        ) : !hasActiveTemplates ? (
                            <div className="py-6 text-center text-xs text-muted-foreground italic">
                                No active ordering checklist templates found. Create one in Task Management.
                            </div>
                        ) : (
                            <div className="space-y-3 max-h-75 overflow-y-auto pr-1">
                                {checklistTemplates
                                    .filter((t: any) => t.category === "ordering" && t.is_active)
                                    .map((t: any) => {
                                        const isChecked = !!tempMappings[t.template_id];
                                        return (
                                            <label
                                                key={t.template_id}
                                                className="flex items-center gap-3 p-3.5 border border-slate-100 rounded-xl hover:bg-slate-50/50 cursor-pointer select-none transition-all"
                                            >
                                                <input
                                                    type="checkbox"
                                                    checked={isChecked}
                                                    onChange={(e) => {
                                                        setTempMappings({
                                                            ...tempMappings,
                                                            [t.template_id]: e.target.checked
                                                        });
                                                    }}
                                                    className="rounded border-gray-300 text-[hsl(var(--brand))] focus:ring-[hsl(var(--brand))]/20 h-4 w-4 cursor-pointer"
                                                />
                                                <div className="space-y-0.5">
                                                    <div className="text-xs font-bold text-slate-800">{t.name}</div>
                                                    {t.description && (
                                                        <div className="text-[10px] text-muted-foreground">{t.description}</div>
                                                    )}
                                                </div>
                                            </label>
                                        );
                                    })}
                            </div>
                        )}

                        <DialogFooter className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 mt-6">
                            <Button variant="outline" onClick={() => setLinkingCategory(null)} className="rounded-xl font-semibold">
                                Cancel
                            </Button>
                            <Button
                                onClick={async () => {
                                    if (!linkingCategory) return;
                                    const categoryId = linkingCategory.category_id;
                                    const orderingTemplates = checklistTemplates.filter((t: any) => t.category === "ordering" && t.is_active);
                                    const allActiveCategoryIds = categories.filter((c: any) => !c.is_archived && c.is_active).map((c: any) => c.category_id);

                                    const promises = orderingTemplates.map((t: any) => {
                                        const wasLinked = !t.selected_categories || t.selected_categories.length === 0 || t.selected_categories.includes(categoryId);
                                        const willBeLinked = !!tempMappings[t.template_id];

                                        if (wasLinked === willBeLinked) return Promise.resolve();

                                        let nextSelected: string[] | null = null;
                                        if (willBeLinked) {
                                            if (!t.selected_categories || t.selected_categories.length === 0) {
                                                nextSelected = null;
                                            } else {
                                                const next = [...t.selected_categories, categoryId];
                                                const hasAll = allActiveCategoryIds.every((id: string) => next.includes(id));
                                                nextSelected = hasAll ? null : next;
                                            }
                                        } else {
                                            if (!t.selected_categories || t.selected_categories.length === 0) {
                                                nextSelected = allActiveCategoryIds.filter((id: string) => id !== categoryId);
                                            } else {
                                                const next = t.selected_categories.filter((id: string) => id !== categoryId);
                                                nextSelected = next.length > 0 ? next : [];
                                            }
                                        }

                                        return updateTemplateMutation.mutateAsync({
                                            id: t.template_id,
                                            updates: {
                                                ...t,
                                                selected_categories: nextSelected
                                            }
                                        });
                                    });

                                    try {
                                        await Promise.all(promises);
                                        toast.success("Checklist mappings updated successfully!");
                                        setLinkingCategory(null);
                                    } catch (err) {
                                        // Error handled by mutation
                                    }
                                }}
                                className="rounded-xl font-bold bg-[hsl(var(--brand))] hover:bg-[hsl(var(--brand-hover))] text-white border-none"
                                disabled={updateTemplateMutation.isPending || !hasActiveTemplates}
                            >
                                Save Mappings
                            </Button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>

                {/* Delete Confirmation Modal */}
                <ConfirmationModal
                    isOpen={!!categoryToDelete}
                    onClose={() => {
                        setCategoryToDelete(null);
                        setIsDeletingId(null);
                    }}
                    onConfirm={() => {
                        if (categoryToDelete) {
                            deleteMutation.mutate(categoryToDelete.id);
                        }
                    }}
                    title="Delete Category?"
                    description={
                        categoryToDelete
                            ? `Delete the category "${categoryToDelete.name}"? Its pending ordering tasks are removed from upcoming shifts. If it has any order history, it is archived instead, so past orders and completed tasks are kept; a category that was never used is deleted with its products.`
                            : ""
                    }
                    confirmLabel="Delete"
                    cancelLabel="Cancel"
                    variant="danger"
                    isLoading={deleteMutation.isPending}
                />

                {/* Archive Confirmation Modal */}
                <ConfirmationModal
                    isOpen={!!categoryToArchive}
                    onClose={() => setCategoryToArchive(null)}
                    onConfirm={() => {
                        if (categoryToArchive) {
                            updateMutation.mutate({
                                id: categoryToArchive.id,
                                updates: { is_archived: !categoryToArchive.isArchived }
                            }, {
                                onSuccess: () => {
                                    setCategoryToArchive(null);
                                }
                            });
                        }
                    }}
                    title={categoryToArchive?.isArchived ? "Unarchive Category?" : "Archive Category?"}
                    description={`Are you sure you want to ${categoryToArchive?.isArchived ? "unarchive" : "archive"} the category "${categoryToArchive?.name}"?`}
                    confirmLabel={categoryToArchive?.isArchived ? "Unarchive" : "Archive"}
                    cancelLabel="Cancel"
                    variant={categoryToArchive?.isArchived ? undefined : "warning"}
                    isLoading={updateMutation.isPending}
                />
            </div>
            {applyOngoingPrompt}
        </DashboardLayout>
    );
}
