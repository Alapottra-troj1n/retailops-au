"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/badge";
import { apiGet, apiDelete, apiPatch } from "@/lib/api-client";
import { useModulePermissions } from "@/hooks/use-permissions";
import { Plus, Trash2, Edit, Eye, ClipboardList, Archive, RotateCcw, AlertTriangle } from "lucide-react";
import { whenLabel } from "@/lib/relative-when";
import { FormRunner } from "@/components/compliance/form-runner";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import {
    Dialog,
    DialogContent,
    DialogBody,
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

/** Status text tones: stamped, never painted. */
const LAST_LOG_TONES = {
    neutral: "text-[hsl(var(--muted-foreground))]",
    good: "text-[hsl(var(--success-fg))]",
    warn: "text-[hsl(var(--warning-fg))]",
    bad: "text-[hsl(var(--danger-fg))]",
} as const;

/** How the last log went, in the words a manager scans for. */
function describeLastLog(sub: any): { tone: keyof typeof LAST_LOG_TONES; text: string } {
    if (!sub) return { tone: "neutral", text: "—" };
    const outOfRange = (sub.values ?? []).filter((v: any) => v.is_valid === false).length;
    if (sub.status === "rejected") return { tone: "bad", text: "Rejected" };
    if (sub.status === "pending_approval") {
        return { tone: "warn", text: outOfRange > 0 ? `${outOfRange} out of range · awaiting sign-off` : "Awaiting sign-off" };
    }
    if (outOfRange > 0) return { tone: "warn", text: `${outOfRange} out of range` };
    return { tone: "good", text: "All in range" };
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
    /**
     * The template being viewed: the card itself opens it, as does View.
     * Rendered by FormRunner in preview mode, so what is shown is exactly the
     * form staff are handed — not a second summary written for the library.
     */
    const [templateToView, setTemplateToView] = useState<any>(null);
    const [templateToDelete, setTemplateToDelete] = useState<any>(null);

    /**
     * The most recent log against each template. GET /compliance-reports is
     * newest-first and already embeds the readings, so the last hundred logs
     * are enough to say, for a venue's handful of templates, when each was
     * last done and how it went — without a new endpoint. Keyed under
     * "compliance-reports" so a sign-off or a delete refreshes it too.
     */
    const { data: recent } = useQuery({
        queryKey: ["compliance-reports", "latest-per-template"],
        queryFn: () => apiGet<{ submissions: any[] }>("/compliance-reports?limit=100"),
        staleTime: 60_000,
    });
    const latestByTemplate = React.useMemo(() => {
        const map = new Map<string, any>();
        for (const sub of recent?.submissions ?? []) {
            if (!map.has(sub.template_id)) map.set(sub.template_id, sub);
        }
        return map;
    }, [recent]);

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
                {/* Toolbar: Active / Archived, and Create. One row at every width. */}
                <div className="flex items-center justify-between gap-3">
                    <div
                        role="group"
                        aria-label="Which templates to show"
                        className="flex items-center gap-0.5 rounded-lg border border-[hsl(var(--border))]/50 bg-[hsl(var(--muted))] p-0.5"
                    >
                        {([false, true] as const).map(archived => (
                            <button
                                key={String(archived)}
                                type="button"
                                aria-pressed={showArchived === archived}
                                onClick={() => setShowArchived(archived)}
                                className={cn(
                                    "h-9 rounded-md px-3 text-xs font-semibold transition-all sm:px-4",
                                    showArchived === archived
                                        ? "bg-[hsl(var(--card))] text-[hsl(var(--foreground))] shadow-xs"
                                        : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                                )}
                            >
                                {archived ? "Archived" : "Active"}
                            </button>
                        ))}
                    </div>

                    {canWrite && (
                        <Button
                            onClick={() => router.push(`/${role}/compliance/templates/create`)}
                            className="h-9 gap-1.5 px-3 text-xs font-bold sm:h-10 sm:px-4 sm:text-sm"
                        >
                            <Plus className="h-4 w-4" aria-hidden="true" />
                            <span>Create template</span>
                        </Button>
                    )}
                </div>

                {isLoading ? (
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3" aria-busy="true" aria-label="Loading templates">
                        {[0, 1, 2].map(i => <div key={i} className="h-36 animate-pulse rounded-xl bg-[hsl(var(--muted))]" />)}
                    </div>
                ) : templates.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--card))] px-6 py-12 text-center">
                        <ClipboardList className="mx-auto mb-3 h-8 w-8 text-[hsl(var(--muted-foreground))]/60" aria-hidden="true" />
                        {showArchived ? (
                            <>
                                <p className="text-sm font-semibold text-[hsl(var(--foreground))]">Nothing archived</p>
                                <p className="mx-auto mt-1 max-w-xs text-xs text-[hsl(var(--muted-foreground))]">
                                    Archiving a template hides it from staff without losing its logs. Archived ones appear here and can be restored.
                                </p>
                            </>
                        ) : (
                            <>
                                <p className="text-sm font-semibold text-[hsl(var(--foreground))]">No templates yet</p>
                                <p className="mx-auto mt-1 max-w-xs text-xs text-[hsl(var(--muted-foreground))]">
                                    A template is the form staff fill in on their shift — a fridge temperature check, a cleaning sign-off, a delivery log. Readings outside the range you set come to you for sign-off.
                                </p>
                                {canWrite && (
                                    <Button
                                        onClick={() => router.push(`/${role}/compliance/templates/create`)}
                                        className="mt-4 h-10 gap-1.5"
                                    >
                                        <Plus className="h-4 w-4" aria-hidden="true" /> Create your first template
                                    </Button>
                                )}
                            </>
                        )}
                    </div>
                ) : (
                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2 md:gap-6 lg:grid-cols-3">
                        {templates.map((template: any) => (
                            <Card
                                key={template.template_id}
                                role="button"
                                tabIndex={0}
                                aria-label={`View ${template.name}`}
                                onClick={() => setTemplateToView(template)}
                                onKeyDown={(e) => {
                                    if (e.target !== e.currentTarget) return;
                                    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setTemplateToView(template); }
                                }}
                                className="border border-slate-200 bg-white text-slate-800 relative overflow-hidden group cursor-pointer hover:border-[hsl(var(--brand))]/40 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]/30 transition-all shadow-xs rounded-xl sm:rounded-2xl"
                            >
                                <CardContent className="space-y-3 p-3.5 sm:p-5">
                                    <div className="flex items-start justify-between gap-2">
                                        <div className="min-w-0 space-y-0.5">
                                            <h4 className="truncate text-sm font-bold tracking-tight text-[hsl(var(--foreground))] transition-colors group-hover:text-[hsl(var(--brand))] sm:text-base">{template.name}</h4>
                                            <p className="line-clamp-1 text-xs text-[hsl(var(--muted-foreground))]">
                                                {template.description || `${template.fields?.length || 0} field${(template.fields?.length || 0) === 1 ? "" : "s"}`}
                                            </p>
                                        </div>
                                        <StatusBadge status={template.is_active ? "active" : "inactive"} />
                                    </div>

                                    {(() => {
                                        const last = latestByTemplate.get(template.template_id);
                                        const state = describeLastLog(last);
                                        return (
                                            <div className="flex items-center justify-between gap-3 rounded-lg border border-[hsl(var(--border))]/70 bg-[hsl(var(--muted))]/40 px-3 py-2 text-xs">
                                                <span className="min-w-0 truncate text-[hsl(var(--muted-foreground))]">
                                                    {last ? (
                                                        <>Last logged <strong className="font-semibold text-[hsl(var(--foreground))]">{whenLabel(last.submitted_at)}</strong>{last.submitted_by_name ? ` · ${last.submitted_by_name}` : ""}</>
                                                    ) : "Not logged yet"}
                                                </span>
                                                <span className={cn("shrink-0 font-bold", LAST_LOG_TONES[state.tone])}>{state.text}</span>
                                            </div>
                                        );
                                    })()}

                                    {/* Action buttons */}
                                    <div className="flex flex-wrap items-center gap-2 pt-1 sm:pt-4 sm:justify-end">
                                        <Button
                                            size="sm"
                                            variant="outline"
                                            onClick={(e) => { e.stopPropagation(); setTemplateToView(template); }}
                                            className="h-8 flex-1 sm:flex-none border-[hsl(var(--brand))]/30 bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))] hover:bg-[hsl(var(--brand))]/10 text-xs font-semibold"
                                        >
                                            <Eye className="h-3.5 w-3.5 mr-1" />
                                            View
                                        </Button>
                                        {!showArchived ? (
                                            <>
                                                {canWrite && (
                                                    <Button
                                                        size="sm"
                                                        variant="outline"
                                                        onClick={(e) => { e.stopPropagation(); router.push(`/${role}/compliance/templates/${template.template_id}/edit`); }}
                                                        className="h-8 flex-1 sm:flex-none border-slate-200 bg-white text-slate-700 hover:bg-slate-50 text-xs font-semibold"
                                                    >
                                                        <Edit className="h-3.5 w-3.5 mr-1" />
                                                        Edit
                                                    </Button>
                                                )}
                                                {canWrite && (
                                                    <Button
                                                        size="sm"
                                                        onClick={(e) => { e.stopPropagation(); setTemplateToArchive(template); }}
                                                        className="h-8 flex-1 sm:flex-none border border-amber-100 bg-amber-50 text-amber-600 shadow-xs hover:bg-amber-100 text-xs font-semibold"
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
                                                        onClick={(e) => { e.stopPropagation(); restoreMutation.mutate(template.template_id); }}
                                                        className="h-8 flex-1 sm:flex-none border-slate-200 bg-white text-slate-700 hover:bg-slate-50 text-xs font-semibold"
                                                    >
                                                        <RotateCcw className="h-3.5 w-3.5 mr-1" />
                                                        Restore
                                                    </Button>
                                                )}
                                                {canDelete && (
                                                    <Button
                                                        size="sm"
                                                        onClick={(e) => { e.stopPropagation(); setTemplateToDelete(template); }}
                                                        className="h-8 flex-1 sm:flex-none border border-red-100 bg-red-50 text-red-600 shadow-xs hover:bg-red-100 text-xs font-semibold"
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

            {/* View: the form as staff see it, read-only */}
            <Dialog open={!!templateToView} onOpenChange={(open) => { if (!open) setTemplateToView(null); }}>
                <DialogContent variant="sheet" className="sm:max-w-2xl">
                    <DialogHeader className={sheetHeaderClass}>
                        <DialogTitle className="flex items-center gap-2">
                            <ClipboardList size={18} aria-hidden="true" className="text-[hsl(var(--brand))]" />
                            {templateToView?.name}
                        </DialogTitle>
                        <DialogDescription>
                            {templateToView?.description ? `${templateToView.description} · ` : ""}
                            {templateToView?.fields?.length ?? 0} field{(templateToView?.fields?.length ?? 0) === 1 ? "" : "s"} · shown as staff will see it
                        </DialogDescription>
                    </DialogHeader>
                    <DialogBody className="py-3">
                        {templateToView && (
                            <FormRunner preview open={false} onClose={() => { }} template={templateToView} />
                        )}
                    </DialogBody>
                    <DialogFooter className="border-t border-[hsl(var(--border))] pt-3">
                        <Button variant="outline" className="h-11" onClick={() => setTemplateToView(null)}>Close</Button>
                        {canWrite && templateToView && !templateToView.is_archived && (
                            <Button
                                className="h-11"
                                onClick={() => router.push(`/${role}/compliance/templates/${templateToView.template_id}/edit`)}
                            >
                                <Edit className="h-4 w-4 mr-1" /> Edit template
                            </Button>
                        )}
                    </DialogFooter>
                </DialogContent>
            </Dialog>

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
