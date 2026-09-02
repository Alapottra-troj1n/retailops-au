"use client";

import React, { useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { DashboardLayout } from "@/components/layout";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { ClipboardCheck, FileSignature, BarChart3, LineChart, Plus } from "lucide-react";
import { apiGet } from "@/lib/api-client";
import { useModulePermissions } from "@/hooks/use-permissions";
import { cn } from "@/lib/utils";
import { TemplatesPanel } from "./panels/templates-panel";
import { ApprovalsPanel } from "./panels/approvals-panel";
import { ReportsPanel } from "./panels/reports-panel";
import { InsightsPanel } from "./panels/insights-panel";

/**
 * Compliance hub — one route for what used to be three.
 *
 * Replaces /{role}/compliance-templates, /{role}/compliance-approvals and
 * /{role}/compliance-reports, which were six near-identical page files.
 * Follows the ApprovalsHub pattern: a shared component taking `role`, with
 * thin per-role page shells.
 *
 * The tab lives in the URL (?tab=logs|approvals|reports) so a tab is
 * linkable — which matters because compliance notifications deep-link
 * straight to the approvals queue (see lib/compliance-engine.ts).
 */

const TABS = ["logs", "approvals", "reports", "insights"] as const;
type ComplianceTab = typeof TABS[number];

const DEFAULT_TAB: ComplianceTab = "logs";

function isTab(value: string | null): value is ComplianceTab {
    return !!value && (TABS as readonly string[]).includes(value);
}

export function ComplianceHub({ role }: { role: "owner" | "manager" }) {
    const router = useRouter();
    const pathname = usePathname();
    const searchParams = useSearchParams();
    const { canWrite } = useModulePermissions("compliance");
    const [showArchived, setShowArchived] = useState(false);

    /**
     * The URL is the single source of truth for the active tab — there is no
     * local tab state to fall out of sync with it.
     *
     * ApprovalsHub instead mirrors the query param into useState and re-syncs
     * in an effect; that needs an extra render and trips
     * react-hooks/set-state-in-effect. Deriving it is simpler and makes the
     * back button and a shared link behave correctly for free, which matters
     * because compliance notifications deep-link to ?tab=approvals.
     */
    const urlTab = searchParams.get("tab");
    const activeTab: ComplianceTab = isTab(urlTab) ? urlTab : DEFAULT_TAB;

    const handleTabChange = (value: string) => {
        const params = new URLSearchParams(searchParams.toString());
        params.set("tab", value);
        router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    };

    // Badge the approvals tab so the queue is visible without opening it.
    // Same query key as the panel, so the two share one fetch.
    const { data: pending } = useQuery({
        queryKey: ["compliance-approvals-queue"],
        queryFn: () => apiGet<{ submissions: any[]; total: number; limit: number; offset: number; has_more: boolean }>("/compliance-reports?status=pending_approval"),
    });
    // `total`, not the page length: the badge counts the whole queue even
    // though only the first page is fetched.
    const pendingCount = pending?.total ?? 0;

    return (
        <DashboardLayout
            role={role}
            pageTitle="Compliance"
            pageDescription="Build log templates, sign off out-of-range readings, and report on completed logs."
        >
            <Tabs value={activeTab} onValueChange={handleTabChange} className="w-full">
                {/* Sticky Header on Mobile: holds page title, module tabs, and action toolbar (static on desktop) */}
                <div className="sticky top-0 z-30 -mx-4 px-4 pt-3 pb-2.5 bg-[hsl(var(--background))]/95 backdrop-blur-md border-b border-[hsl(var(--border))]/40 mb-3 sm:static sm:z-auto sm:mx-0 sm:px-0 sm:pt-0 sm:pb-0 sm:bg-transparent sm:backdrop-blur-none sm:border-0 sm:mb-6 transition-all">
                    {/* Mobile Header: provides natural gap and title context on mobile screens (hidden on lg where DashboardLayout renders title) */}
                    <div className="lg:hidden pb-2.5">
                        <div className="flex items-center justify-between gap-3">
                            <div>
                                <h1 className="text-xl font-bold tracking-tight text-[hsl(var(--foreground))]">
                                    Compliance
                                </h1>
                                <p className="text-xs text-[hsl(var(--muted-foreground))] mt-0.5">
                                    {pendingCount > 0
                                        ? `${pendingCount} log${pendingCount === 1 ? "" : "s"} awaiting sign-off`
                                        : "Log templates, sign-offs, and compliance reports"}
                                </p>
                            </div>
                            {pendingCount > 0 && (
                                <span className="flex items-center gap-1.5 rounded-full bg-amber-500/15 border border-amber-500/30 px-2.5 py-1 text-xs font-semibold text-amber-700 dark:text-amber-400 shadow-xs">
                                    <span className="relative flex h-2 w-2">
                                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-500 opacity-75" />
                                        <span className="relative inline-flex rounded-full h-2 w-2 bg-amber-500" />
                                    </span>
                                    {pendingCount} Pending
                                </span>
                            )}
                        </div>
                    </div>

                    {/*
                     * Responsive tabs bar with 4 clean touch targets.
                     */}
                    <TabsList className="grid h-auto w-full grid-cols-4 gap-1 p-1 bg-[hsl(var(--muted))] rounded-xl border border-[hsl(var(--border))]/50 sm:h-9 sm:gap-0 sm:p-0.5">
                        <TabsTrigger
                            value="logs"
                            className="flex h-11 flex-col items-center justify-center gap-0.5 rounded-lg px-1 text-xs font-semibold sm:h-auto sm:flex-row sm:gap-2 sm:text-sm"
                        >
                            <ClipboardCheck size={15} /> Logs
                        </TabsTrigger>
                        <TabsTrigger
                            value="approvals"
                            className="relative flex h-11 flex-col items-center justify-center gap-0.5 rounded-lg px-1 text-xs font-semibold sm:h-auto sm:flex-row sm:gap-2 sm:text-sm"
                        >
                            <FileSignature size={15} /> Approvals
                            {pendingCount > 0 && (
                                <span className="absolute right-1 top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[9px] font-black text-white sm:static sm:ml-1 sm:h-5 sm:min-w-5 sm:px-1.5 sm:text-[10px]">
                                    {pendingCount}
                                </span>
                            )}
                        </TabsTrigger>
                        <TabsTrigger
                            value="reports"
                            className="flex h-11 flex-col items-center justify-center gap-0.5 rounded-lg px-1 text-xs font-semibold sm:h-auto sm:flex-row sm:gap-2 sm:text-sm"
                        >
                            <BarChart3 size={15} /> Reports
                        </TabsTrigger>
                        <TabsTrigger
                            value="insights"
                            className="flex h-11 flex-col items-center justify-center gap-0.5 rounded-lg px-1 text-xs font-semibold sm:h-auto sm:flex-row sm:gap-2 sm:text-sm"
                        >
                            <LineChart size={15} /> Insights
                        </TabsTrigger>
                    </TabsList>

                    {/* Mobile Only: Active / Archive tabs toggle & Create Template button directly inside sticky header */}
                    {activeTab === "logs" && (
                        <div className="pt-2.5 flex items-center justify-between gap-2 sm:hidden">
                            {/* Active / Archive Toggle */}
                            <div className="flex items-center gap-0.5 rounded-lg bg-[hsl(var(--muted))] p-0.5 border border-[hsl(var(--border))]/50">
                                <button
                                    onClick={() => setShowArchived(false)}
                                    className={cn(
                                        "h-7 rounded-md px-2.5 text-xs font-semibold transition-all",
                                        !showArchived
                                            ? "bg-white text-slate-800 shadow-xs font-bold"
                                            : "text-slate-500 hover:text-slate-800"
                                    )}
                                >
                                    Active
                                </button>
                                <button
                                    onClick={() => setShowArchived(true)}
                                    className={cn(
                                        "h-7 rounded-md px-2.5 text-xs font-semibold transition-all",
                                        showArchived
                                            ? "bg-white text-slate-800 shadow-xs font-bold"
                                            : "text-slate-500 hover:text-slate-800"
                                    )}
                                >
                                    Archived
                                </button>
                            </div>

                            {/* Create Template Button */}
                            {canWrite && (
                                <Button
                                    size="sm"
                                    onClick={() => router.push(`/${role}/compliance/templates/create`)}
                                    className="flex h-7 shrink-0 items-center justify-center gap-1 bg-[hsl(var(--brand))] px-2.5 text-xs font-bold text-white shadow-xs hover:bg-[hsl(var(--brand))]/90 rounded-lg"
                                >
                                    <Plus className="h-3.5 w-3.5" />
                                    <span>Create Template</span>
                                </Button>
                            )}
                        </div>
                    )}
                </div>

                <TabsContent value="logs">
                    <TemplatesPanel role={role} showArchived={showArchived} setShowArchived={setShowArchived} />
                </TabsContent>

                <TabsContent value="approvals">
                    <ApprovalsPanel />
                </TabsContent>

                <TabsContent value="reports">
                    <ReportsPanel role={role} />
                </TabsContent>

                <TabsContent value="insights">
                    <InsightsPanel />
                </TabsContent>
            </Tabs>
        </DashboardLayout>
    );
}
