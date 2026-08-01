"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { DashboardLayout } from "@/components/layout";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/badge";
import { apiGet, apiDelete, apiPatch } from "@/lib/api-client";
import { Plus, Trash2, Edit, ClipboardList, Calendar, Users, Eye, Sparkles, Archive, RotateCcw, AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    DialogFooter,
} from "@/components/ui/dialog";

export default function ComplianceTemplatesPage() {
    const router = useRouter();
    const queryClient = useQueryClient();
    const [showArchived, setShowArchived] = useState(false);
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
        <DashboardLayout
            role="manager"
            pageTitle="Compliance Log Templates"
            pageDescription="Build and manage reusable compliance templates for food safety, WHS, and calibration logs."
        >
            <div className="space-y-6">
                <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
                    <div className="flex items-center space-x-1 bg-slate-100 p-1 rounded-lg">
                        <button
                            onClick={() => setShowArchived(false)}
                            className={cn(
                                "px-4 py-2 text-xs font-semibold rounded-md transition-all",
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
                                "px-4 py-2 text-xs font-semibold rounded-md transition-all",
                                showArchived 
                                    ? "bg-white text-slate-800 shadow-sm" 
                                    : "text-slate-500 hover:text-slate-800"
                            )}
                        >
                            Archived Templates
                        </button>
                    </div>
                    <Button
                        onClick={() => router.push("/manager/compliance-templates/create")}
                        className="bg-[hsl(var(--brand))] hover:bg-[hsl(var(--brand))]/90 text-white font-semibold flex items-center space-x-2 shadow-sm"
                    >
                        <Plus className="h-4 w-4" />
                        <span>Create Template</span>
                    </Button>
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
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                        {templates.map((template: any) => (
                            <Card key={template.template_id} className="border border-slate-200 bg-white text-slate-800 relative overflow-hidden group hover:border-[hsl(var(--brand))]/40 hover:shadow-md transition-all shadow-sm">
                                <CardContent className="pt-6 space-y-4">
                                    <div className="flex justify-between items-start">
                                        <div className="space-y-1">
                                            <h4 className="font-bold text-base text-slate-800 tracking-wide group-hover:text-[hsl(var(--brand))] transition-colors">{template.name}</h4>
                                            <p className="text-xs text-slate-500 line-clamp-2">{template.description || "No description provided."}</p>
                                        </div>
                                        <StatusBadge status={template.is_active ? "active" : "inactive"} />
                                    </div>

                                    <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-100 text-xs text-slate-600">
                                        <div className="flex items-center space-x-1">
                                            <Sparkles className="h-3.5 w-3.5 text-[hsl(var(--brand))]" />
                                            <span>{template.fields?.length || 0} fields defined</span>
                                        </div>
                                        <div className="flex items-center space-x-1">
                                            <Calendar className="h-3.5 w-3.5 text-[hsl(var(--brand))]" />
                                            <span className="capitalize">{template.frequency}</span>
                                        </div>
                                        <div className="flex items-center space-x-1">
                                            <Users className="h-3.5 w-3.5 text-[hsl(var(--brand))]" />
                                            <span className="capitalize">{template.department || "General"}</span>
                                        </div>
                                        <div className="flex items-center space-x-1">
                                            <Eye className="h-3.5 w-3.5 text-[hsl(var(--brand))]" />
                                            <span className="capitalize">{template.category || "Uncategorized"}</span>
                                        </div>
                                    </div>

                                    <div className="flex justify-end items-center space-x-2 pt-4">
                                        {!showArchived ? (
                                            <>
                                                <Button
                                                    size="sm"
                                                    variant="outline"
                                                    onClick={() => router.push(`/manager/compliance-templates/${template.template_id}/edit`)}
                                                    className="border-slate-200 hover:bg-slate-50 text-slate-700 bg-white"
                                                >
                                                    <Edit className="h-3.5 w-3.5 mr-1" />
                                                    Edit
                                                </Button>
                                                <Button
                                                    size="sm"
                                                    onClick={() => setTemplateToArchive(template)}
                                                    className="bg-amber-50 hover:bg-amber-100 text-amber-600 border border-amber-100 shadow-sm"
                                                >
                                                    <Archive className="h-3.5 w-3.5 mr-1" />
                                                    Archive
                                                </Button>
                                            </>
                                        ) : (
                                            <>
                                                <Button
                                                    size="sm"
                                                    variant="outline"
                                                    onClick={() => restoreMutation.mutate(template.template_id)}
                                                    className="border-slate-200 hover:bg-slate-50 text-slate-700 bg-white"
                                                >
                                                    <RotateCcw className="h-3.5 w-3.5 mr-1" />
                                                    Restore
                                                </Button>
                                                <Button
                                                    size="sm"
                                                    onClick={() => setTemplateToDelete(template)}
                                                    className="bg-red-50 hover:bg-red-100 text-red-600 border border-red-100 shadow-sm"
                                                >
                                                    <Trash2 className="h-3.5 w-3.5 mr-1" />
                                                    Delete
                                                </Button>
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
                <DialogContent className="max-w-md bg-white border-none shadow-2xl p-6 rounded-2xl">
                    <DialogHeader className="space-y-3">
                        <DialogTitle className="text-lg font-bold flex items-center gap-2 text-slate-800">
                            <Archive className="text-amber-500" size={20} />
                            Archive Compliance Template?
                        </DialogTitle>
                        <DialogDescription className="text-xs text-slate-500 leading-relaxed">
                            Archiving the template <strong>{templateToArchive?.name}</strong> will hide it from employees so they can no longer start new logs using it.
                        </DialogDescription>
                    </DialogHeader>
                    <div className="my-4 p-3 bg-amber-50/50 rounded-xl border border-amber-100 text-[11px] text-amber-700 space-y-1">
                        <p className="font-semibold">What happens to historical logs?</p>
                        <p>All historic compliance submission logs, readings, manager approvals, corrective actions, and employee signatures will remain fully preserved and visible in the reports dashboard.</p>
                        <p className="mt-1 font-semibold">Can I restore it?</p>
                        <p>Yes, you can find this template under the "Archived Templates" tab and restore it back to active status at any time.</p>
                    </div>
                    <DialogFooter className="flex sm:justify-end gap-2 pt-2">
                        <Button
                            variant="outline"
                            onClick={() => setTemplateToArchive(null)}
                            className="text-xs border-slate-200"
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
                            className="text-xs bg-amber-600 hover:bg-amber-700 text-white"
                        >
                            Archive Template
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* Permanent Delete Confirmation Dialog */}
            <Dialog open={!!templateToDelete} onOpenChange={(open) => { if (!open) setTemplateToDelete(null); }}>
                <DialogContent className="max-w-md bg-white border-none shadow-2xl p-6 rounded-2xl">
                    <DialogHeader className="space-y-3">
                        <DialogTitle className="text-lg font-bold flex items-center gap-2 text-red-600">
                            <AlertTriangle size={20} />
                            Delete Compliance Template?
                        </DialogTitle>
                        <DialogDescription className="text-xs text-slate-500 leading-relaxed">
                            Are you sure you want to permanently delete the template <strong>{templateToDelete?.name}</strong>?
                        </DialogDescription>
                    </DialogHeader>
                    <div className="my-4 p-3 bg-red-50/60 rounded-xl border border-red-100 text-[11px] text-red-700 space-y-1">
                        <p className="font-semibold">⚠️ Warning:</p>
                        <p>• Associated checklist tasks will be <strong>permanently deleted</strong> from checklist templates and active shift checklists.</p>
                        <p>• Historical compliance logs, readings, values, and signatures will <strong>NOT</strong> be deleted and remain preserved for auditing. However, they will be disconnected from this template.</p>
                        <p className="font-semibold mt-1">This action cannot be undone.</p>
                    </div>
                    <DialogFooter className="flex sm:justify-end gap-2 pt-2">
                        <Button
                            variant="outline"
                            onClick={() => setTemplateToDelete(null)}
                            className="text-xs border-slate-200"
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
                            className="text-xs bg-red-600 hover:bg-red-700 text-white font-semibold"
                        >
                            Delete Permanently
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </DashboardLayout>
    );
}
