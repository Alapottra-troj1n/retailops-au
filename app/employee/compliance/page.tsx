"use client";

import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { DashboardLayout } from "@/components/layout";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { apiGet } from "@/lib/api-client";
import { useAuth } from "@/hooks/use-auth";
import { ManualLogDialog, type ManualLogToEdit } from "@/components/compliance/manual-log-dialog";
import { ComplianceReportDetailDialog } from "@/components/compliance/compliance-report-detail-dialog";
import { manualLogEditProblem } from "@/lib/compliance-manual";
import { ShieldCheck, Plus, Pencil, PenLine } from "lucide-react";

const PAGE_SIZE = 50;

const STATUS_CLASS: Record<string, string> = {
    approved: "bg-emerald-50 text-emerald-600 border-emerald-200",
    rejected: "bg-rose-50 text-rose-600 border-rose-200",
    pending_approval: "bg-amber-50 text-amber-600 border-amber-200",
};

/**
 * A staff member's own compliance logs, and the place they add one by hand.
 *
 * Only their own: /api/compliance-reports scopes an employee to user_id = them.
 * Templates, the business-wide History and the approvals queue stay on the
 * manager and owner pages, which an employee cannot open.
 *
 * Manual logs follow the 'own' scope (lib/compliance-manual.ts): their own
 * reading, dated today, editable on the day it was entered until a manager
 * reviews it. The Edit button asks the same rule the server does.
 */
export default function EmployeeCompliancePage() {
    const { user } = useAuth();
    const timezone = user?.business?.timezone || "Australia/Sydney";

    const [limit, setLimit] = useState(PAGE_SIZE);
    const [addOpen, setAddOpen] = useState(false);
    const [editing, setEditing] = useState<ManualLogToEdit | null>(null);
    const [viewing, setViewing] = useState<any | null>(null);

    const { data, isLoading } = useQuery({
        queryKey: ["compliance-reports-mine", limit],
        queryFn: () => apiGet<{ submissions: any[]; total: number; has_more: boolean }>(`/compliance-reports?limit=${limit}`),
    });
    const logs = data?.submissions ?? [];

    const canEdit = (log: any) =>
        !!user && manualLogEditProblem(log, user.user_id, "own", timezone) === null;

    return (
        <DashboardLayout
            role="employee"
            pageTitle="Compliance"
            pageDescription="Your compliance logs, and readings added by hand"
            actions={
                <Button onClick={() => setAddOpen(true)}>
                    <Plus size={16} /> Add manual log
                </Button>
            }
        >
            <h2 className="text-base sm:text-lg font-semibold mb-3 sm:mb-4">My Logs</h2>

            {isLoading ? (
                <div className="space-y-2.5 sm:space-y-3">
                    {[1, 2, 3].map((i) => <div key={i} className="skeleton h-20 rounded-xl" />)}
                </div>
            ) : logs.length === 0 ? (
                <Card>
                    <CardContent className="p-6 sm:p-8 text-center">
                        <ShieldCheck size={36} className="mx-auto mb-2 sm:mb-3 text-[hsl(var(--muted-foreground))]" />
                        <p className="text-xs sm:text-sm text-[hsl(var(--muted-foreground))]">
                            No compliance logs yet. Logs you submit from a shift, or add here by hand, appear in this list.
                        </p>
                    </CardContent>
                </Card>
            ) : (
                <div className="space-y-2.5 sm:space-y-3">
                    {logs.map((log: any) => {
                        const when = new Date(log.submitted_at).toLocaleString("en-AU", {
                            weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: timezone,
                        });
                        const statusLabel = log.status === "pending_approval" ? "pending sign-off" : log.status;
                        const editable = canEdit(log);
                        return (
                            <Card key={log.submission_id} className="animate-slide-up">
                                <CardContent className="p-3 sm:p-4">
                                    <div className="flex items-center justify-between gap-3">
                                        <button
                                            type="button"
                                            onClick={() => setViewing(log)}
                                            className="flex min-w-0 flex-1 items-center gap-3 text-left"
                                        >
                                            <div className="flex h-8 w-8 sm:h-10 sm:w-10 shrink-0 items-center justify-center rounded-full bg-[hsl(var(--info-light))]">
                                                <ShieldCheck size={16} className="text-[hsl(var(--info))]" />
                                            </div>
                                            <div className="min-w-0">
                                                <p className="truncate font-medium text-sm sm:text-base">{log.template?.name || "Compliance log"}</p>
                                                <p className="flex flex-wrap items-center gap-1.5 text-xs text-[hsl(var(--muted-foreground))]">
                                                    <span>{when}</span>
                                                    {log.is_manual && (
                                                        <span className="inline-flex items-center gap-0.5 font-bold text-violet-700">
                                                            <PenLine size={11} aria-hidden="true" /> Manual
                                                        </span>
                                                    )}
                                                </p>
                                            </div>
                                        </button>
                                        <div className="flex shrink-0 items-center gap-1.5">
                                            <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold capitalize ${STATUS_CLASS[log.status] ?? "bg-slate-50 text-slate-500 border-slate-200"}`}>
                                                {statusLabel}
                                            </span>
                                            {editable && (
                                                <Button
                                                    size="sm"
                                                    variant="outline"
                                                    onClick={() => setEditing(log)}
                                                    className="h-8 gap-1 px-2.5 text-xs"
                                                    aria-label={`Edit ${log.template?.name || "log"}`}
                                                >
                                                    <Pencil size={13} /> Edit
                                                </Button>
                                            )}
                                        </div>
                                    </div>
                                </CardContent>
                            </Card>
                        );
                    })}
                    {data?.has_more && (
                        <div className="flex justify-center pt-1">
                            <Button variant="outline" size="sm" onClick={() => setLimit((l) => l + PAGE_SIZE)}>
                                Show more
                            </Button>
                        </div>
                    )}
                </div>
            )}

            {addOpen && <ManualLogDialog open onClose={() => setAddOpen(false)} />}
            {editing && <ManualLogDialog open edit={editing} onClose={() => setEditing(null)} />}
            <ComplianceReportDetailDialog report={viewing} onClose={() => setViewing(null)} />
        </DashboardLayout>
    );
}
