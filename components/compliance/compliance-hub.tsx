"use client";

import React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { DashboardLayout } from "@/components/layout";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { ClipboardCheck, FileSignature, BarChart3, LineChart } from "lucide-react";
import { apiGet } from "@/lib/api-client";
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
                {/*
                 * The bar is auto-height with wrapping triggers rather than the
                 * fixed h-9 row it was: at 360px, "Approvals" plus its icon and
                 * count badge does not fit in a third of the width, and the
                 * trigger's whitespace-nowrap pushed the label out of its own
                 * box instead of wrapping. Stacking the icon over the label on a
                 * phone keeps all three readable and gives each a 56px target.
                 */}
                <TabsList className="mb-5 grid h-auto w-full grid-cols-2 gap-1 sm:mb-8 sm:h-9 sm:grid-cols-4 sm:gap-0">
                    <TabsTrigger
                        value="logs"
                        className="flex h-14 flex-col items-center justify-center gap-1 px-1 text-xs sm:h-auto sm:flex-row sm:gap-2 sm:text-sm"
                    >
                        <ClipboardCheck size={16} /> Logs
                    </TabsTrigger>
                    <TabsTrigger
                        value="approvals"
                        className="relative flex h-14 flex-col items-center justify-center gap-1 px-1 text-xs sm:h-auto sm:flex-row sm:gap-2 sm:text-sm"
                    >
                        <FileSignature size={16} /> Approvals
                        {pendingCount > 0 && (
                            // Pinned to the corner on a phone so it never competes
                            // with the label for the narrow width.
                            <span className="absolute right-1 top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-red-500 px-1.5 text-[10px] font-bold text-white sm:static sm:ml-1">
                                {pendingCount}
                            </span>
                        )}
                    </TabsTrigger>
                    <TabsTrigger
                        value="reports"
                        className="flex h-14 flex-col items-center justify-center gap-1 px-1 text-xs sm:h-auto sm:flex-row sm:gap-2 sm:text-sm"
                    >
                        <BarChart3 size={16} /> Reports
                    </TabsTrigger>
                    <TabsTrigger
                        value="insights"
                        className="flex h-14 flex-col items-center justify-center gap-1 px-1 text-xs sm:h-auto sm:flex-row sm:gap-2 sm:text-sm"
                    >
                        <LineChart size={16} /> Insights
                    </TabsTrigger>
                </TabsList>

                <TabsContent value="logs">
                    <TemplatesPanel role={role} />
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
