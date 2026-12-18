"use client";

import { DashboardLayout } from "@/components/layout";
import { type PickableTaskType } from "@/components/sales-entry/task-type-picker";
import { AddTemplateTaskDialog } from "@/components/checklists/add-template-task-dialog";
import { TaskDueTimesChip } from "@/components/checklists/due-times-editor";
import { TemplateCoverageWarning } from "@/components/checklists/template-coverage-warning";
import { DEFAULT_MONTHLY_WINDOW, MonthlyScheduleFields, windowDraftOf, windowPayload, type MonthlyWindowDraft } from "@/components/checklists/monthly-schedule-fields";
import { NewFeatureBadge, SalesEntryChip, SALES_ENTRY_ROW_CLASS } from "@/components/sales-entry/sales-entry-badges";
import { ORDER_TEMPLATE_TASK_MESSAGE } from "@/lib/sales-entry";
import { Input } from "@/components/ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
    Dialog,
    DialogContent,
    DialogBody,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger
} from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { apiDelete, apiGet, apiPost, apiPut } from "@/lib/api-client";
import { useModulePermissions } from "@/hooks/use-permissions";
import { cn } from "@/lib/utils";
import type { ChecklistTemplate, ChecklistTemplateItem, ShiftTypeTemplateDefault } from "@/types/database";
import { AutoTextarea } from "@/components/ui/auto-textarea";
import { DragDropContext, Draggable, Droppable, DropResult } from '@hello-pangea/dnd';
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    AlertCircle,
    BarChart3,
    CheckCircle2,
    ChevronDown,
    ChevronRight,
    ClipboardList,
    Clock,
    Edit3,
    GripVertical,
    LayoutGrid,
    MoreHorizontal,
    Plus,
    Search,
    Settings2,
    Trash2,
    ArrowLeft,
    ChevronLeft,
    Check,
    X,
    Camera,
    Boxes,
    Receipt,
    AlertTriangle
} from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState, useRef } from "react";
import { toast } from "sonner";
import { useConfirm } from "@/components/ui/use-confirm";
import { useApplyToOngoingPrompt } from "@/components/shifts/apply-to-ongoing-prompt";
import { useRealtimeInvalidator } from "@/hooks/use-realtime-invalidator";

const CATEGORIES = [
    { id: 'morning', label: 'Morning' },
    { id: 'afternoon', label: 'Afternoon' },
    { id: 'closing', label: 'Closing' },
    { id: 'delivery', label: 'Delivery' },
    { id: 'ordering', label: 'Ordering' },
    { id: 'manager', label: 'Manager' },
    { id: 'daily', label: 'Daily' },
    { id: 'weekly', label: 'Weekly' },
    { id: 'fortnightly', label: 'Fortnightly' },
    { id: 'monthly', label: 'Monthly' },
];

const CATEGORY_COLORS: Record<string, { bg: string, text: string, border: string, dot: string }> = {
    morning: {
        bg: 'bg-amber-100/80 dark:bg-amber-950/60',
        text: 'text-amber-900 dark:text-amber-200',
        border: 'border-amber-400/50 dark:border-amber-700/60',
        dot: 'bg-amber-500'
    },
    afternoon: {
        bg: 'bg-orange-100/80 dark:bg-orange-950/60',
        text: 'text-orange-900 dark:text-orange-200',
        border: 'border-orange-400/50 dark:border-orange-700/60',
        dot: 'bg-orange-500'
    },
    evening: {
        bg: 'bg-yellow-100/80 dark:bg-yellow-950/60',
        text: 'text-yellow-900 dark:text-yellow-200',
        border: 'border-yellow-400/50 dark:border-yellow-700/60',
        dot: 'bg-yellow-500'
    },
    closing: {
        bg: 'bg-indigo-100/80 dark:bg-indigo-950/60',
        text: 'text-indigo-900 dark:text-indigo-200',
        border: 'border-indigo-400/50 dark:border-indigo-700/60',
        dot: 'bg-indigo-500'
    },
    delivery: {
        bg: 'bg-emerald-100/80 dark:bg-emerald-950/60',
        text: 'text-emerald-900 dark:text-emerald-200',
        border: 'border-emerald-400/50 dark:border-emerald-700/60',
        dot: 'bg-emerald-500'
    },
    ordering: {
        bg: 'bg-blue-100/80 dark:bg-blue-950/60',
        text: 'text-blue-900 dark:text-blue-200',
        border: 'border-blue-400/50 dark:border-blue-700/60',
        dot: 'bg-blue-500'
    },
    manager: {
        bg: 'bg-purple-100/80 dark:bg-purple-950/60',
        text: 'text-purple-900 dark:text-purple-200',
        border: 'border-purple-400/50 dark:border-purple-700/60',
        dot: 'bg-purple-500'
    },
    daily: {
        bg: 'bg-cyan-100/80 dark:bg-cyan-950/60',
        text: 'text-cyan-900 dark:text-cyan-200',
        border: 'border-cyan-400/50 dark:border-cyan-700/60',
        dot: 'bg-cyan-500'
    },
    weekly: {
        bg: 'bg-violet-100/80 dark:bg-violet-950/60',
        text: 'text-violet-900 dark:text-violet-200',
        border: 'border-violet-400/50 dark:border-violet-700/60',
        dot: 'bg-violet-500'
    },
    fortnightly: {
        bg: 'bg-fuchsia-100/80 dark:bg-fuchsia-950/60',
        text: 'text-fuchsia-900 dark:text-fuchsia-200',
        border: 'border-fuchsia-400/50 dark:border-fuchsia-700/60',
        dot: 'bg-fuchsia-500'
    },
    monthly: {
        bg: 'bg-rose-100/80 dark:bg-rose-950/60',
        text: 'text-rose-900 dark:text-rose-200',
        border: 'border-rose-400/50 dark:border-rose-700/60',
        dot: 'bg-rose-500'
    },
};

const getCategoryColor = (category?: string) => {
    const key = (category || "").toLowerCase().trim();
    return CATEGORY_COLORS[key] || {
        bg: 'bg-[hsl(var(--brand-light))]/60 dark:bg-[hsl(var(--brand))]/20',
        text: 'text-[hsl(var(--brand))] dark:text-[hsl(var(--brand-light))]',
        border: 'border-[hsl(var(--brand))]/40',
        dot: 'bg-[hsl(var(--brand))]'
    };
};

const SHIFT_TYPES = ['morning', 'afternoon', 'evening', 'closing', 'delivery', 'ordering', 'manager', 'daily'];

export default function ChecklistsPage() {
    const [confirm, confirmDialog] = useConfirm();
    const getCleanCategoryId = (idOrJson: string) => {
        try {
            if (idOrJson.startsWith('{')) {
                return JSON.parse(idOrJson).id;
            }
        } catch (e) { }
        return idOrJson;
    };

    const queryClient = useQueryClient();
    const creatingItemsRef = useRef<Set<string>>(new Set());
    const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);
    const [searchQuery, setSearchQuery] = useState("");
    const [isSearchOpen, setIsSearchOpen] = useState(false);
    const [isCreateDialogOpen, setIsCreateDialogOpen] = useState(false);
    const [isEditDialogOpen, setIsEditDialogOpen] = useState(false);
    const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
    const [isBulkDeleteDialogOpen, setIsBulkDeleteDialogOpen] = useState(false);
    const [selectedTaskIds, setSelectedTaskIds] = useState<string[]>([]);
    const [newTemplate, setNewTemplate] = useState({ name: '', category: 'morning', description: '' });
    const [customShiftTypes, setCustomShiftTypes] = useState<string[]>(() => {
        if (typeof window !== 'undefined') {
            const saved = localStorage.getItem('custom_shift_types');
            return saved ? JSON.parse(saved) : [];
        }
        return [];
    });

    useEffect(() => {
        localStorage.setItem('custom_shift_types', JSON.stringify(customShiftTypes));
    }, [customShiftTypes]);
    const [newShiftTypeName, setNewShiftTypeName] = useState("");

    const [isDeleteTaskDialogOpen, setIsDeleteTaskDialogOpen] = useState(false);
    /*
      Removing a template or a task is a DELETE on /api/checklist-templates,
      which asks for 'delete' on `checklists`. Editing and adding stay ungated:
      they are 'write', which the "Add & edit" level already clears. So that
      level builds task lists and cannot destroy them.
    */
    const { canDelete: canDeleteChecklists } = useModulePermissions('checklists');

    const [taskToDelete, setTaskToDelete] = useState<{ id: string; itemId: string; text?: string } | null>(null);

    const [isAddTaskDialogOpen, setIsAddTaskDialogOpen] = useState(false);
    const [isManageCategoriesDialogOpen, setIsManageCategoriesDialogOpen] = useState(false);
    const [newTaskType, setNewTaskType] = useState<PickableTaskType>("task");
    const [editTemplateName, setEditTemplateName] = useState("");
    const [editTemplateCategory, setEditTemplateCategory] = useState("morning");
    const [editTemplateDescription, setEditTemplateDescription] = useState("");
    const [newSelectedCategories, setNewSelectedCategories] = useState<string[]>([]);
    const [editSelectedCategories, setEditSelectedCategories] = useState<string[]>([]);
    const [dialogSelectedCategories, setDialogSelectedCategories] = useState<string[]>([]);
    const [newTemplateScheduleDay, setNewTemplateScheduleDay] = useState("1");
    // Monthly deadline window (migration 069): "On one day" or "By a deadline".
    const [newTemplateWindow, setNewTemplateWindow] = useState<MonthlyWindowDraft>(DEFAULT_MONTHLY_WINDOW);
    const [editTemplateWindow, setEditTemplateWindow] = useState<MonthlyWindowDraft>(DEFAULT_MONTHLY_WINDOW);
    const [editTemplateScheduleDay, setEditTemplateScheduleDay] = useState("1");
    const [editingCategoryId, setEditingCategoryId] = useState<string | null>(null);
    const [editCategoryName, setEditCategoryName] = useState("");
    const [editCategoryInstructions, setEditCategoryInstructions] = useState("");
    const [collapsedCategories, setCollapsedCategories] = useState<Record<string, boolean>>({});
    const [collapsedShiftTypes, setCollapsedShiftTypes] = useState<Record<string, boolean>>({});

    const realtimeConfigs = useMemo(() => {
        const configs = [
            {
                table: 'ChecklistTemplate',
                queryKeys: [['checklist-templates']]
            },
            {
                table: 'ShiftTypeTemplateDefault',
                queryKeys: [['shift-type-templates']]
            },
            {
                table: 'OrderCategory',
                queryKeys: [['order-categories-active']]
            }
        ];

        if (selectedTemplateId) {
            configs.push({
                table: 'ChecklistTemplate',
                queryKeys: [['checklist-template', selectedTemplateId]]
            });
            configs.push({
                table: 'ChecklistTemplateItem',
                queryKeys: [['checklist-template', selectedTemplateId]]
            });
        }

        return configs;
    }, [selectedTemplateId]);

    useRealtimeInvalidator(realtimeConfigs);

    const { data: mappings = [], isLoading: isLoadingMappings } = useQuery({
        queryKey: ["shift-type-templates"],
        queryFn: () => apiGet<ShiftTypeTemplateDefault[]>("/shift-type-templates"),
    });

    const dynamicShiftTypes = useMemo(() => {
        const baseTypes = ['morning', 'afternoon', 'evening', 'closing', 'delivery', 'ordering', 'manager', 'daily'];
        const mappedTypes = mappings.map(m => m.shift_type.toLowerCase());
        return Array.from(new Set([...baseTypes, ...mappedTypes, ...customShiftTypes]));
    }, [mappings, customShiftTypes]);

    // Queries
    const { data: templates = [], isLoading: isLoadingTemplates } = useQuery({
        queryKey: ["checklist-templates"],
        queryFn: () => apiGet<ChecklistTemplate[]>("/checklist-templates"),
        staleTime: 5 * 60 * 1000,
    });

    const { data: orderCategories = [] } = useQuery<any[]>({
        queryKey: ["order-categories-active"],
        queryFn: () => apiGet("/order-categories?is_active=true"),
        staleTime: 5 * 60 * 1000,
    });

    const { data: complianceTemplates = [] } = useQuery<any[]>({
        queryKey: ["compliance-templates-active"],
        queryFn: () => apiGet("/compliance-templates?is_active=true"),
        staleTime: 5 * 60 * 1000,
    });

    const { data: selectedTemplate, isLoading: isLoadingDetails } = useQuery({
        queryKey: ["checklist-template", selectedTemplateId],
        queryFn: () => apiGet<ChecklistTemplate & { items: ChecklistTemplateItem[] }>(`/checklist-templates/${selectedTemplateId}`),
        enabled: !!selectedTemplateId,
        staleTime: 5 * 60 * 1000,
    });

    useEffect(() => {
        setSelectedTaskIds([]);
    }, [selectedTemplateId]);

    useEffect(() => {
        if (selectedTemplate && selectedTemplate.category === 'ordering' && orderCategories.length > 0) {
            const rawCats = selectedTemplate.selected_categories || [];
            const items = selectedTemplate.items || [];
            const missingCatIds = rawCats.filter((catId: string) => {
                return !items.some((item: any) =>
                    item.instructions?.includes(`[category_id:${catId}]`)
                ) && !creatingItemsRef.current.has(catId);
            });

            if (missingCatIds.length > 0) {
                missingCatIds.forEach(id => creatingItemsRef.current.add(id));

                const migrateAndCreate = async () => {
                    for (const catId of missingCatIds) {
                        const cat = orderCategories.find((c: any) => c.category_id === catId);
                        if (cat) {
                            const preExistingItem = items.find((item: any) => {
                                const text = item.task_text.toLowerCase();
                                const catName = cat.category_name.toLowerCase();
                                return text.includes(catName) && text.includes('order');
                            });

                            if (preExistingItem) {
                                const newInstructions = preExistingItem.instructions
                                    ? `${preExistingItem.instructions} [category_id:${cat.category_id}]`
                                    : `Complete product order checklist tasks for ${cat.category_name}. [category_id:${cat.category_id}]`;
                                try {
                                    await apiPut(`/checklist-templates/${selectedTemplate.template_id}/items/${preExistingItem.item_id}`, {
                                        task_text: preExistingItem.task_text,
                                        instructions: newInstructions,
                                        is_required: preExistingItem.is_required,
                                        is_active: preExistingItem.is_active
                                    });
                                } catch (e) {
                                    console.error("Failed to migrate existing category item", e);
                                    creatingItemsRef.current.delete(catId);
                                }
                            } else {
                                try {
                                    await apiPost(`/checklist-templates/${selectedTemplate.template_id}/items`, {
                                        task_text: `Order ${cat.category_name}`,
                                        instructions: `Complete product order checklist tasks for ${cat.category_name}. [category_id:${cat.category_id}]`,
                                        is_required: true,
                                        is_active: true
                                    });
                                } catch (e) {
                                    console.error("Failed to auto-create category item", e);
                                    creatingItemsRef.current.delete(catId);
                                }
                            }
                        }
                    }
                    await queryClient.invalidateQueries({ queryKey: ["checklist-template", selectedTemplate.template_id] });
                    await queryClient.invalidateQueries({ queryKey: ["checklist-templates"] });
                    missingCatIds.forEach(id => creatingItemsRef.current.delete(id));
                };
                migrateAndCreate();
            }
        }
    }, [selectedTemplate, orderCategories, queryClient]);

    // Mutations
    const createTemplateMutation = useMutation({
        mutationFn: (data: any) => apiPost("/checklist-templates", data),
        onSuccess: async (data: any) => {
            toast.success("Template created successfully");
            queryClient.invalidateQueries({ queryKey: ["checklist-templates"] });
            setIsCreateDialogOpen(false);
            setNewTemplate({ name: '', category: 'morning', description: '' });
            setNewTemplateWindow(DEFAULT_MONTHLY_WINDOW);
            setNewSelectedCategories([]);
            setSelectedTemplateId(data.template_id);
        },
        onError: (err: any) => toast.error(err.message),
    });

    const deleteTemplateMutation = useMutation({
        mutationFn: (id: string) => apiDelete(`/checklist-templates/${id}`),
        onSuccess: () => {
            toast.success("Template deleted");
            queryClient.invalidateQueries({ queryKey: ["checklist-templates"] });
            if (selectedTemplateId === deleteTemplateMutation.variables) {
                setSelectedTemplateId(null);
            }
        },
        onError: (err: any) => toast.error(err.message),
    });

    // After a template change, offer to apply it to shifts already in progress.
    const { changed: templateChanged, prompt: applyOngoingPrompt } = useApplyToOngoingPrompt();

    const updateTemplateMutation = useMutation({
        mutationFn: ({ id, data }: { id: string, data: any }) => apiPut(`/checklist-templates/${id}`, data),
        onSuccess: (res: unknown, variables) => {
            templateChanged(variables.id);
            toast.success("Template updated successfully");
            const syncWarning = (res as { sync_warning?: string | null } | null)?.sync_warning;
            if (syncWarning) toast.warning(syncWarning);
            queryClient.invalidateQueries({ queryKey: ["checklist-templates"] });
            queryClient.invalidateQueries({ queryKey: ["checklist-template", selectedTemplateId] });
            setIsEditDialogOpen(false);
        },
        onError: (err: any) => toast.error(err.message),
    });

    const updateItemMutation = useMutation({
        mutationFn: ({ id, itemId, data }: { id: string, itemId: string, data: any }) =>
            apiPut<any>(`/checklist-templates/${id}/items/${itemId}`, data),
        onMutate: async ({ id, itemId, data }) => {
            await queryClient.cancelQueries({ queryKey: ["checklist-template", id] });
            const previousTemplate = queryClient.getQueryData(["checklist-template", id]);

            queryClient.setQueryData(["checklist-template", id], (old: any) => {
                if (!old || !old.items) return old;
                return {
                    ...old,
                    items: old.items.map((item: any) =>
                        item.item_id === itemId ? { ...item, ...data } : item
                    )
                };
            });

            return { previousTemplate, id };
        },
        onError: (err: any, variables, context: any) => {
            if (context?.previousTemplate && context?.id) {
                queryClient.setQueryData(["checklist-template", context.id], context.previousTemplate);
            }
            toast.error(err.message || "Failed to update item");
        },
        onSuccess: (res, variables) => {
            templateChanged(variables.id);
            // The template row saved but the open shifts did not pick it up.
            // Silently swallowing this is how a compliance form linked to a task
            // could go missing from the shift it was meant for.
            if (res?.sync_warning) toast.warning(res.sync_warning);
        },
        onSettled: (data, error, variables) => {
            if (variables?.id) {
                queryClient.invalidateQueries({ queryKey: ["checklist-template", variables.id] });
            }
        },
    });

    const reorderItemsMutation = useMutation({
        mutationFn: ({ id, items }: { id: string, items: any[] }) =>
            apiPut(`/checklist-templates/${id}/items`, { items }),
        onSuccess: (_, variables) => templateChanged(variables.id),
        onError: (err: any) => toast.error(err.message),
    });

    const reorderTemplatesMutation = useMutation({
        mutationFn: (reorders: any[]) => apiPut("/checklist-templates/reorder", { reorders }),
        onSuccess: () => {
            // queryClient.invalidateQueries({ queryKey: ["checklist-templates"] }); // Optional: Avoid invalidation to prevent jitter since we optimistically updated
        },
        onError: (err: any) => toast.error(err.message),
    });

    const addItemMutation = useMutation({
        mutationFn: ({ id, data }: { id: string, data: any }) =>
            apiPost(`/checklist-templates/${id}/items`, data),
        onSuccess: (created: any, variables) => {
            // Show the new task at once: the reload below takes a second or
            // two (the server also updates upcoming shifts), and the list
            // used to sit unchanged under the "Task added" toast meanwhile.
            if (created?.item_id) {
                queryClient.setQueryData(["checklist-template", variables.id], (old: any) =>
                    old && Array.isArray(old.items) && !old.items.some((i: any) => i.item_id === created.item_id)
                        ? { ...old, items: [...old.items, created] }
                        : old);
            }
            templateChanged(variables.id);
            toast.success("Task added");
            queryClient.invalidateQueries({ queryKey: ["checklist-template", selectedTemplateId] });
            queryClient.invalidateQueries({ queryKey: ["checklist-templates"] });
        },
        onError: (err: any) => toast.error(err.message),
    });

    const removeItemMutation = useMutation({
        mutationFn: ({ id, itemId }: { id: string, itemId: string }) =>
            apiDelete(`/checklist-templates/${id}/items/${itemId}`),
        onSuccess: (res: unknown, variables) => {
            templateChanged(variables.id);
            toast.success("Task removed successfully");
            const syncWarning = (res as { sync_warning?: string | null } | null)?.sync_warning;
            if (syncWarning) toast.warning(syncWarning);
            queryClient.invalidateQueries({ queryKey: ["checklist-template", selectedTemplateId] });
            queryClient.invalidateQueries({ queryKey: ["checklist-templates"] });
        },
        onError: (err: any) => toast.error(err.message),
    });

    const bulkDeleteItemsMutation = useMutation({
        mutationFn: async ({ id, itemIds }: { id: string, itemIds: string[] }) => {
            const promises = itemIds.map(itemId => apiDelete(`/checklist-templates/${id}/items/${itemId}`));
            return Promise.all(promises);
        },
        onSuccess: (_, variables) => {
            templateChanged(variables.id);
            toast.success(`${variables.itemIds.length} tasks deleted successfully`);
            setSelectedTaskIds([]);
            setIsBulkDeleteDialogOpen(false);
            queryClient.invalidateQueries({ queryKey: ["checklist-template", selectedTemplateId] });
            queryClient.invalidateQueries({ queryKey: ["checklist-templates"] });
        },
        onError: (err: any) => toast.error(err.message || "Failed to delete selected tasks"),
    });

    const applyMappingMutation = useMutation({
        mutationFn: (shiftType: string) =>
            apiPost<{ shifts: number; added: number; removed: number }>("/shift-type-templates/apply", { shift_type: shiftType }),
        onSuccess: (res: any) => {
            toast.success(`Updated ${res?.shifts ?? 0} shift(s): ${res?.added ?? 0} task(s) added, ${res?.removed ?? 0} removed`);
            queryClient.invalidateQueries({ queryKey: ["shifts"] });
            queryClient.invalidateQueries({ queryKey: ["shift-checklist"] });
        },
        onError: (err: Error) => toast.error(err.message || "Could not update upcoming shifts"),
    });

    const updateMappingMutation = useMutation({
        mutationFn: ({ shiftType, templateId, action }: { shiftType: string, templateId: string, action: 'add' | 'remove' }) => {
            if (action === 'add') {
                return apiPost("/shift-type-templates", { shift_type: shiftType, template_id: templateId });
            } else {
                return apiDelete(`/shift-type-templates?shift_type=${shiftType}&template_id=${templateId}`);
            }
        },
        onSuccess: (data: unknown, { shiftType, action }) => {
            queryClient.invalidateQueries({ queryKey: ["shift-type-templates"] });
            // Changing the mapping does not touch existing shifts. Offer to
            // bring the upcoming ones in line; nothing changes unless asked.
            const count = (data as { upcoming_shift_count?: number | null } | null)?.upcoming_shift_count ?? 0;
            if (count > 0) {
                const label = shiftType.charAt(0).toUpperCase() + shiftType.slice(1);
                toast(`${label} template ${action === "add" ? "added" : "removed"}`, {
                    description: `Update ${count} upcoming ${label} shift${count === 1 ? "" : "s"} now? Tasks already ticked are kept.`,
                    duration: 15000,
                    action: { label: "Update", onClick: () => applyMappingMutation.mutate(shiftType) },
                });
            }
        },
        onError: (err: any) => toast.error(err.message),
    });

    const filteredTemplates = useMemo(() => {
        return templates.filter(t =>
            t.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
            t.category.toLowerCase().includes(searchQuery.toLowerCase())
        );
    }, [templates, searchQuery]);

    const templatesByCategory = useMemo(() => {
        const grouped: Record<string, ChecklistTemplate[]> = {};
        filteredTemplates.forEach(t => {
            if (!grouped[t.category]) grouped[t.category] = [];
            grouped[t.category].push(t);
        });
        return grouped;
    }, [filteredTemplates]);

    const handleCreateTemplate = () => {
        if (!newTemplate.name) return toast.error("Template name is required");

        let scheduleVal: string[] | null = null;
        if (newTemplate.category === 'ordering') {
            scheduleVal = newSelectedCategories;
        } else if (['weekly', 'fortnightly', 'monthly'].includes(newTemplate.category)) {
            scheduleVal = [newTemplateScheduleDay];
        }

        createTemplateMutation.mutate({
            ...newTemplate,
            selected_categories: scheduleVal,
            ...(newTemplate.category === 'monthly' ? windowPayload(newTemplateWindow) : {}),
        });
    };

    /** On an order template the add buttons are hidden; this is the backstop. */
    const canAddTasks = !!selectedTemplate && selectedTemplate.category !== "ordering";

    const handleAddTask = (type: PickableTaskType = "task") => {
        if (!canAddTasks) {
            toast.error(ORDER_TEMPLATE_TASK_MESSAGE);
            return;
        }
        setNewTaskType(type);
        setIsAddTaskDialogOpen(true);
    };


    const handleManageCategories = () => {
        if (!selectedTemplateId || !selectedTemplate) return;
        setDialogSelectedCategories(selectedTemplate.selected_categories || []);
        setIsManageCategoriesDialogOpen(true);
    };


    const handleDeleteTemplateConfirm = () => {
        if (!selectedTemplate) return;
        deleteTemplateMutation.mutate(selectedTemplate.template_id, {
            onSuccess: () => {
                setIsDeleteDialogOpen(false);
            }
        });
    };

    const handleDeleteTaskConfirm = () => {
        if (!taskToDelete) return;
        removeItemMutation.mutate(taskToDelete, {
            onSuccess: () => {
                setIsDeleteTaskDialogOpen(false);
                setTaskToDelete(null);
            }
        });
    };

    const handleEditTemplateClick = () => {
        if (!selectedTemplate) return;
        setEditTemplateName(selectedTemplate.name);
        setEditTemplateCategory(selectedTemplate.category);
        setEditTemplateDescription(selectedTemplate.description || "");
        setEditSelectedCategories(selectedTemplate.selected_categories || []);
        setEditTemplateWindow(windowDraftOf(selectedTemplate));
        if (['weekly', 'fortnightly', 'monthly'].includes(selectedTemplate.category)) {
            setEditTemplateScheduleDay(selectedTemplate.selected_categories?.[0] || "1");
        } else {
            setEditTemplateScheduleDay("1");
        }
        setIsEditDialogOpen(true);
    };

    const handleUpdateTemplate = () => {
        if (!selectedTemplateId || !selectedTemplate) return;
        if (!editTemplateName.trim()) {
            toast.error("Template name is required");
            return;
        }

        let scheduleVal: string[] | null = null;
        if (editTemplateCategory === 'ordering') {
            scheduleVal = editSelectedCategories;
        } else if (['weekly', 'fortnightly', 'monthly'].includes(editTemplateCategory)) {
            scheduleVal = [editTemplateScheduleDay];
        }

        const prevSelected = selectedTemplate.selected_categories || [];
        const nextSelected = editTemplateCategory === 'ordering' ? editSelectedCategories : [];
        const addedCats = nextSelected.filter(id => !prevSelected.includes(id));
        const removedCats = prevSelected.filter(id => !nextSelected.includes(id));

        updateTemplateMutation.mutate({
            id: selectedTemplateId,
            data: {
                name: editTemplateName.trim(),
                category: editTemplateCategory,
                description: editTemplateDescription.trim() || null,
                is_active: selectedTemplate.is_active,
                selected_categories: scheduleVal,
                ...(editTemplateCategory === 'monthly' ? windowPayload(editTemplateWindow) : {}),
            }
        }, {
            onSuccess: async () => {
                // Delete items for removed categories
                const items = selectedTemplate.items || [];
                for (const catId of removedCats) {
                    const matchedItem = items.find((item: any) =>
                        item.instructions?.includes(`[category_id:${catId}]`)
                    );
                    if (matchedItem) {
                        try {
                            await apiDelete(`/checklist-templates/${selectedTemplateId}/items/${matchedItem.item_id}`);
                        } catch (e) {
                            console.error("Failed to delete category item during edit", e);
                        }
                    }
                }
                queryClient.invalidateQueries({ queryKey: ["checklist-template", selectedTemplateId] });
            }
        });
    };

    const handleTaskDragEnd = (result: DropResult) => {
        const { source, destination } = result;

        if (!destination) return;
        if (source.index === destination.index) return;
        if (!selectedTemplate) return;

        // Optimistic update
        const items = Array.from(selectedTemplate.items || []);
        const [reorderedItem] = items.splice(source.index, 1);
        items.splice(destination.index, 0, reorderedItem);

        const updatedItems = items.map((item, index) => ({
            ...item,
            sort_order: index
        }));

        queryClient.setQueryData(
            ["checklist-template", selectedTemplateId],
            { ...selectedTemplate, items: updatedItems }
        );

        // Save to backend
        reorderItemsMutation.mutate({
            id: selectedTemplate.template_id,
            items: updatedItems.map(i => ({
                item_id: i.item_id,
                sort_order: i.sort_order,
                task_text: i.task_text,
                instructions: i.instructions,
                is_required: i.is_required,
                is_active: i.is_active,
                template_id: i.template_id,
                business_id: i.business_id,
            }))
        });
    };

    // handle drag end for reordering templates within and across categories
    const handleDragEnd = (result: DropResult) => {
        const { source, destination } = result;

        // 1. Dropped outside a valid droppable area
        if (!destination) return;

        // 2. Dropped in the exact same spot
        if (source.droppableId === destination.droppableId && source.index === destination.index) {
            return;
        }

        const sourceCategory = source.droppableId;
        const destCategory = destination.droppableId;

        // 3. Get the current templates directly from the TanStack Query cache
        const currentTemplates = queryClient.getQueryData<ChecklistTemplate[]>(["checklist-templates"]) || [];

        // 4. Group current cached templates by category so we can modify the slices safely
        const grouped: Record<string, ChecklistTemplate[]> = {};
        currentTemplates.forEach(t => {
            if (!grouped[t.category]) grouped[t.category] = [];
            grouped[t.category].push(t);
        });

        const sourceItems = [...(grouped[sourceCategory] || [])];
        const destItems = sourceCategory === destCategory
            ? sourceItems
            : [...(grouped[destCategory] || [])];

        // 5. Pull out the dragged template
        const [movedItem] = sourceItems.splice(source.index, 1);

        // 6. Update its category string to match the destination category
        const updatedMovedItem = {
            ...movedItem,
            category: destCategory
        };

        // 7. Insert it into its new index position
        destItems.splice(destination.index, 0, updatedMovedItem);

        // 8. Reconstruct the final flattened array for the cache
        const untouchedTemplates = currentTemplates.filter(
            (t) => t.category !== sourceCategory && t.category !== destCategory
        );

        const finalTemplates = sourceCategory === destCategory
            ? [...untouchedTemplates, ...sourceItems]
            : [...untouchedTemplates, ...sourceItems, ...destItems];

        // 9. Optimistically update the TanStack Query cache so the UI updates instantly
        queryClient.setQueryData(["checklist-templates"], finalTemplates);

        // 10. Persist changes to your database
        if (sourceCategory !== destCategory) {
            // If it switched categories, fire your existing update mutation
            updateTemplateMutation.mutate({
                id: updatedMovedItem.template_id,
                data: {
                    name: updatedMovedItem.name,
                    category: destCategory,
                    description: updatedMovedItem.description,
                    is_active: updatedMovedItem.is_active
                }
            });
            // Also update the sort_order of items in the destination category
            reorderTemplatesMutation.mutate(
                destItems.map((t, idx) => ({ template_id: t.template_id, sort_order: idx }))
            );
        } else {
            // Reordering items within the same category
            reorderTemplatesMutation.mutate(
                destItems.map((t, idx) => ({ template_id: t.template_id, sort_order: idx }))
            );
        }
    };

    const additionalItems = useMemo(() => {
        if (!selectedTemplate) return [];
        return (selectedTemplate.items || []).filter((item: any) =>
            !item.instructions?.includes('[category_id:')
        );
    }, [selectedTemplate]);

    const requiredTasksCount = useMemo(() => {
        if (!selectedTemplate?.items) return 0;
        return selectedTemplate.items.filter((i: any) => i.is_required).length;
    }, [selectedTemplate]);

    const photoTasksCount = useMemo(() => {
        if (!selectedTemplate?.items) return 0;
        return selectedTemplate.items.filter((i: any) => i.proof_image_required).length;
    }, [selectedTemplate]);

    return (
        <DashboardLayout role="manager" pageTitle="Task Management" pageDescription="Manage shift task templates">
            <div className="flex flex-col md:flex-row md:h-[calc(100vh-180px)] gap-6 min-h-0 flex-1">

                {/* Left Panel: Template List */}
                <div className={cn("w-full md:w-80 flex flex-col bg-transparent md:bg-[hsl(var(--card))] border-0 md:border md:border-[hsl(var(--border))] rounded-none md:rounded-2xl shadow-none md:shadow-sm shrink-0 min-h-0 overflow-hidden h-full", selectedTemplateId ? "hidden md:flex" : "flex")}>
                    {/* Fixed/Sticky Header with Search Icon Toggle - Flush with TopNav */}
                    <div className="sticky top-0 z-20 -mx-4 md:mx-0 px-4 md:p-4 py-3 bg-[hsl(var(--background))]/95 md:bg-[hsl(var(--card))] backdrop-blur-md border-b border-[hsl(var(--border))] space-y-3 shrink-0">
                        <div className="flex items-center justify-between">
                            <h2 className="font-bold text-lg flex items-center gap-2 text-[hsl(var(--foreground))]">
                                <ClipboardList size={20} className="text-[hsl(var(--brand))]" />
                                Templates
                            </h2>
                            <div className="flex items-center gap-1.5">
                                <Button
                                    size="icon"
                                    variant="ghost"
                                    className={cn(
                                        "h-8 w-8 rounded-full transition-colors",
                                        (isSearchOpen || searchQuery)
                                            ? "bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))]"
                                            : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                                    )}
                                    title="Search templates"
                                    onClick={() => {
                                        setIsSearchOpen(prev => !prev);
                                        if (isSearchOpen && searchQuery) {
                                            setSearchQuery("");
                                        }
                                    }}
                                >
                                    <Search size={18} />
                                </Button>
                                <Link href="/manager/checklists/audit">
                                    <Button size="icon" variant="ghost" className="h-8 w-8 rounded-full text-[hsl(var(--brand))]" title="Audit Logs">
                                        <BarChart3 size={18} />
                                    </Button>
                                </Link>
                                <Button
                                    size="icon"
                                    variant="ghost"
                                    className="h-8 w-8 rounded-full bg-[hsl(var(--brand))] text-white hover:bg-[hsl(var(--brand))]/90 shadow-xs md:bg-transparent md:text-[hsl(var(--foreground))] md:hover:bg-[hsl(var(--muted))] md:shadow-none"
                                    onClick={() => setIsCreateDialogOpen(true)}
                                    title="Create Template"
                                >
                                    <Plus size={18} />
                                </Button>
                            </div>
                        </div>
                        {(isSearchOpen || searchQuery) && (
                            <div className="relative animate-in fade-in slide-in-from-top-1 duration-200">
                                <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-[hsl(var(--muted-foreground))]" size={14} />
                                <Input
                                    autoFocus
                                    placeholder="Search templates..."
                                    className="pl-9 pr-8 h-9 bg-[hsl(var(--card))] md:bg-[hsl(var(--muted))]/30 border border-[hsl(var(--border))] md:border-none rounded-xl text-xs shadow-xs md:shadow-none"
                                    value={searchQuery}
                                    onChange={(e) => setSearchQuery(e.target.value)}
                                />
                                {searchQuery && (
                                    <button
                                        onClick={() => setSearchQuery("")}
                                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-1"
                                    >
                                        <X size={12} />
                                    </button>
                                )}
                            </div>
                        )}
                    </div>

                    <div className="flex-1 overflow-y-auto overscroll-contain pt-3 pb-36 md:p-2 space-y-4 no-scrollbar md:custom-scrollbar">
                        {isLoadingTemplates ? (
                            <div className="flex flex-col gap-2 p-4 animate-pulse">
                                {[1, 2, 3].map(i => <div key={i} className="h-12 bg-[hsl(var(--muted))] rounded-xl" />)}
                            </div>
                        ) : templates.length === 0 ? (
                            <div className="flex flex-col items-center justify-center h-40 text-center p-4">
                                <AlertCircle size={32} className="text-[hsl(var(--muted-foreground))] mb-2 opacity-20" />
                                <p className="text-xs text-[hsl(var(--muted-foreground))] font-medium">No templates found.</p>
                                <Button variant="link" size="sm" onClick={() => setIsCreateDialogOpen(true)}>Create one</Button>
                            </div>
                        ) : (
                            /* 2. Wrap the entire scrollable/draggable area in DragDropContext */
                            <DragDropContext onDragEnd={handleDragEnd}>
                                {CATEGORIES.map(cat => {
                                    const catTemplates = templatesByCategory[cat.id];
                                    if (!catTemplates) return null;
                                    const isCollapsed = !!collapsedCategories[cat.id];
                                    return (
                                        <div key={cat.id} className="space-y-1">
                                            <h3
                                                onClick={() => {
                                                    setCollapsedCategories(prev => ({
                                                        ...prev,
                                                        [cat.id]: !prev[cat.id]
                                                    }));
                                                }}
                                                className="px-3 py-1.5 text-[10px] font-black uppercase tracking-widest text-[hsl(var(--muted-foreground))] mb-1 flex items-center justify-between cursor-pointer hover:bg-[hsl(var(--muted))]/30 rounded-lg transition-colors select-none"
                                            >
                                                <span className="flex items-center gap-1.5">
                                                    <ChevronDown
                                                        size={12}
                                                        className={cn("transition-transform duration-200", isCollapsed ? "-rotate-90" : "")}
                                                    />
                                                    {cat.label}
                                                    {cat.id === 'monthly' && <NewFeatureBadge feature="monthly_window" className="ml-1.5" />}
                                                </span>
                                                <span className="bg-[hsl(var(--muted))] px-1.5 py-0.5 rounded text-[8px]">{catTemplates.length}</span>
                                            </h3>

                                            {!isCollapsed && (
                                                <Droppable droppableId={cat.id.toString()}>
                                                    {(provided, snapshot) => (
                                                        <div
                                                            ref={provided.innerRef}
                                                            {...provided.droppableProps}
                                                            className={cn(
                                                                "space-y-1 min-h-2.5 transition-colors rounded-xl",
                                                                snapshot.isDraggingOver && "bg-[hsl(var(--muted))]/20"
                                                            )}
                                                        >
                                                            {catTemplates.map((t, index) => (
                                                                <Draggable
                                                                    key={t.template_id}
                                                                    draggableId={t.template_id.toString()}
                                                                    index={index}
                                                                >
                                                                    {(provided, snapshot) => (
                                                                        <div
                                                                            ref={provided.innerRef}
                                                                            {...provided.draggableProps}
                                                                            style={{
                                                                                ...provided.draggableProps.style,
                                                                            }}
                                                                            className={cn(
                                                                                "w-full flex items-center gap-2 px-3.5 py-3 md:px-3 md:py-2 rounded-2xl md:rounded-xl text-left transition-all select-none",
                                                                                "bg-[hsl(var(--card))] border border-[hsl(var(--border))]/80 shadow-xs md:bg-transparent md:border-transparent md:shadow-none",
                                                                                selectedTemplateId === t.template_id
                                                                                    ? "bg-[hsl(var(--brand))] text-white border-[hsl(var(--brand))] shadow-md shadow-[hsl(var(--brand))]/20 scale-[1.01] z-10 md:bg-[hsl(var(--brand))] md:text-white"
                                                                                    : "hover:bg-[hsl(var(--muted))]/50 active:scale-[0.99] text-[hsl(var(--foreground))]",
                                                                                snapshot.isDragging && "shadow-xl bg-[hsl(var(--brand))] text-white scale-[1.03] z-50"
                                                                            )}
                                                                        >
                                                                            {/* Clickable Template Item Info */}
                                                                            <div
                                                                                onClick={() => setSelectedTemplateId(t.template_id)}
                                                                                className="flex-1 min-w-0 flex items-center justify-between cursor-pointer"
                                                                            >
                                                                                <div className="min-w-0 pr-2">
                                                                                    <p className="text-sm font-bold break-words line-clamp-2 leading-tight mb-0.5">{t.name}</p>
                                                                                    <p className={cn("text-[10px] font-medium opacity-60", (selectedTemplateId === t.template_id || snapshot.isDragging) ? "text-white" : "")}>
                                                                                        {(t as any).item_count} tasks
                                                                                    </p>
                                                                                </div>
                                                                                {isLoadingDetails && selectedTemplateId === t.template_id ? (
                                                                                    <div className="h-3.5 w-3.5 border-2 border-current border-t-transparent rounded-full animate-spin shrink-0" />
                                                                                ) : (
                                                                                    <ChevronRight size={14} className={cn("shrink-0 opacity-0 group-hover:opacity-100 transition-opacity", selectedTemplateId === t.template_id ? "opacity-100" : "")} />
                                                                                )}
                                                                            </div>

                                                                            {/* Drag Grabber Icon — right-hand side, so it lines up in one column
                                                                                down the list and never sits between the row edge and the name it
                                                                                labels. Kept OUT of the clickable info block: a pointerdown on the
                                                                                grip must start a drag, not select the template. */}
                                                                            <div
                                                                                {...provided.dragHandleProps}
                                                                                title="Drag to reorder"
                                                                                className="cursor-grab active:cursor-grabbing text-current opacity-25 hover:opacity-100 p-1 shrink-0"
                                                                            >
                                                                                <GripVertical size={14} />
                                                                            </div>
                                                                        </div>
                                                                    )}
                                                                </Draggable>
                                                            ))}
                                                            {/* 5. Crucial placeholder element to prevent structural collapse during drag */}
                                                            {provided.placeholder}
                                                        </div>
                                                    )}
                                                </Droppable>
                                            )}
                                        </div>
                                    );
                                })}
                            </DragDropContext>
                        )}
                    </div>
                </div>

                {/* Right Panel: Editor / Mappings */}
                <div className={cn("flex-1 w-full flex flex-col bg-transparent md:bg-[hsl(var(--card))] border-0 md:border md:border-[hsl(var(--border))] rounded-none md:rounded-2xl shadow-none md:shadow-sm min-h-0 overflow-hidden h-full relative", !selectedTemplateId ? "hidden md:flex" : "flex")}>
                    <Tabs defaultValue="editor" className="flex flex-col h-full min-h-0 overflow-hidden">
                        {/* Fixed / Sticky Header for Template Details */}
                        <div className="sticky top-0 z-20 -mx-4 md:mx-0 px-4 md:px-6 py-3 border-b border-[hsl(var(--border))] bg-[hsl(var(--background))]/95 md:bg-[hsl(var(--card))]/95 backdrop-blur-md space-y-2.5 shrink-0 shadow-xs">
                            {/* Row 1: Back + Name & Badge + Action Buttons */}
                            <div className="flex items-center justify-between gap-3">
                                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                                    {selectedTemplateId && (
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            onClick={() => setSelectedTemplateId(null)}
                                            className="md:hidden h-8 w-8 rounded-xl text-[hsl(var(--foreground))] hover:bg-[hsl(var(--muted))] shrink-0"
                                            title="Back to templates"
                                        >
                                            <ChevronLeft size={20} />
                                        </Button>
                                    )}
                                    {selectedTemplate ? (
                                        <div className="min-w-0 flex items-center gap-2 flex-wrap sm:flex-nowrap">
                                            {/* Two lines on a phone rather than one truncated: the
                                                template name is the page title there. */}
                                            <h2 className="min-w-0 text-base sm:text-lg font-black text-[hsl(var(--foreground))] break-words line-clamp-2 leading-tight">
                                                {selectedTemplate.name}
                                            </h2>
                                            {(() => {
                                                const catStyle = getCategoryColor(selectedTemplate.category);
                                                return (
                                                    <span
                                                        className={cn(
                                                            "inline-flex items-center gap-1.5 font-black text-[10px] sm:text-[11px] uppercase tracking-wider px-2.5 py-0.5 rounded-lg border shadow-2xs shrink-0 select-none",
                                                            catStyle.bg,
                                                            catStyle.text,
                                                            catStyle.border
                                                        )}
                                                    >
                                                        <span className={cn("w-1.5 h-1.5 rounded-full shrink-0", catStyle.dot)} />
                                                        {selectedTemplate.category}
                                                    </span>
                                                );
                                            })()}
                                        </div>
                                    ) : (
                                        <span className="font-bold text-sm text-[hsl(var(--muted-foreground))]">Template Details</span>
                                    )}
                                </div>

                                {selectedTemplate && (
                                    <div className="flex items-center gap-1.5 shrink-0">
                                        {/* Order templates take order categories only (Manage Categories). */}
                                        {canAddTasks && (
                                            <>
                                            <Button
                                                size="sm"
                                                onClick={() => handleAddTask()}
                                                className="hidden md:flex h-8 rounded-xl text-xs font-bold px-3 bg-[hsl(var(--brand))] hover:bg-[hsl(var(--brand))]/90 text-white shadow-xs gap-1"
                                            >
                                                <Plus size={14} />
                                                <span>Add Task</span>
                                            </Button>
                                                <Button
                                                    size="sm"
                                                    variant="outline"
                                                    onClick={() => handleAddTask("sales_entry")}
                                                    className="hidden md:flex h-8 gap-1.5 rounded-xl px-3 text-xs font-bold text-[hsl(var(--brand))] hover:text-[hsl(var(--brand))]"
                                                    title="Add a Sales entry task: the person on the shift photographs the end-of-shift docket before clock-out"
                                                >
                                                    <Receipt size={14} aria-hidden="true" />
                                                    <span>Sales entry</span>
                                                    <NewFeatureBadge feature="sales_entry" />
                                                </Button>
                                            </>
                                        )}
                                        <Button
                                            variant="outline"
                                            size="icon"
                                            className="h-8 w-8 rounded-xl"
                                            title="Edit Template Metadata"
                                            onClick={handleEditTemplateClick}
                                        >
                                            <Edit3 size={14} />
                                        </Button>
                                        {canDeleteChecklists && (
                                            <Button
                                                variant="outline"
                                                size="icon"
                                                className="h-8 w-8 rounded-xl text-slate-400 dark:text-slate-500 hover:text-red-600 dark:hover:text-red-500 hover:bg-red-500/10 hover:border-red-500/30 border border-[hsl(var(--border))] shadow-none transition-colors"
                                                title="Delete Template"
                                                onClick={() => setIsDeleteDialogOpen(true)}
                                            >
                                                <Trash2 size={14} />
                                            </Button>
                                        )}
                                    </div>
                                )}
                            </div>

                            {/* Row 2: Tabs + Quick Stats Chips */}
                            {selectedTemplate && (
                                <div className="flex items-center justify-between gap-3 pt-0.5 md:pt-1 border-t-0 md:border-t border-[hsl(var(--border))]/40">
                                    <TabsList className="bg-[hsl(var(--muted))]/50 rounded-xl p-0.5 h-8 border border-[hsl(var(--border))]">
                                        <TabsTrigger value="editor" className="rounded-lg data-[state=active]:bg-[hsl(var(--card))] data-[state=active]:shadow-xs px-2.5 sm:px-3 text-xs font-bold h-7">
                                            <LayoutGrid size={13} className="mr-1 sm:mr-1.5" />
                                            Editor
                                        </TabsTrigger>
                                        <TabsTrigger value="defaults" className="rounded-lg data-[state=active]:bg-[hsl(var(--card))] data-[state=active]:shadow-xs px-2.5 sm:px-3 text-xs font-bold h-7">
                                            <Clock size={13} className="mr-1 sm:mr-1.5" />
                                            Defaults
                                        </TabsTrigger>
                                    </TabsList>

                                    {/* Quick Stats Chips + Select All Toggle */}
                                    <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                                        {selectedTemplate.items && selectedTemplate.items.length > 0 && (
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    if (selectedTaskIds.length === selectedTemplate.items.length) {
                                                        setSelectedTaskIds([]);
                                                    } else {
                                                        setSelectedTaskIds(selectedTemplate.items.map((i: any) => i.item_id));
                                                    }
                                                }}
                                                className={cn(
                                                    "inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-bold border transition-all select-none shrink-0 cursor-pointer",
                                                    selectedTaskIds.length > 0
                                                        ? "bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))] border-[hsl(var(--brand))]/30"
                                                        : "bg-[hsl(var(--muted))]/40 text-[hsl(var(--muted-foreground))] border-transparent hover:text-[hsl(var(--foreground))]"
                                                )}
                                                title={selectedTaskIds.length === selectedTemplate.items.length ? "Deselect All Tasks" : "Select All Tasks"}
                                            >
                                                <Check size={11} className={selectedTaskIds.length > 0 ? "text-[hsl(var(--brand))] stroke-3" : "opacity-40"} />
                                                <span>{selectedTaskIds.length === selectedTemplate.items.length ? "Deselect All" : "Select All"}</span>
                                            </button>
                                        )}

                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-bold bg-[hsl(var(--muted))]/60 text-[hsl(var(--foreground))] shrink-0">
                                            <ClipboardList size={11} className="text-[hsl(var(--brand))]" />
                                            {selectedTemplate.items?.length || 0} Tasks
                                        </span>
                                        {requiredTasksCount > 0 && (
                                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-bold bg-amber-500/10 text-amber-700 dark:text-amber-300 shrink-0">
                                                <CheckCircle2 size={11} className="text-amber-500" />
                                                {requiredTasksCount} Req
                                            </span>
                                        )}
                                        {photoTasksCount > 0 && (
                                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-bold bg-blue-500/10 text-blue-700 dark:text-blue-300 shrink-0">
                                                <Camera size={11} className="text-blue-500" />
                                                {photoTasksCount} Photo
                                            </span>
                                        )}
                                    </div>
                                </div>
                            )}
                        </div>

                        <TabsContent value="editor" className="flex-1 min-h-0 overflow-hidden flex flex-col m-0 p-0">
                            {/* Timed checks nobody is rostered for (migration 069). */}
                            {selectedTemplateId && <TemplateCoverageWarning templateId={selectedTemplateId} />}
                            {!selectedTemplateId ? (
                                <div className="flex-1 flex flex-col items-center justify-center text-center p-12 animate-in fade-in duration-500">
                                    <div className="bg-[hsl(var(--brand-light))] p-6 rounded-3xl mb-6">
                                        <ClipboardList size={48} className="text-[hsl(var(--brand))]" />
                                    </div>
                                    <h3 className="text-2xl font-black mb-2">No Template Selected</h3>
                                    <p className="text-[hsl(var(--muted-foreground))] max-w-xs mx-auto mb-8">
                                        Select a template from the list or create a new one to start building your checklist.
                                    </p>
                                    <Button onClick={() => setIsCreateDialogOpen(true)} className="rounded-xl px-8 shadow-xl shadow-[hsl(var(--brand))]/20">
                                        <Plus size={18} className="mr-2" />
                                        Create First Template
                                    </Button>
                                </div>
                            ) : isLoadingDetails ? (
                                <div className="flex-1 flex items-center justify-center">
                                    <div className="flex flex-col items-center gap-4">
                                        <div className="h-10 w-10 border-4 border-[hsl(var(--brand))] border-t-transparent rounded-full animate-spin" />
                                        <p className="text-sm font-bold text-[hsl(var(--muted-foreground))]">Loading template details...</p>
                                    </div>
                                </div>
                            ) : selectedTemplate ? (
                                <div className="flex-1 min-h-0 flex flex-col overflow-hidden animate-in fade-in duration-200">
                                    {/* Task List */}
                                    <div className="flex-1 overflow-y-auto overscroll-contain py-4 sm:py-6 md:p-6 pb-36 md:pb-6 no-scrollbar md:custom-scrollbar space-y-6">
                                        {selectedTemplate.description && (
                                            <p className="text-xs text-[hsl(var(--muted-foreground))] font-medium bg-[hsl(var(--muted))]/30 px-3.5 py-2 rounded-xl border border-[hsl(var(--border))]/40">
                                                {selectedTemplate.description}
                                            </p>
                                        )}
                                        {/* Header for Ordering Template only */}
                                        {selectedTemplate.category === 'ordering' && (
                                            <div className="flex items-center justify-between gap-3 pb-3 border-b border-[hsl(var(--border))]">
                                                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-slate-500">
                                                    <h3 className="font-black text-xs uppercase tracking-wider text-[hsl(var(--foreground))]">
                                                        Product Categories ({selectedTemplate.selected_categories?.length || 0})
                                                    </h3>
                                                    <span className="hidden sm:inline text-[hsl(var(--border))]">|</span>
                                                    <h3 className="font-black text-xs uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                                                        Additional Tasks ({additionalItems.length})
                                                    </h3>
                                                </div>
                                                <Button size="sm" onClick={handleManageCategories} variant="outline" className="h-8 rounded-xl text-xs font-bold px-3">
                                                    <Plus size={13} className="mr-1" />
                                                    Manage Categories
                                                </Button>
                                            </div>
                                        )}

                                        {/* Section 1: Product Categories (Ordering template only) */}
                                        {selectedTemplate.category === 'ordering' && (
                                            <div className="space-y-3">
                                                <h4 className="text-[10px] font-black uppercase tracking-wider text-[hsl(var(--muted-foreground))]/75 pb-1 border-b border-dashed border-[hsl(var(--border))]">Product Categories List</h4>
                                                <div className="space-y-3">
                                                    {(() => {
                                                        const categoryItems = (selectedTemplate.items || []).filter((item: any) =>
                                                            item.instructions?.includes('[category_id:')
                                                        );

                                                        if (categoryItems.length === 0) {
                                                            return (
                                                                <div className="flex flex-col items-center justify-center py-8 bg-[hsl(var(--muted))]/10 border border-dashed border-[hsl(var(--border))] rounded-2xl text-center">
                                                                    <p className="text-xs font-semibold text-[hsl(var(--muted-foreground))]">
                                                                        No product categories assigned to this template. All active categories will be ordered by default.
                                                                    </p>
                                                                </div>
                                                            );
                                                        }

                                                        return categoryItems.map((item: any) => {
                                                            const match = item.instructions?.match(/\[category_id:([a-f0-9\-]+)\]/i);
                                                            const catId = match ? match[1] : null;

                                                            const displayInstructions = item.instructions
                                                                ? item.instructions.replace(/\[category_id:[a-f0-9\-]+\]/i, "").trim()
                                                                : "";
                                                            return (
                                                                <div
                                                                    key={item.item_id}
                                                                    className={cn(
                                                                        "group bg-[hsl(var(--card))] border rounded-xl px-3 py-2.5 shadow-xs transition-all space-y-2",
                                                                        selectedTaskIds.includes(item.item_id)
                                                                            ? "border-[hsl(var(--brand))] bg-[hsl(var(--brand-light))]/10 shadow-sm ring-1 ring-[hsl(var(--brand))]/30"
                                                                            : "border-[hsl(var(--border))] hover:border-[hsl(var(--brand))]/50 hover:shadow-md"
                                                                    )}
                                                                >
                                                                    {editingCategoryId === item.item_id ? (
                                                                        <div className="space-y-2" onClick={(e) => e.stopPropagation()}>
                                                                            <div className="space-y-1">
                                                                                <label className="text-[10px] font-bold text-slate-400 uppercase">Task Name</label>
                                                                                <Input
                                                                                    value={editCategoryName}
                                                                                    onChange={(e) => setEditCategoryName(e.target.value)}
                                                                                    className="h-7 text-xs bg-white rounded-lg border-slate-200"
                                                                                    placeholder="Task Name"
                                                                                />
                                                                            </div>
                                                                            <div className="space-y-1">
                                                                                <label className="text-[10px] font-bold text-slate-400 uppercase">Instructions / Subtitle</label>
                                                                                <Input
                                                                                    value={editCategoryInstructions}
                                                                                    onChange={(e) => setEditCategoryInstructions(e.target.value)}
                                                                                    className="h-7 text-xs bg-white rounded-lg border-slate-200"
                                                                                    placeholder="Instructions"
                                                                                />
                                                                            </div>
                                                                            <div className="flex items-center gap-2 pt-1">
                                                                                <Button
                                                                                    size="sm"
                                                                                    className="h-7 text-[10px] font-bold rounded-lg"
                                                                                    onClick={() => {
                                                                                        updateItemMutation.mutate({
                                                                                            id: selectedTemplate.template_id,
                                                                                            itemId: item.item_id,
                                                                                            data: {
                                                                                                task_text: editCategoryName,
                                                                                                instructions: `${editCategoryInstructions} [category_id:${catId}]`
                                                                                            }
                                                                                        });
                                                                                        setEditingCategoryId(null);
                                                                                    }}
                                                                                >
                                                                                    Save
                                                                                </Button>
                                                                                <Button
                                                                                    size="sm"
                                                                                    variant="outline"
                                                                                    className="h-7 text-[10px] font-bold rounded-lg"
                                                                                    onClick={() => setEditingCategoryId(null)}
                                                                                >
                                                                                    Cancel
                                                                                </Button>
                                                                            </div>
                                                                        </div>
                                                                    ) : (
                                                                        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 sm:gap-3">
                                                                            <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1">
                                                                                {/* Select Checkbox */}
                                                                                <button
                                                                                    type="button"
                                                                                    onClick={(e) => {
                                                                                        e.stopPropagation();
                                                                                        setSelectedTaskIds(prev =>
                                                                                            prev.includes(item.item_id)
                                                                                                ? prev.filter(id => id !== item.item_id)
                                                                                                : [...prev, item.item_id]
                                                                                        );
                                                                                    }}
                                                                                    className={cn(
                                                                                        "w-4.5 h-4.5 rounded-md border flex items-center justify-center transition-all cursor-pointer select-none shrink-0",
                                                                                        selectedTaskIds.includes(item.item_id)
                                                                                            ? "bg-[hsl(var(--brand))] border-[hsl(var(--brand))] text-white shadow-xs"
                                                                                            : "border-slate-300 dark:border-slate-600 hover:border-[hsl(var(--brand))] bg-[hsl(var(--background))]/50"
                                                                                    )}
                                                                                    title={selectedTaskIds.includes(item.item_id) ? "Deselect task" : "Select task"}
                                                                                >
                                                                                    {selectedTaskIds.includes(item.item_id) && <Check size={11} className="stroke-3" />}
                                                                                </button>

                                                                                <div className="w-7 h-7 rounded-lg bg-blue-500/10 text-blue-600 flex items-center justify-center shrink-0">
                                                                                    <Boxes size={14} />
                                                                                </div>
                                                                                <div className="min-w-0 flex-1">
                                                                                    <div className="flex items-center gap-1.5 flex-wrap">
                                                                                        <p className="min-w-0 font-bold text-xs sm:text-sm text-[hsl(var(--foreground))] break-words line-clamp-2" title={item.task_text}>
                                                                                            {item.task_text}
                                                                                        </p>
                                                                                        <Badge variant="outline" className="text-[9px] font-black uppercase tracking-wider bg-blue-500/10 text-blue-700 dark:text-blue-300 border-blue-500/20 px-1.5 py-0 rounded-md shrink-0">
                                                                                            Product Category
                                                                                        </Badge>
                                                                                    </div>
                                                                                    {displayInstructions && (
                                                                                        <p className="text-[11px] text-[hsl(var(--muted-foreground))] truncate mt-0.5">
                                                                                            {displayInstructions}
                                                                                        </p>
                                                                                    )}
                                                                                </div>
                                                                            </div>

                                                                            {/* Actions: on mobile, clean bottom row with top border separator; on desktop, aligned on right */}
                                                                            <div className="flex items-center justify-between sm:justify-end gap-1.5 sm:gap-1 shrink-0 pl-6.5 sm:pl-0 pt-1.5 sm:pt-0 border-t border-slate-100 dark:border-slate-800/60 sm:border-t-0">
                                                                                <div className="flex items-center gap-1.5 sm:gap-1 flex-wrap">
                                                                                    <button
                                                                                        type="button"
                                                                                        onClick={() => {
                                                                                            updateItemMutation.mutate({
                                                                                                id: selectedTemplate.template_id,
                                                                                                itemId: item.item_id,
                                                                                                data: { is_required: !item.is_required }
                                                                                            });
                                                                                        }}
                                                                                        className={cn(
                                                                                            "h-6.5 sm:h-7 px-2 sm:px-2.5 rounded-lg text-[10.5px] sm:text-[11px] font-bold flex items-center gap-1 transition-all select-none active:scale-95",
                                                                                            item.is_required
                                                                                                ? "bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30 shadow-xs"
                                                                                                : "bg-[hsl(var(--muted))]/40 text-slate-400 border border-transparent hover:border-slate-300 hover:text-slate-600"
                                                                                        )}
                                                                                        title={item.is_required ? "Click to set optional" : "Click to set required"}
                                                                                    >
                                                                                        <CheckCircle2 size={12} className={item.is_required ? "text-amber-500" : "text-slate-400 opacity-60"} />
                                                                                        <span>{item.is_required ? "Required" : "Optional"}</span>
                                                                                    </button>

                                                                                    <button
                                                                                        type="button"
                                                                                        onClick={() => {
                                                                                            updateItemMutation.mutate({
                                                                                                id: selectedTemplate.template_id,
                                                                                                itemId: item.item_id,
                                                                                                data: { proof_image_required: !item.proof_image_required }
                                                                                            });
                                                                                        }}
                                                                                        className={cn(
                                                                                            "h-6.5 sm:h-7 px-2 sm:px-2.5 rounded-lg text-[10.5px] sm:text-[11px] font-bold flex items-center gap-1 transition-all select-none active:scale-95",
                                                                                            item.proof_image_required
                                                                                                ? "bg-blue-500/15 text-blue-700 dark:text-blue-300 border border-blue-500/30 shadow-xs"
                                                                                                : "bg-[hsl(var(--muted))]/40 text-slate-400 border border-transparent hover:border-slate-300 hover:text-slate-600"
                                                                                        )}
                                                                                        title={item.proof_image_required ? "Photo required (click to toggle off)" : "No photo required (click to toggle on)"}
                                                                                    >
                                                                                        <Camera size={12} className={item.proof_image_required ? "text-blue-500" : "text-slate-400 opacity-60"} />
                                                                                        <span>{item.proof_image_required ? "Photo Req" : "No Photo"}</span>
                                                                                    </button>
                                                                                </div>

                                                                                <div className="flex items-center gap-1">
                                                                                    <Button
                                                                                        variant="ghost"
                                                                                        size="icon"
                                                                                        className="h-6.5 w-6.5 sm:h-7 sm:w-7 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
                                                                                        onClick={() => {
                                                                                            setEditingCategoryId(item.item_id);
                                                                                            setEditCategoryName(item.task_text);
                                                                                            setEditCategoryInstructions(displayInstructions);
                                                                                        }}
                                                                                    >
                                                                                        <Edit3 size={13} />
                                                                                    </Button>
                                                                                    <Button
                                                                                        variant="ghost"
                                                                                        size="icon"
                                                                                        className="h-6.5 w-6.5 sm:h-7 sm:w-7 rounded-lg text-slate-400 dark:text-slate-500 hover:text-red-600 dark:hover:text-red-500 hover:bg-red-500/10 transition-colors"
                                                                                        onClick={async () => {
                                                                                            if (!(await confirm({
                                                                                                title: item.task_text ? `Remove "${item.task_text}" from this template?` : "Remove this category from this template?",
                                                                                                description: "Its order task will be deleted from this template. You can add the category back later from Manage Categories.",
                                                                                                confirmLabel: "Remove category",
                                                                                                variant: "danger",
                                                                                            }))) return;
                                                                                            const updatedSelected = (selectedTemplate.selected_categories || []).filter(
                                                                                                (id: string) => id !== catId
                                                                                            );
                                                                                            updateTemplateMutation.mutate({
                                                                                                id: selectedTemplate.template_id,
                                                                                                data: {
                                                                                                    name: selectedTemplate.name,
                                                                                                    category: selectedTemplate.category,
                                                                                                    description: selectedTemplate.description,
                                                                                                    is_active: selectedTemplate.is_active,
                                                                                                    selected_categories: updatedSelected.length > 0 ? updatedSelected : null
                                                                                                }
                                                                                            }, {
                                                                                                onSuccess: async () => {
                                                                                                    try {
                                                                                                        await apiDelete(`/checklist-templates/${selectedTemplate.template_id}/items/${item.item_id}`);
                                                                                                    } catch (e) {
                                                                                                        console.error("Failed to delete category item", e);
                                                                                                    }
                                                                                                    queryClient.invalidateQueries({ queryKey: ["checklist-template", selectedTemplate.template_id] });
                                                                                                }
                                                                                            });
                                                                                        }}
                                                                                    >
                                                                                        <Trash2 size={13} />
                                                                                    </Button>
                                                                                </div>
                                                                            </div>
                                                                        </div>
                                                                    )}
                                                                </div>
                                                            );
                                                        });
                                                    })()}
                                                </div>
                                            </div>
                                        )}

                                        {/* Section 2: Standard Checklist Tasks (All templates) */}
                                        {(selectedTemplate.category !== 'ordering' || additionalItems.length > 0) && (
                                            <div className="space-y-4">
                                                {selectedTemplate.category === 'ordering' && (
                                                    <h4 className="text-[10px] font-black uppercase tracking-wider text-[hsl(var(--muted-foreground))]/75 pb-1 border-b border-dashed border-[hsl(var(--border))]">Additional Tasks List</h4>
                                                )}
                                                {selectedTemplate.category === 'ordering' && (
                                                    <div className="flex gap-2.5 rounded-xl bg-[hsl(var(--warning-light))] p-3 text-xs leading-relaxed text-[hsl(var(--warning-fg))]">
                                                        <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
                                                        <p>
                                                            These tasks are not added to shifts: an order template creates one task per order category only.
                                                            Move them, including any Sales entry task, to a general template, then delete them here.
                                                        </p>
                                                    </div>
                                                )}

                                                <DragDropContext onDragEnd={handleTaskDragEnd}>
                                                    <Droppable droppableId="tasks-list">
                                                        {(provided) => (
                                                            <div
                                                                {...provided.droppableProps}
                                                                ref={provided.innerRef}
                                                                className="space-y-2.5"
                                                            >
                                                                {additionalItems.length > 0 ? (
                                                                    additionalItems.map((item, idx) => (
                                                                        <Draggable key={item.item_id} draggableId={item.item_id} index={idx}>
                                                                            {(provided, snapshot) => (
                                                                                <div
                                                                                    ref={provided.innerRef}
                                                                                    {...provided.draggableProps}
                                                                                    className={cn(
                                                                                        "group bg-[hsl(var(--card))] border rounded-xl px-3 py-2.5 shadow-xs transition-all space-y-2 relative",
                                                                                        selectedTaskIds.includes(item.item_id)
                                                                                            ? "border-[hsl(var(--brand))] bg-[hsl(var(--brand-light))]/10 shadow-sm ring-1 ring-[hsl(var(--brand))]/30"
                                                                                            : "border-[hsl(var(--border))] hover:border-[hsl(var(--brand))]/50 hover:shadow-md",
                                                                                        item.item_type === 'sales_entry' && !selectedTaskIds.includes(item.item_id) && SALES_ENTRY_ROW_CLASS,
                                                                                        snapshot.isDragging && "shadow-2xl bg-[hsl(var(--card))] border-[hsl(var(--brand))] scale-[1.02] z-50 ring-2 ring-[hsl(var(--brand))]/20"
                                                                                    )}
                                                                                >
                                                                                    {/* Top Header of Task Card */}
                                                                                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 sm:gap-3">
                                                                                        {/* Left group: Select Checkbox, Drag Handle, Step Number, Task Inputs */}
                                                                                        <div className="flex items-start sm:items-center gap-1.5 sm:gap-2 flex-1 min-w-0">
                                                                                            {/* Drag handle & Step Number Badge & Select Checkbox */}
                                                                                            <div className="flex items-center gap-1.5 shrink-0 pt-0.5 sm:pt-0">
                                                                                                {/* Select Checkbox */}
                                                                                                <button
                                                                                                    type="button"
                                                                                                    onClick={(e) => {
                                                                                                        e.stopPropagation();
                                                                                                        setSelectedTaskIds(prev =>
                                                                                                            prev.includes(item.item_id)
                                                                                                                ? prev.filter(id => id !== item.item_id)
                                                                                                                : [...prev, item.item_id]
                                                                                                        );
                                                                                                    }}
                                                                                                    className={cn(
                                                                                                        "w-4.5 h-4.5 rounded-md border flex items-center justify-center transition-all cursor-pointer select-none shrink-0",
                                                                                                        selectedTaskIds.includes(item.item_id)
                                                                                                            ? "bg-[hsl(var(--brand))] border-[hsl(var(--brand))] text-white shadow-xs"
                                                                                                            : "border-slate-300 dark:border-slate-600 hover:border-[hsl(var(--brand))] bg-[hsl(var(--background))]/50"
                                                                                                    )}
                                                                                                    title={selectedTaskIds.includes(item.item_id) ? "Deselect task" : "Select task"}
                                                                                                >
                                                                                                    {selectedTaskIds.includes(item.item_id) && <Check size={11} className="stroke-3" />}
                                                                                                </button>

                                                                                                <div
                                                                                                    {...provided.dragHandleProps}
                                                                                                    className="cursor-grab active:cursor-grabbing text-slate-400 hover:text-[hsl(var(--foreground))] p-0.5 rounded hover:bg-[hsl(var(--muted))]/60 transition-colors"
                                                                                                    title="Drag to reorder"
                                                                                                >
                                                                                                    <GripVertical size={15} />
                                                                                                </div>
                                                                                                <span className="w-4.5 h-4.5 rounded-md bg-[hsl(var(--muted))]/80 text-[10px] font-black text-slate-600 dark:text-slate-400 flex items-center justify-center select-none">
                                                                                                    {idx + 1}
                                                                                                </span>
                                                                                            </div>

                                                                                            {/* Task Title & Instructions inputs - Full width on mobile! */}
                                                                                            <div className="flex-1 min-w-0 space-y-0.5">
                                                                                                {item.item_type === 'sales_entry' && (
                                                                                                    <div className="flex items-center gap-1">
                                                                                                        <SalesEntryChip />
                                                                                                        <NewFeatureBadge feature="sales_entry" />
                                                                                                    </div>
                                                                                                )}
                                                                                                {/* A textarea that grows, not an input that clips: on a
                                                                                                    phone the box is ~200px and a long task name was cut
                                                                                                    mid-word with no way to read the rest. 16px on phones
                                                                                                    so iOS does not zoom the page when it is tapped. */}
                                                                                                <AutoTextarea
                                                                                                    className="bg-transparent border-0 font-bold text-base sm:text-sm text-[hsl(var(--foreground))] placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-[hsl(var(--brand))] rounded-md px-1.5 py-0.5 -ml-1 transition-colors leading-snug"
                                                                                                    placeholder="Task title..."
                                                                                                    aria-label="Task title"
                                                                                                    defaultValue={item.task_text}
                                                                                                    onBlur={(e) => {
                                                                                                        if (e.target.value !== item.task_text) {
                                                                                                            updateItemMutation.mutate({
                                                                                                                id: selectedTemplate.template_id,
                                                                                                                itemId: item.item_id,
                                                                                                                data: { task_text: e.target.value }
                                                                                                            });
                                                                                                        }
                                                                                                    }}
                                                                                                />
                                                                                                <AutoTextarea
                                                                                                    className="bg-transparent border-0 text-base sm:text-[11px] text-[hsl(var(--muted-foreground))] placeholder:text-slate-400/60 focus:outline-none focus:ring-1 focus:ring-[hsl(var(--brand))] rounded-md px-1.5 py-0.5 -ml-1 transition-colors leading-snug"
                                                                                                    placeholder="Add instructions (optional)"
                                                                                                    aria-label="Task instructions"
                                                                                                    defaultValue={item.instructions || ""}
                                                                                                    onBlur={(e) => {
                                                                                                        if (e.target.value !== (item.instructions || "")) {
                                                                                                            updateItemMutation.mutate({
                                                                                                                id: selectedTemplate.template_id,
                                                                                                                itemId: item.item_id,
                                                                                                                data: { instructions: e.target.value || null }
                                                                                                            });
                                                                                                        }
                                                                                                    }}
                                                                                                />
                                                                                            </div>
                                                                                        </div>

                                                                                        {/* Action buttons: on mobile, cleanly aligned chips row with full visibility; on desktop, aligned on right */}
                                                                                        <div className="flex items-center justify-between sm:justify-end gap-1.5 sm:gap-1 shrink-0 pl-6.5 sm:pl-0 pt-1.5 sm:pt-0 border-t border-slate-100 dark:border-slate-800/60 sm:border-t-0">
                                                                                            <div className="flex items-center gap-1.5 sm:gap-1 flex-wrap">
                                                                                                {/* Required Toggle Chip */}
                                                                                                <button
                                                                                                    type="button"
                                                                                                    onClick={() => {
                                                                                                        updateItemMutation.mutate({
                                                                                                            id: selectedTemplate.template_id,
                                                                                                            itemId: item.item_id,
                                                                                                            data: { is_required: !item.is_required }
                                                                                                        });
                                                                                                    }}
                                                                                                    className={cn(
                                                                                                        "h-6.5 sm:h-7 px-2 sm:px-2.5 rounded-lg text-[10.5px] sm:text-[11px] font-bold flex items-center gap-1 transition-all select-none active:scale-95",
                                                                                                        item.is_required
                                                                                                            ? "bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30 shadow-xs"
                                                                                                            : "bg-[hsl(var(--muted))]/40 text-slate-400 border border-transparent hover:border-slate-300 hover:text-slate-600"
                                                                                                    )}
                                                                                                    title={item.is_required ? "Click to set optional" : "Click to set required"}
                                                                                                >
                                                                                                    <CheckCircle2 size={12} className={item.is_required ? "text-amber-500" : "text-slate-400 opacity-60"} />
                                                                                                    <span>{item.is_required ? "Required" : "Optional"}</span>
                                                                                                </button>

                                                                                                {/* Photo Proof Toggle Chip */}
                                                                                                <button
                                                                                                    type="button"
                                                                                                    onClick={() => {
                                                                                                        updateItemMutation.mutate({
                                                                                                            id: selectedTemplate.template_id,
                                                                                                            itemId: item.item_id,
                                                                                                            data: { proof_image_required: !item.proof_image_required }
                                                                                                        });
                                                                                                    }}
                                                                                                    className={cn(
                                                                                                        "h-6.5 sm:h-7 px-2 sm:px-2.5 rounded-lg text-[10.5px] sm:text-[11px] font-bold flex items-center gap-1 transition-all select-none active:scale-95",
                                                                                                        item.proof_image_required
                                                                                                            ? "bg-blue-500/15 text-blue-700 dark:text-blue-300 border border-blue-500/30 shadow-xs"
                                                                                                            : "bg-[hsl(var(--muted))]/40 text-slate-400 border border-transparent hover:border-slate-300 hover:text-slate-600"
                                                                                                    )}
                                                                                                    title={item.proof_image_required ? "Photo required (click to toggle off)" : "No photo required (click to toggle on)"}
                                                                                                >
                                                                                                    <Camera size={12} className={item.proof_image_required ? "text-blue-500" : "text-slate-400 opacity-60"} />
                                                                                                    <span>{item.proof_image_required ? "Photo Req" : "No Photo"}</span>
                                                                                                </button>

                                                                                                {/* Due times (migration 069): a shared check at set times. */}
                                                                                                {item.item_type !== 'sales_entry' && (
                                                                                                    <TaskDueTimesChip
                                                                                                        item={item}
                                                                                                        onSave={(fields) => updateItemMutation.mutate({
                                                                                                            id: selectedTemplate.template_id,
                                                                                                            itemId: item.item_id,
                                                                                                            data: fields,
                                                                                                        })}
                                                                                                    />
                                                                                                )}

                                                                                                {/* Link Compliance Log action if not already */}
                                                                                                {item.item_type !== 'compliance_log' && item.item_type !== 'sales_entry' && (
                                                                                                    <button
                                                                                                        type="button"
                                                                                                        onClick={() => {
                                                                                                            updateItemMutation.mutate({
                                                                                                                id: selectedTemplate.template_id,
                                                                                                                itemId: item.item_id,
                                                                                                                data: {
                                                                                                                    item_type: 'compliance_log',
                                                                                                                    compliance_template_id: complianceTemplates[0]?.template_id || null
                                                                                                                }
                                                                                                            });
                                                                                                        }}
                                                                                                        className="h-6.5 sm:h-7 px-1.5 sm:px-2 text-[10.5px] sm:text-[11px] font-bold text-[hsl(var(--brand))] hover:bg-[hsl(var(--brand-light))]/20 rounded-lg flex items-center gap-1 transition-colors"
                                                                                                        title="Link compliance form"
                                                                                                    >
                                                                                                        <Plus size={12} />
                                                                                                        <span>Compliance</span>
                                                                                                    </button>
                                                                                                )}
                                                                                            </div>

                                                                                            {/* Delete Task Button */}
                                                                                            {canDeleteChecklists && (
                                                                                            <Button
                                                                                                variant="ghost"
                                                                                                size="icon"
                                                                                                className="h-6.5 w-6.5 sm:h-7 sm:w-7 rounded-lg text-slate-400 dark:text-slate-500 hover:text-red-600 dark:hover:text-red-500 hover:bg-red-500/10 shrink-0 transition-colors shadow-none"
                                                                                                title="Delete task"
                                                                                                onClick={() => {
                                                                                                    setTaskToDelete({
                                                                                                        id: selectedTemplate.template_id,
                                                                                                        itemId: item.item_id,
                                                                                                        text: item.task_text
                                                                                                    });
                                                                                                    setIsDeleteTaskDialogOpen(true);
                                                                                                }}
                                                                                            >
                                                                                                <Trash2 size={14} />
                                                                                            </Button>
                                                                                            )}
                                                                                        </div>
                                                                                    </div>

                                                                                    {/* Compliance Selector if compliance log */}
                                                                                    {item.item_type === 'compliance_log' && (
                                                                                        <div className="bg-[hsl(var(--brand-light))]/15 dark:bg-[hsl(var(--brand))]/10 p-2 rounded-lg border border-[hsl(var(--brand))]/25 flex items-center justify-between gap-2 max-w-full overflow-hidden">
                                                                                            <Badge className="bg-[hsl(var(--brand))] text-white text-[10px] border-none font-black py-0.5 px-2 rounded-md gap-1 flex items-center shadow-xs shrink-0">
                                                                                                <ClipboardList size={11} />
                                                                                                Compliance Form
                                                                                            </Badge>
                                                                                            <div className="flex-1 min-w-0">
                                                                                                <select
                                                                                                    value={item.compliance_template_id || ""}
                                                                                                    onChange={(e) => {
                                                                                                        const val = e.target.value;
                                                                                                        updateItemMutation.mutate({
                                                                                                            id: selectedTemplate.template_id,
                                                                                                            itemId: item.item_id,
                                                                                                            data: {
                                                                                                                item_type: val ? 'compliance_log' : 'task',
                                                                                                                compliance_template_id: val || null
                                                                                                            }
                                                                                                        });
                                                                                                    }}
                                                                                                    className="w-full max-w-full rounded-md bg-[hsl(var(--card))] border border-[hsl(var(--border))] text-xs font-bold px-2 py-1 text-[hsl(var(--foreground))] outline-none h-7 shadow-xs focus:ring-1 focus:ring-[hsl(var(--brand))] truncate cursor-pointer"
                                                                                                >
                                                                                                    <option value="">-- Choose Compliance Form --</option>
                                                                                                    {complianceTemplates.map((ct: any) => (
                                                                                                        <option key={ct.template_id} value={ct.template_id}>{ct.name}</option>
                                                                                                    ))}
                                                                                                </select>
                                                                                            </div>
                                                                                            <Button
                                                                                                type="button"
                                                                                                variant="ghost"
                                                                                                size="icon"
                                                                                                onClick={async () => {
                                                                                                    const formName = complianceTemplates.find((ct) => ct.template_id === item.compliance_template_id)?.name;
                                                                                                    if (!(await confirm({
                                                                                                        title: formName ? `Remove "${formName}" from this task?` : "Remove the compliance form from this task?",
                                                                                                        description: "The task will no longer ask staff to fill in this form. You can link a form again at any time.",
                                                                                                        confirmLabel: "Remove form",
                                                                                                        variant: "danger",
                                                                                                    }))) return;
                                                                                                    updateItemMutation.mutate({
                                                                                                        id: selectedTemplate.template_id,
                                                                                                        itemId: item.item_id,
                                                                                                        data: {
                                                                                                            item_type: 'task',
                                                                                                            compliance_template_id: null
                                                                                                        }
                                                                                                    });
                                                                                                }}
                                                                                                className="h-6 w-6 rounded-md text-slate-400 dark:text-slate-500 hover:text-red-600 dark:hover:text-red-500 hover:bg-red-500/10 shrink-0 transition-colors"
                                                                                                title="Remove compliance form"
                                                                                            >
                                                                                                <Trash2 size={12} />
                                                                                            </Button>
                                                                                        </div>
                                                                                    )}
                                                                                </div>
                                                                            )}
                                                                        </Draggable>
                                                                    ))
                                                                ) : (
                                                                    <div className="flex flex-col items-center justify-center py-12 bg-[hsl(var(--muted))]/10 border-2 border-dashed border-[hsl(var(--border))] rounded-3xl text-center">
                                                                        <div className="bg-[hsl(var(--brand-light))] p-4 rounded-2xl mb-4">
                                                                            <Plus size={32} className="text-[hsl(var(--muted-foreground))] opacity-20" />
                                                                        </div>
                                                                        <p className="text-xs sm:text-sm font-bold text-[hsl(var(--muted-foreground))] mb-4">Your checklist is empty.</p>
                                                                        <Button onClick={() => handleAddTask()} variant="outline" size="sm" className="rounded-xl">
                                                                            Add First Task
                                                                        </Button>
                                                                    </div>
                                                                )}
                                                                {provided.placeholder}
                                                            </div>
                                                        )}
                                                    </Droppable>
                                                </DragDropContext>
                                            </div>
                                        )}
                                    </div>
                                </div>
                            ) : null}
                        </TabsContent>

                        <TabsContent value="defaults" className="flex-1 overflow-y-auto overscroll-contain py-4 sm:py-6 md:p-6 pb-36 md:pb-6 m-0 no-scrollbar md:custom-scrollbar">
                            <div className="max-w-4xl mx-auto space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
                                <div className="bg-[hsl(var(--card))] p-4 sm:p-5 rounded-2xl border border-[hsl(var(--border))] shadow-xs flex flex-col sm:flex-row items-center gap-4 text-center sm:text-left">
                                    <div className="w-10 h-10 rounded-xl bg-[hsl(var(--muted))] flex items-center justify-center text-[hsl(var(--foreground))] shrink-0">
                                        <Settings2 size={20} />
                                    </div>
                                    <div>
                                        <h3 className="text-sm font-bold text-[hsl(var(--foreground))]">Shift Type Defaults</h3>
                                        <p className="text-xs text-[hsl(var(--muted-foreground))] mt-0.5">
                                            Assign templates to specific shift types. New shifts will automatically copy tasks from their assigned default templates.
                                        </p>
                                    </div>
                                </div>

                                <div className="bg-[hsl(var(--card))] p-4 sm:p-5 rounded-2xl border border-[hsl(var(--border))] shadow-xs space-y-3">
                                    <h4 className="text-[11px] font-bold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">Configure Custom Shift Type</h4>
                                    <div className="flex gap-2.5">
                                        <Input
                                            placeholder="Enter new shift type name (e.g. Night, Holiday, Stock Count)..."
                                            value={newShiftTypeName}
                                            onChange={e => setNewShiftTypeName(e.target.value)}
                                            className="rounded-xl border-[hsl(var(--border))] bg-[hsl(var(--background))] text-xs h-9"
                                        />
                                        <Button
                                            type="button"
                                            onClick={() => {
                                                const cleaned = newShiftTypeName.trim().toLowerCase();
                                                if (!cleaned) {
                                                    toast.error("Please enter a valid shift type name.");
                                                    return;
                                                }
                                                if (dynamicShiftTypes.includes(cleaned)) {
                                                    toast.error("This shift type already exists!");
                                                    return;
                                                }
                                                setCustomShiftTypes(prev => [...prev, cleaned]);
                                                setNewShiftTypeName("");
                                                toast.success(`"${cleaned}" added! Assign a template to save it permanently.`);
                                            }}
                                            className="rounded-xl font-bold text-xs h-9 px-4 bg-[hsl(var(--brand))] hover:bg-[hsl(var(--brand-hover))] text-white"
                                        >
                                            Add Type
                                        </Button>
                                    </div>
                                </div>

                                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                    {dynamicShiftTypes.map(shiftType => {
                                        const typeMappings = mappings.filter(m => m.shift_type === shiftType);
                                        return (
                                            <div key={shiftType} className="bg-[hsl(var(--card))] border border-[hsl(var(--border))] rounded-2xl p-4 shadow-xs space-y-3 transition-all">
                                                {(() => {
                                                    const isCollapsed = collapsedShiftTypes[shiftType] !== false;
                                                    return (
                                                        <>
                                                            <div
                                                                onClick={() => {
                                                                    setCollapsedShiftTypes(prev => ({
                                                                        ...prev,
                                                                        [shiftType]: prev[shiftType] === false ? true : false
                                                                    }));
                                                                }}
                                                                className="flex items-center justify-between cursor-pointer p-1 -m-1 rounded-xl hover:bg-[hsl(var(--muted))]/50 select-none transition-colors"
                                                            >
                                                                <div className="flex items-center gap-2">
                                                                    <ChevronDown
                                                                        size={14}
                                                                        className={cn("transition-transform duration-200 text-[hsl(var(--muted-foreground))]", isCollapsed ? "-rotate-90" : "")}
                                                                    />
                                                                    <Clock size={14} className="text-[hsl(var(--muted-foreground))]" />
                                                                    <h4 className="font-bold capitalize text-xs text-[hsl(var(--foreground))]">
                                                                        {shiftType} Shift
                                                                    </h4>
                                                                </div>
                                                                <div className="flex items-center gap-2">
                                                                    <Badge variant="secondary" className="bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))] border-none font-semibold text-[10px] px-2 py-0.5 rounded-md">
                                                                        {typeMappings.length} assigned
                                                                    </Badge>
                                                                    {customShiftTypes.includes(shiftType) && (
                                                                        <Button
                                                                            variant="ghost"
                                                                            size="icon"
                                                                            className="h-6 w-6 text-[hsl(var(--muted-foreground))] hover:text-red-600 hover:bg-red-500/10 rounded-full shrink-0 transition-colors"
                                                                            onClick={async (e) => {
                                                                                e.stopPropagation();
                                                                                if (typeMappings.length > 0) {
                                                                                    toast.error("Please unassign all templates first before deleting this shift type.");
                                                                                    return;
                                                                                }
                                                                                if (!(await confirm({
                                                                                    title: `Delete the "${shiftType}" shift type?`,
                                                                                    description: "It will be removed from your list of shift types.",
                                                                                    confirmLabel: "Delete shift type",
                                                                                    variant: "danger",
                                                                                }))) return;
                                                                                setCustomShiftTypes(prev => prev.filter(t => t !== shiftType));
                                                                                toast.success(`Shift type "${shiftType}" deleted.`);
                                                                            }}
                                                                        >
                                                                            <Trash2 size={13} />
                                                                        </Button>
                                                                    )}
                                                                </div>
                                                            </div>

                                                            {!isCollapsed && (
                                                                <div className="space-y-1.5 pt-2 border-t border-[hsl(var(--border))]">
                                                                    {templates.map(t => {
                                                                        const isAssigned = typeMappings.some(m => m.template_id === t.template_id);
                                                                        return (
                                                                            <button
                                                                                key={t.template_id}
                                                                                onClick={async () => {
                                                                                    if (isAssigned && !(await confirm({
                                                                                        title: `Unassign "${t.name}" from ${shiftType} shifts?`,
                                                                                        description: `New ${shiftType} shifts will no longer get this template's tasks automatically. You can assign it again at any time.`,
                                                                                        confirmLabel: "Unassign template",
                                                                                        variant: "warning",
                                                                                    }))) return;
                                                                                    updateMappingMutation.mutate({
                                                                                        shiftType,
                                                                                        templateId: t.template_id,
                                                                                        action: isAssigned ? 'remove' : 'add'
                                                                                    });
                                                                                }}
                                                                                className={cn(
                                                                                    "w-full flex items-center justify-between px-3 py-2 rounded-xl text-left text-xs transition-all",
                                                                                    isAssigned
                                                                                        ? "bg-[hsl(var(--card))] border border-[hsl(var(--brand))] text-[hsl(var(--foreground))] font-medium shadow-xs ring-1 ring-[hsl(var(--brand))]/20"
                                                                                        : "bg-[hsl(var(--muted))]/30 hover:bg-[hsl(var(--muted))]/70 border border-[hsl(var(--border))] text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] font-normal"
                                                                                )}
                                                                            >
                                                                                <div className="flex items-center gap-2 min-w-0 flex-1 pr-2">
                                                                                    <span className="truncate">{t.name}</span>
                                                                                    {(() => {
                                                                                        const catStyle = getCategoryColor(t.category);
                                                                                        return (
                                                                                            <span className={cn("text-[9px] uppercase font-bold px-1.5 py-0.5 rounded border shrink-0", catStyle.bg, catStyle.text, catStyle.border)}>
                                                                                                {t.category}
                                                                                            </span>
                                                                                        );
                                                                                    })()}
                                                                                </div>
                                                                                {isAssigned ? (
                                                                                    <div className="w-4 h-4 rounded bg-[hsl(var(--brand))] text-white flex items-center justify-center shrink-0 shadow-xs">
                                                                                        <Check size={11} strokeWidth={3} />
                                                                                    </div>
                                                                                ) : (
                                                                                    <div className="w-4 h-4 rounded border border-[hsl(var(--border))] bg-[hsl(var(--card))] shrink-0" />
                                                                                )}
                                                                            </button>
                                                                        );
                                                                    })}
                                                                </div>
                                                            )}
                                                        </>
                                                    );
                                                })()}
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        </TabsContent>
                    </Tabs>

                    {/* Floating Action Button (FAB) for Add Task - Mobile Only (Hidden when bulk selecting) */}
                    {canAddTasks && selectedTaskIds.length === 0 && (
                        <button
                            type="button"
                            onClick={() => handleAddTask()}
                            aria-label="Add Task"
                            className="md:hidden fixed bottom-24 right-5 z-40 w-13 h-13 rounded-full bg-[hsl(var(--brand))] hover:bg-[hsl(var(--brand))]/90 text-white shadow-2xl hover:shadow-[hsl(var(--brand))]/30 flex items-center justify-center transition-all duration-200 active:scale-95 group focus:outline-none focus:ring-4 focus:ring-[hsl(var(--brand))]/30"
                            title="Add Task to Checklist"
                        >
                            <Plus size={24} className="transition-transform group-hover:rotate-90 duration-200" />
                        </button>
                    )}

                    {/* Floating Bulk Actions Bar */}
                    {selectedTaskIds.length > 0 && (
                        <div className="fixed bottom-24 md:bottom-8 left-1/2 -translate-x-1/2 z-50 animate-in fade-in slide-in-from-bottom-4 duration-300">
                            <div className="bg-[hsl(var(--card))]/95 dark:bg-[hsl(var(--card))]/95 backdrop-blur-xl border border-[hsl(var(--border))] rounded-2xl shadow-2xl px-4 py-2.5 flex items-center gap-3 md:gap-4 max-w-[90vw] ring-1 ring-black/5 dark:ring-white/10">
                                <div className="flex items-center gap-2 pr-2 border-r border-[hsl(var(--border))]">
                                    <span className="w-6 h-6 rounded-full bg-[hsl(var(--brand))] text-white text-xs font-black flex items-center justify-center shadow-xs">
                                        {selectedTaskIds.length}
                                    </span>
                                    <span className="text-xs font-bold text-[hsl(var(--foreground))] whitespace-nowrap">
                                        Selected
                                    </span>
                                </div>

                                <button
                                    type="button"
                                    onClick={() => {
                                        if (selectedTaskIds.length === (selectedTemplate?.items?.length || 0)) {
                                            setSelectedTaskIds([]);
                                        } else {
                                            setSelectedTaskIds((selectedTemplate?.items || []).map((i: any) => i.item_id));
                                        }
                                    }}
                                    className="text-xs font-semibold text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] whitespace-nowrap hidden sm:inline-block cursor-pointer"
                                >
                                    {selectedTaskIds.length === (selectedTemplate?.items?.length || 0) ? "Deselect All" : "Select All"}
                                </button>

                                <div className="flex items-center gap-2">
                                    <Button
                                        size="sm"
                                        variant="danger"
                                        onClick={() => setIsBulkDeleteDialogOpen(true)}
                                        className="h-8 rounded-xl text-xs font-bold px-3 gap-1.5 bg-red-600 hover:bg-red-700 text-white shadow-none active:scale-95 transition-all"
                                    >
                                        <Trash2 size={13} />
                                        <span>Delete ({selectedTaskIds.length})</span>
                                    </Button>

                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        onClick={() => setSelectedTaskIds([])}
                                        className="h-8 w-8 p-0 rounded-xl text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                                        title="Cancel selection"
                                    >
                                        <X size={14} />
                                    </Button>
                                </div>
                            </div>
                        </div>
                    )}
                </div>
            </div>

            {/* Create Template Dialog */}
            <Dialog open={isCreateDialogOpen} onOpenChange={setIsCreateDialogOpen}>
                <DialogContent variant="sheet" className="sm:max-w-lg">
                    <DialogHeader className="text-left space-y-1 border-b border-[hsl(var(--border))]/40">
                        <DialogTitle className="text-lg sm:text-xl font-black">New Checklist Template</DialogTitle>
                        <DialogDescription className="text-xs sm:text-sm text-[hsl(var(--muted-foreground))] leading-relaxed">
                            Create a reusable task list for your shifts.
                        </DialogDescription>
                    </DialogHeader>

                    <DialogBody className="space-y-4 py-4 sm:py-5">
                        <Input
                            label="Template Name"
                            placeholder="e.g. Morning Opening Checklist"
                            value={newTemplate.name}
                            onChange={(e) => setNewTemplate({ ...newTemplate, name: e.target.value })}
                        />
                        <div className="space-y-1.5">
                            <label className="text-sm font-bold text-[hsl(var(--muted-foreground))] uppercase tracking-widest text-[10px]">Category</label>
                            <div className="grid grid-cols-2 gap-2">
                                {CATEGORIES.map(cat => (
                                    <button
                                        key={cat.id}
                                        type="button"
                                        onClick={() => setNewTemplate({ ...newTemplate, category: cat.id })}
                                        className={cn(
                                            "flex items-center justify-center h-10 rounded-xl text-xs font-bold transition-all border",
                                            newTemplate.category === cat.id
                                                ? "bg-[hsl(var(--brand-light))] border-[hsl(var(--brand))] text-[hsl(var(--brand))]"
                                                : "bg-[hsl(var(--muted))]/20 border-transparent text-[hsl(var(--muted-foreground))] hover:border-[hsl(var(--border))]"
                                        )}
                                    >
                                        {cat.label}
                                        {cat.id === 'monthly' && <NewFeatureBadge feature="monthly_window" className="ml-1.5" />}
                                    </button>
                                ))}
                            </div>
                        </div>
                        {['weekly', 'fortnightly'].includes(newTemplate.category) && (
                            <div className="space-y-1.5 animate-in fade-in duration-200">
                                <label className="text-xs font-bold text-[hsl(var(--muted-foreground))] uppercase tracking-widest block">Scheduled Day of Week</label>
                                <select
                                    value={newTemplateScheduleDay}
                                    onChange={(e) => setNewTemplateScheduleDay(e.target.value)}
                                    className="w-full rounded-xl border border-[hsl(var(--border))] bg-transparent p-2.5 text-sm focus:ring-2 focus:ring-[hsl(var(--brand))]/20 focus:border-[hsl(var(--brand))] outline-none font-bold"
                                >
                                    <option value="0">Sunday</option>
                                    <option value="1">Monday</option>
                                    <option value="2">Tuesday</option>
                                    <option value="3">Wednesday</option>
                                    <option value="4">Thursday</option>
                                    <option value="5">Friday</option>
                                    <option value="6">Saturday</option>
                                </select>
                            </div>
                        )}
                        {newTemplate.category === 'monthly' && (
                            <MonthlyScheduleFields
                                day={newTemplateScheduleDay}
                                onDayChange={setNewTemplateScheduleDay}
                                window={newTemplateWindow}
                                onWindowChange={setNewTemplateWindow}
                                idPrefix="new-tpl-month"
                            />
                        )}
                        {newTemplate.category === 'ordering' && (
                            <div className="space-y-2 border border-dashed border-[hsl(var(--border))] rounded-2xl p-4 bg-[hsl(var(--muted))]/30">
                                <label className="text-xs font-bold text-[hsl(var(--muted-foreground))] uppercase tracking-widest block">
                                    Include Product Categories
                                </label>
                                <p className="text-[11px] text-muted-foreground mb-3 leading-snug">
                                    Toggle which categories are included in this template. If none are selected, all categories will be ordered by default.
                                </p>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                    {orderCategories.map((c: any) => {
                                        const isSelected = newSelectedCategories.includes(c.category_id);
                                        return (
                                            <div key={c.category_id} className="flex items-center justify-between gap-3 text-xs font-semibold p-2 pl-3 bg-[hsl(var(--card))] border rounded-xl">
                                                <span className="min-w-0 flex-1 wrap-break-word leading-snug" title={c.category_name}>{c.category_name}</span>
                                                <Switch
                                                    checked={isSelected}
                                                    onCheckedChange={(checked) => {
                                                        if (checked) {
                                                            setNewSelectedCategories(prev => [...prev, c.category_id]);
                                                        } else {
                                                            setNewSelectedCategories(prev => prev.filter(id => id !== c.category_id));
                                                        }
                                                    }}
                                                    className="shrink-0 scale-75 data-[state=checked]:bg-[hsl(var(--brand))]"
                                                />
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        )}
                        <div className="space-y-1.5">
                            <label className="text-sm font-bold text-[hsl(var(--muted-foreground))] uppercase tracking-widest text-[10px]">Description (Optional)</label>
                            <textarea
                                className="w-full h-24 rounded-xl border border-[hsl(var(--border))] bg-transparent p-3 text-sm focus:ring-2 focus:ring-[hsl(var(--brand))]/20 focus:border-[hsl(var(--brand))] outline-none resize-none"
                                placeholder="Explain what this checklist covers..."
                                value={newTemplate.description}
                                onChange={(e) => setNewTemplate({ ...newTemplate, description: e.target.value })}
                            />
                        </div>
                    </DialogBody>

                    <DialogFooter className="flex flex-col-reverse gap-2.5 sm:flex-row sm:justify-end sm:gap-3">
                        <Button variant="outline" onClick={() => setIsCreateDialogOpen(false)} className="w-full sm:w-auto h-11 sm:h-10 rounded-xl font-bold">Cancel</Button>
                        <Button onClick={handleCreateTemplate} loading={createTemplateMutation.isPending} className="w-full sm:w-auto h-11 sm:h-10 rounded-xl font-bold px-6 bg-[hsl(var(--brand))] hover:bg-[hsl(var(--brand))]/90 text-white">
                            Create Template
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* Delete Template Confirmation Dialog */}
            <Dialog open={isDeleteDialogOpen} onOpenChange={setIsDeleteDialogOpen}>
                <DialogContent variant="sheet" className="sm:max-w-md">
                    <DialogHeader className="text-left space-y-1">
                        <DialogTitle className="flex items-center gap-2 text-lg sm:text-xl font-black text-rose-600 dark:text-rose-500">
                            <AlertCircle size={20} />
                            Delete Template
                        </DialogTitle>
                        <DialogDescription className="text-xs sm:text-sm text-[hsl(var(--muted-foreground))] leading-relaxed">
                            {selectedTemplate?.category === "ordering"
                                ? `Are you sure you want to delete the ordering checklist template "${selectedTemplate?.name}"? This will automatically remove all generated ordering tasks associated with this template from any active shift checklists. This action cannot be undone.`
                                : `Are you sure you want to delete the checklist template "${selectedTemplate?.name}"? This will also automatically delete all generated tasks associated with this template from any active shift checklists. This action cannot be undone.`
                            }
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter className="flex flex-col-reverse gap-2.5 sm:flex-row sm:justify-end sm:gap-3">
                        <Button variant="outline" onClick={() => setIsDeleteDialogOpen(false)} className="w-full sm:w-auto h-11 sm:h-10 rounded-xl font-bold">Cancel</Button>
                        <Button
                            variant="danger"
                            onClick={handleDeleteTemplateConfirm}
                            loading={deleteTemplateMutation.isPending}
                            className="w-full sm:w-auto h-11 sm:h-10 rounded-xl font-bold px-6 bg-rose-600 hover:bg-rose-700 text-white"
                        >
                            Delete Template
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* Delete Task Confirmation Dialog */}
            <Dialog open={isDeleteTaskDialogOpen} onOpenChange={setIsDeleteTaskDialogOpen}>
                <DialogContent variant="sheet" className="sm:max-w-md">
                    <DialogHeader className="text-left space-y-1">
                        <div className="flex items-center gap-2">
                            <div className="h-8 w-8 rounded-full bg-red-500/10 text-red-600 flex items-center justify-center shrink-0">
                                <Trash2 size={16} />
                            </div>
                            <DialogTitle className="text-lg sm:text-xl font-black text-[hsl(var(--foreground))]">
                                Delete Task?
                            </DialogTitle>
                        </div>
                        <DialogDescription className="text-xs sm:text-sm text-[hsl(var(--muted-foreground))] leading-relaxed">
                            Are you sure you want to permanently delete this task from the template? This action cannot be undone.
                        </DialogDescription>
                    </DialogHeader>

                    {/* Task Quote Box */}
                    {taskToDelete?.text && (
                        <div className="my-2 mx-5 sm:mx-6 p-3.5 bg-[hsl(var(--muted))]/30 border border-[hsl(var(--border))] rounded-xl text-left">
                            <span className="text-[10px] font-black uppercase tracking-wider text-[hsl(var(--muted-foreground))] block mb-1">Task Content</span>
                            <p className="text-xs sm:text-sm font-semibold text-[hsl(var(--foreground))] leading-snug wrap-break-word">
                                "{taskToDelete.text}"
                            </p>
                        </div>
                    )}

                    <DialogFooter className="flex flex-col-reverse gap-2.5 sm:flex-row sm:justify-end sm:gap-3">
                        <Button
                            variant="outline"
                            onClick={() => setIsDeleteTaskDialogOpen(false)}
                            className="w-full sm:w-auto h-11 sm:h-10 rounded-xl font-bold"
                        >
                            Cancel
                        </Button>
                        <Button
                            variant="danger"
                            onClick={handleDeleteTaskConfirm}
                            loading={removeItemMutation.isPending}
                            className="w-full sm:w-auto h-11 sm:h-10 rounded-xl font-bold px-6 bg-rose-600 hover:bg-rose-700 text-white"
                        >
                            Delete Task
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* Add Task Dialog — shared with the other Task Management page */}
            <AddTemplateTaskDialog
                open={isAddTaskDialogOpen}
                onOpenChange={setIsAddTaskDialogOpen}
                initialType={newTaskType}
                templateName={selectedTemplate?.name}
                complianceTemplates={complianceTemplates}
                submitting={addItemMutation.isPending}
                onSubmit={(task) => {
                    if (!selectedTemplateId) return;
                    addItemMutation.mutate({ id: selectedTemplateId, data: task }, {
                        onSuccess: () => setIsAddTaskDialogOpen(false),
                    });
                }}
            />

            {/* Manage Categories Dialog */}
            <Dialog open={isManageCategoriesDialogOpen} onOpenChange={setIsManageCategoriesDialogOpen}>
                <DialogContent variant="sheet" className="sm:max-w-lg">
                    <DialogHeader className="text-left space-y-1 border-b border-[hsl(var(--border))]/40">
                        <DialogTitle className="text-lg sm:text-xl font-black">Manage Order Categories</DialogTitle>
                        <DialogDescription className="text-xs sm:text-sm text-[hsl(var(--muted-foreground))] leading-relaxed">
                            Select which product categories are included in this ordering checklist template.
                        </DialogDescription>
                    </DialogHeader>

                    <DialogBody className="space-y-3 py-4 sm:py-5">
                        {orderCategories.map((c: any) => {
                            const isSelected = dialogSelectedCategories.includes(c.category_id);
                            return (
                                <div key={c.category_id} className="flex items-center justify-between p-3 bg-[hsl(var(--card))] border rounded-2xl hover:border-brand/40 transition-colors">
                                    <div>
                                        <p className="font-semibold text-sm text-foreground">{c.category_name}</p>
                                        <p className="text-[10px] text-muted-foreground uppercase font-bold tracking-wider">{c.responsible_role} responsible</p>
                                    </div>
                                    <Switch
                                        checked={isSelected}
                                        onCheckedChange={(checked) => {
                                            if (checked) {
                                                setDialogSelectedCategories(prev => [...prev, c.category_id]);
                                            } else {
                                                setDialogSelectedCategories(prev => prev.filter(id => id !== c.category_id));
                                            }
                                        }}
                                        className="data-[state=checked]:bg-[hsl(var(--brand))]"
                                    />
                                </div>
                            );
                        })}
                    </DialogBody>

                    <DialogFooter className="flex flex-col-reverse gap-2.5 sm:flex-row sm:justify-end sm:gap-3">
                        <Button variant="outline" onClick={() => setIsManageCategoriesDialogOpen(false)} className="w-full sm:w-auto h-11 sm:h-10 rounded-xl font-bold">Cancel</Button>
                        <Button
                            onClick={async () => {
                                if (!selectedTemplateId || !selectedTemplate) return;
                                const prevSelected = selectedTemplate.selected_categories || [];
                                const nextSelected = dialogSelectedCategories;
                                const addedCats = nextSelected.filter(id => !prevSelected.includes(id));
                                const removedCats = prevSelected.filter(id => !nextSelected.includes(id));
                                if (removedCats.length > 0) {
                                    const removedNames = removedCats.map(id => orderCategories.find((c) => c.category_id === id)?.category_name || "Unnamed category");
                                    if (!(await confirm({
                                        title: removedCats.length === 1
                                            ? `Remove "${removedNames[0]}" from this template?`
                                            : `Remove ${removedCats.length} categories from this template?`,
                                        description: removedCats.length === 1
                                            ? "Its order task will be deleted from this template. You can add the category back later."
                                            : `${removedNames.join(", ")} and their order tasks will be deleted from this template. You can add them back later.`,
                                        confirmLabel: removedCats.length === 1 ? "Remove category" : "Remove categories",
                                        variant: "danger",
                                    }))) return;
                                }

                                updateTemplateMutation.mutate({
                                    id: selectedTemplateId,
                                    data: {
                                        name: selectedTemplate.name,
                                        category: selectedTemplate.category,
                                        description: selectedTemplate.description,
                                        is_active: selectedTemplate.is_active,
                                        selected_categories: nextSelected.length > 0 ? nextSelected : null
                                    }
                                }, {
                                    onSuccess: async () => {
                                        // Delete items for removed categories
                                        const items = selectedTemplate.items || [];
                                        for (const catId of removedCats) {
                                            const matchedItem = items.find((item: any) =>
                                                item.instructions?.includes(`[category_id:${catId}]`)
                                            );
                                            if (matchedItem) {
                                                try {
                                                    await apiDelete(`/checklist-templates/${selectedTemplateId}/items/${matchedItem.item_id}`);
                                                } catch (e) {
                                                    console.error("Failed to delete category item during manage", e);
                                                }
                                            }
                                        }
                                        queryClient.invalidateQueries({ queryKey: ["checklist-template", selectedTemplateId] });
                                        setIsManageCategoriesDialogOpen(false);
                                    }
                                });
                            }}
                            loading={updateTemplateMutation.isPending}
                            className="w-full sm:w-auto h-11 sm:h-10 rounded-xl font-bold px-6 bg-[hsl(var(--brand))] hover:bg-[hsl(var(--brand))]/90 text-white"
                        >
                            Save Categories
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* Edit Template Dialog */}
            <Dialog open={isEditDialogOpen} onOpenChange={setIsEditDialogOpen}>
                <DialogContent variant="sheet" className="sm:max-w-lg">
                    <DialogHeader className="text-left space-y-1 border-b border-[hsl(var(--border))]/40">
                        <DialogTitle className="text-lg sm:text-xl font-black">Edit Template Details</DialogTitle>
                        <DialogDescription className="text-xs sm:text-sm text-[hsl(var(--muted-foreground))] leading-relaxed">
                            Update the name, category, and description for this template.
                        </DialogDescription>
                    </DialogHeader>

                    <DialogBody className="space-y-4 py-4 sm:py-5">
                        <Input
                            label="Template Name"
                            placeholder="e.g. Morning Opening Checklist"
                            value={editTemplateName}
                            onChange={(e) => setEditTemplateName(e.target.value)}
                        />
                        <div className="space-y-1.5">
                            <label className="text-sm font-bold text-[hsl(var(--muted-foreground))] uppercase tracking-widest text-[10px]">Category</label>
                            <div className="grid grid-cols-2 gap-2">
                                {CATEGORIES.map(cat => (
                                    <button
                                        key={cat.id}
                                        type="button"
                                        onClick={() => setEditTemplateCategory(cat.id)}
                                        className={cn(
                                            "flex items-center justify-center h-10 rounded-xl text-xs font-bold transition-all border",
                                            editTemplateCategory === cat.id
                                                ? "bg-[hsl(var(--brand-light))] border-[hsl(var(--brand))] text-[hsl(var(--brand))]"
                                                : "bg-[hsl(var(--muted))]/20 border-transparent text-[hsl(var(--muted-foreground))] hover:border-[hsl(var(--border))]"
                                        )}
                                    >
                                        {cat.label}
                                        {cat.id === 'monthly' && <NewFeatureBadge feature="monthly_window" className="ml-1.5" />}
                                    </button>
                                ))}
                            </div>
                        </div>
                        {['weekly', 'fortnightly'].includes(editTemplateCategory) && (
                            <div className="space-y-1.5 animate-in fade-in duration-200">
                                <label className="text-xs font-bold text-[hsl(var(--muted-foreground))] uppercase tracking-widest block">Scheduled Day of Week</label>
                                <select
                                    value={editTemplateScheduleDay}
                                    onChange={(e) => setEditTemplateScheduleDay(e.target.value)}
                                    className="w-full rounded-xl border border-[hsl(var(--border))] bg-transparent p-2.5 text-sm focus:ring-2 focus:ring-[hsl(var(--brand))]/20 focus:border-[hsl(var(--brand))] outline-none font-bold"
                                >
                                    <option value="0">Sunday</option>
                                    <option value="1">Monday</option>
                                    <option value="2">Tuesday</option>
                                    <option value="3">Wednesday</option>
                                    <option value="4">Thursday</option>
                                    <option value="5">Friday</option>
                                    <option value="6">Saturday</option>
                                </select>
                            </div>
                        )}
                        {editTemplateCategory === 'monthly' && (
                            <MonthlyScheduleFields
                                day={editTemplateScheduleDay}
                                onDayChange={setEditTemplateScheduleDay}
                                window={editTemplateWindow}
                                onWindowChange={setEditTemplateWindow}
                                idPrefix="edit-tpl-month"
                            />
                        )}
                        {editTemplateCategory === 'ordering' && (
                            <div className="space-y-2 border border-dashed border-[hsl(var(--border))] rounded-2xl p-4 bg-[hsl(var(--muted))]/30">
                                <label className="text-xs font-bold text-[hsl(var(--muted-foreground))] uppercase tracking-widest block">
                                    Include Product Categories
                                </label>
                                <p className="text-[11px] text-muted-foreground mb-3 leading-snug">
                                    Toggle which categories are included in this template. If none are selected, all categories will be ordered by default.
                                </p>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                    {orderCategories.map((c: any) => {
                                        const isSelected = editSelectedCategories.includes(c.category_id);
                                        return (
                                            <div key={c.category_id} className="flex items-center justify-between gap-3 text-xs font-semibold p-2 pl-3 bg-[hsl(var(--card))] border rounded-xl">
                                                <span className="min-w-0 flex-1 wrap-break-word leading-snug" title={c.category_name}>{c.category_name}</span>
                                                <Switch checked={isSelected}
                                                    onCheckedChange={(checked) => {
                                                        if (checked) {
                                                            setEditSelectedCategories(prev => [...prev, c.category_id]);
                                                        } else {
                                                            setEditSelectedCategories(prev => prev.filter(id => id !== c.category_id));
                                                        }
                                                    }}
                                                    className="shrink-0 scale-75 data-[state=checked]:bg-[hsl(var(--brand))]"
                                                />
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        )}
                        <div className="space-y-1.5">
                            <label className="text-sm font-bold text-[hsl(var(--muted-foreground))] uppercase tracking-widest text-[10px]">Description (Optional)</label>
                            <textarea
                                className="w-full h-24 rounded-xl border border-[hsl(var(--border))] bg-transparent p-3 text-sm focus:ring-2 focus:ring-[hsl(var(--brand))]/20 focus:border-[hsl(var(--brand))] outline-none resize-none"
                                placeholder="Explain what this checklist covers..."
                                value={editTemplateDescription}
                                onChange={(e) => setEditTemplateDescription(e.target.value)}
                            />
                        </div>
                    </DialogBody>

                    <DialogFooter className="flex flex-col-reverse gap-2.5 sm:flex-row sm:justify-end sm:gap-3">
                        <Button variant="outline" onClick={() => setIsEditDialogOpen(false)} className="w-full sm:w-auto h-11 sm:h-10 rounded-xl font-bold">Cancel</Button>
                        <Button
                            onClick={handleUpdateTemplate}
                            loading={updateTemplateMutation.isPending}
                            className="w-full sm:w-auto h-11 sm:h-10 rounded-xl font-bold px-6 bg-[hsl(var(--brand))] hover:bg-[hsl(var(--brand))]/90 text-white"
                            disabled={!editTemplateName.trim()}
                        >
                            Save Changes
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* Bulk Delete Tasks Confirmation Dialog */}
            <Dialog open={isBulkDeleteDialogOpen} onOpenChange={setIsBulkDeleteDialogOpen}>
                <DialogContent variant="sheet" className="sm:max-w-md">
                    <DialogHeader className="text-left space-y-1">
                        <DialogTitle className="flex items-center gap-2 text-lg sm:text-xl font-black text-rose-600 dark:text-rose-500">
                            <AlertCircle size={20} />
                            Delete {selectedTaskIds.length} Tasks?
                        </DialogTitle>
                        <DialogDescription className="text-xs sm:text-sm text-[hsl(var(--muted-foreground))] leading-relaxed">
                            Are you sure you want to delete the {selectedTaskIds.length} selected tasks from this checklist template? This action cannot be undone.
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter className="flex flex-col-reverse gap-2.5 sm:flex-row sm:justify-end sm:gap-3">
                        <Button
                            variant="outline"
                            onClick={() => setIsBulkDeleteDialogOpen(false)}
                            disabled={bulkDeleteItemsMutation.isPending}
                            className="w-full sm:w-auto h-11 sm:h-10 rounded-xl font-bold"
                        >
                            Cancel
                        </Button>
                        <Button
                            variant="danger"
                            onClick={() => {
                                if (selectedTemplate) {
                                    bulkDeleteItemsMutation.mutate({
                                        id: selectedTemplate.template_id,
                                        itemIds: selectedTaskIds
                                    });
                                }
                            }}
                            loading={bulkDeleteItemsMutation.isPending}
                            className="w-full sm:w-auto h-11 sm:h-10 rounded-xl font-bold px-6 bg-rose-600 hover:bg-rose-700 text-white"
                        >
                            Delete {selectedTaskIds.length} Tasks
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
            {applyOngoingPrompt}
            {confirmDialog}
        </DashboardLayout>
    );
}