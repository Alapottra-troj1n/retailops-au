"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/badge";
import { apiGet, apiDelete, apiPatch } from "@/lib/api-client";
import { useModulePermissions } from "@/hooks/use-permissions";
import { Plus, Trash2, Edit, ClipboardList, Sparkles, Archive, RotateCcw, AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    DialogFooter,
    sheetHeaderClass,
} from "@/components/ui/dialog";

/**
 * "Logs" tab of the compliance hub — the template library.
 *
 * Previously app/{owner,manager}/compliance-templates/page.tsx, two files that
 * differed only in `role=` and three route strings.
 */
interface TemplatesPanelProps {
    role: "owner" | "manager";
    showArchived?: boolean;
    setShowArchived?: (show: boolean) => void;
}

export function TemplatesPanel({
    role,
    showArchived: propShowArchived,
    setShowArchived: propSetShowArchived,
}: TemplatesPanelProps) {
    /*
      Archive/restore are PATCHes and Delete is a DELETE, and
      /api/compliance-templates/[id] gates them at 'write' and 'delete'
      respectively. Mirroring both here is what stops the 'Add & edit' level
      being shown a Delete button the route will refuse.
    */
    const { canWrite, canDelete } = useModulePermissions("compliance");
    const router = useRouter();
    const queryClient = useQueryClient();
    const [localShowArchived, setLocalShowArchived] = useState(false);
    const showArchived = propShowArchived !== undefined ? propShowArchived : localShowArchived;
    const setShowArchived = propSetShowArchived ?? setLocalShowArchived;
    const [templateToArchive, setTemplateToArchive] = useState<any>(null);
    const [templateToDelete, setTemplateToDelete] = useState<any>(null);

    const { data: templates = [], isLoading, error: queryError } = useQuery({
        queryKey: ["compliance-templates", showArchived],
        queryFn: () => apiGet<any[]>(`/compliance-templates?show_archived=${showArchived}`)
    });

    React.useEffect(() => {
        if (queryError) {
            console.error("Load templates error:", queryError);
            toast.error(queryError instanceof Error ? queryError.message : "Failed to load templates");
        }
    }, [queryError]);

    const archiveMutation = useMutation({
        mutationFn: (id: string) => apiPatch(`/compliance-templates/${id}`, { is_archived: true, is_active: false }),
        onSuccess: () => {
            toast.success("Template archived successfully");
            queryClient.invalidateQueries({ queryKey: ["compliance-templates"] });
        },
        onError: (err: any) => {
            toast.error(err.message || "Failed to archive template");
        }
    });

    const restoreMutation = useMutation({
        mutationFn: (id: string) => apiPatch(`/compliance-templates/${id}`, { is_archived: false, is_active: true }),
        onSuccess: () => {
            toast.success("Template restored successfully");
            queryClient.invalidateQueries({ queryKey: ["compliance-templates"] });
        },
        onError: (err: any) => {
            toast.error(err.message || "Failed to restore template");
        }
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) => apiDelete(`/compliance-templates/${id}`),
        onSuccess: () => {
            toast.success("Template deleted successfully and checklist tasks removed");
            queryClient.invalidateQueries({ queryKey: ["compliance-templates"] });
        },
        onError: (err: any) => {
            toast.error(err.message || "Failed to delete template");
        }
    });

    return (
        <>
            <div className="space-y-4 sm:space-y-6">
                {/* Desktop Toolbar: Active/Archive Toggle and Create Template button (on mobile, rendered in sticky header) */}
                <div className="hidden sm:flex sm:items-center sm:justify-between sm:gap-4">
                    <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
                        <button
                            onClick={() => setShowArchived(false)}
                            className={cn(
                                "rounded-md px-4 py-2 text-xs font-semibold transition-all",
                                !showArchived
                                    ? "bg-white text-slate-800 shadow-sm"
                                    : "text-slate-500 hover:text-slate-800"
                            )}
                        >
                            Active Templates
                        </button>
                        <button
                            onClick={() => setShowArchived(true)}
                            className={cn(
                                "rounded-md px-4 py-2 text-xs font-semibold transition-all",
                                showArchived
                                    ? "bg-white text-slate-800 shadow-sm"
                                    : "text-slate-500 hover:text-slate-800"
                            )}
                        >
                            Archived Templates
                        </button>
                    </div>

                    {canWrite && (
                        <Button
                            onClick={() => router.push(`/${role}/compliance/templates/create`)}
                            className="flex h-10 items-center justify-center gap-2 bg-[hsl(var(--brand))] font-semibold text-white shadow-sm hover:bg-[hsl(var(--brand))]/90 w-auto"
                        >
                            <Plus className="h-4 w-4" />
                            <span>Create Template</span>
                        </Button>
                    )}
                </div>

                {isLoading ? (
                    <div className="py-12 text-center text-slate-400">Loading templates...</div>
                ) : templates.length === 0 ? (
                    <div className="py-16 text-center border-2 border-dashed border-slate-200 rounded-lg text-slate-400 bg-white shadow-sm">
                        <ClipboardList className="h-10 w-10 mx-auto text-slate-300 mb-2" />
                        <p className="text-sm font-medium text-slate-600">No {showArchived ? "archived " : ""}templates found</p>
                        <p className="text-xs text-slate-400 mt-1">
                            {showArchived ? "Archived templates will appear here." : "Get started by clicking Create Template above."}
                        </p>
                    </div>
                ) : (
                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2 md:gap-6 lg:grid-cols-3">
                        {templates.map((template: any) => (
                            <Card key={template.template_id} className="border border-slate-200 bg-white text-slate-800 relative overflow-hidden group hover:border-[hsl(var(--brand))]/40 hover:shadow-md transition-all shadow-xs rounded-xl sm:rounded-2xl">
                                <CardContent className="p-3.5 sm:pt-6 sm:p-6 space-y-2.5 sm:space-y-4">
                                    <div className="flex justify-between items-start gap-2">
                                        <div className="space-y-0.5 sm:space-y-1 min-w-0">
                                            <h4 className="font-bold text-sm sm:text-base text-slate-800 tracking-wide group-hover:text-[hsl(var(--brand))] transition-colors truncate">{template.name}</h4>
                                            <p className="text-xs text-slate-500 line-clamp-1 sm:line-clamp-2">{template.description || "No description provided."}</p>
                                        </div>
                                        <StatusBadge status={template.is_active ? "active" : "inactive"} />
                                    </div>

                                    <div className="flex items-center gap-2 pt-1.5 sm:pt-2 border-t border-slate-100 text-xs text-slate-600">
                                        <div className="flex items-center space-x-1">
                                            <Sparkles className="h-3.5 w-3.5 text-[hsl(var(--brand))]" />
                                            <span>{template.fields?.length || 0} fields defined</span>
                                        </div>
                                    </div>

                                    {/* Action buttons */}
                                    <div className="grid grid-cols-2 items-center gap-2 pt-1 sm:pt-4 sm:flex sm:justify-end">
                                        {!showArchived ? (
                                            <>
                                                {canWrite && (
                                                    <Button
                                                        size="sm"
                                                        variant="outline"
                                                        onClick={() => router.push(`/${role}/compliance/templates/${template.template_id}/edit`)}
                                                        className="h-8 border-slate-200 bg-white text-slate-700 hover:bg-slate-50 text-xs font-semibold"
                                                    >
                                                        <Edit className="h-3.5 w-3.5 mr-1" />
                                                        Edit
                                                    </Button>
                                                )}
                                                {canWrite && (
                                                    <Button
                                                        size="sm"
                                                        onClick={() => setTemplateToArchive(template)}
                                                        className="h-8 border border-amber-100 bg-amber-50 text-amber-600 shadow-xs hover:bg-amber-100 text-xs font-semibold"
                                                    >
                                                        <Archive className="h-3.5 w-3.5 mr-1" />
                                                        Archive
                                                    </Button>
                                                )}
                                            </>
                                        ) : (
                                            <>
                                                {canWrite && (
                                                    <Button
                                                        size="sm"
                                                        variant="outline"
                                                        onClick={() => restoreMutation.mutate(template.template_id)}
                                                        className="h-8 border-slate-200 bg-white text-slate-700 hover:bg-slate-50 text-xs font-semibold"
                                                    >
                                                        <RotateCcw className="h-3.5 w-3.5 mr-1" />
                                                        Restore
                                                    </Button>
                                                )}
                                                {canDelete && (
                                                    <Button
                                                        size="sm"
                                                        onClick={() => setTemplateToDelete(template)}
                                                        className="h-8 border border-red-100 bg-red-50 text-red-600 shadow-xs hover:bg-red-100 text-xs font-semibold"
                                                    >
                                                        <Trash2 className="h-3.5 w-3.5 mr-1" />
                                                        Delete
                                                    </Button>
                                                )}
                                            </>
                                        )}
                                    </div>
                                </CardContent>
                            </Card>
                        ))}
                    </div>
                )}
            </div>

            {/* Archive Confirmation Dialog */}
            <Dialog open={!!templateToArchive} onOpenChange={(open) => { if (!open) setTemplateToArchive(null); }}>
                <DialogContent variant="sheet" className="bg-white shadow-2xl sm:max-w-md">
                    <DialogHeader className={`space-y-3 ${sheetHeaderClass}`}>
                        <DialogTitle className="text-lg font-bold flex items-center gap-2 text-slate-800">
                            <Archive className="text-amber-500" size={20} />
                            Archive Compliance Template?
                        </DialogTitle>
                        <DialogDescription className="text-xs text-slate-500 leading-relaxed">
                            Archiving the template <strong>{templateToArchive?.name}</strong> will hide it from employees so they can no longer start new logs using it.
                        </DialogDescription>
                    </DialogHeader>
                    <div className="my-4 mx-4 sm:mx-6 p-3 bg-amber-50/50 rounded-xl border border-amber-100 text-[11px] text-amber-700 space-y-1">
                        <p className="font-semibold">What happens to historical logs?</p>
                        <p>All historic compliance submission logs, readings, manager approvals, corrective actions, and employee signatures will remain fully preserved and visible in the reports tab.</p>
                        <p className="mt-1 font-semibold">Can I restore it?</p>
                        <p>Yes, you can find this template under the &quot;Archived Templates&quot; toggle and restore it back to active status at any time.</p>
                    </div>
                    <DialogFooter className="gap-2 pt-2 sm:justify-end">
                        <Button
                            variant="outline"
                            onClick={() => setTemplateToArchive(null)}
                            className="h-11 border-slate-200 text-xs sm:h-10"
                        >
                            Cancel
                        </Button>
                        <Button
                            onClick={() => {
                                if (templateToArchive) {
                                    archiveMutation.mutate(templateToArchive.template_id);
                                    setTemplateToArchive(null);
                                }
                            }}
                            className="h-11 bg-amber-600 text-xs text-white hover:bg-amber-700 sm:h-10"
                        >
                            Archive Template
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* Permanent Delete Confirmation Dialog */}
            <Dialog open={!!templateToDelete} onOpenChange={(open) => { if (!open) setTemplateToDelete(null); }}>
                <DialogContent variant="sheet" className="bg-white shadow-2xl sm:max-w-md">
                    <DialogHeader className={`space-y-3 ${sheetHeaderClass}`}>
                        <DialogTitle className="text-lg font-bold flex items-center gap-2 text-red-600">
                            <AlertTriangle size={20} />
                            Delete Compliance Template?
                        </DialogTitle>
                        <DialogDescription className="text-xs text-slate-500 leading-relaxed">
                            Are you sure you want to permanently delete the template <strong>{templateToDelete?.name}</strong>?
                        </DialogDescription>
                    </DialogHeader>
                    <div className="my-4 mx-4 sm:mx-6 p-3 bg-red-50/60 rounded-xl border border-red-100 text-[11px] text-red-700 space-y-1">
                        <p className="font-semibold">⚠️ Warning:</p>
                        <p>• Associated checklist tasks will be <strong>permanently deleted</strong> from checklist templates and active shift checklists.</p>
                        <p>• Historical compliance logs, readings, values, and signatures will <strong>NOT</strong> be deleted and remain preserved for auditing. However, they will be disconnected from this template.</p>
                        <p className="font-semibold mt-1">This action cannot be undone.</p>
                    </div>
                    <DialogFooter className="gap-2 pt-2 sm:justify-end">
                        <Button
                            variant="outline"
                            onClick={() => setTemplateToDelete(null)}
                            className="h-11 border-slate-200 text-xs sm:h-10"
                        >
                            Cancel
                        </Button>
                        <Button
                            onClick={() => {
                                if (templateToDelete) {
                                    deleteMutation.mutate(templateToDelete.template_id);
                                    setTemplateToDelete(null);
                                }
                            }}
                            className="h-11 bg-red-600 text-xs font-semibold text-white hover:bg-red-700 sm:h-10"
                        >
                            Delete Permanently
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    );
}
