"use client";

import React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { DashboardLayout } from "@/components/layout";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { ClipboardList, FileSignature, History, LineChart } from "lucide-react";
import { apiGet } from "@/lib/api-client";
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
 * The tab lives in the URL (?tab=templates|signoff|history|insights) so a
 * tab is linkable — which matters because compliance notifications deep-link
 * straight to the sign-off queue (see lib/compliance-engine.ts).
 *
 * The tabs are named for what they hold. They used to be Logs · Approvals ·
 * Reports · Insights, where "Logs" showed the templates and the logs
 * themselves were under "Reports" — a trap for anyone new to the module. The
 * old values are still accepted (LEGACY_TABS) because they are already in
 * notification links, bookmarks and the cron's messages.
 *
 * On a phone the header is one compact strip: the page name and the four
 * tabs, sticky. It used to also carry a subtitle, a pending pill and the
 * templates toolbar — 177px, a fifth of the screen, pinned — and said
 * "pending" three times. The count now lives once, on the Sign-off tab.
 */

const TABS = ["templates", "signoff", "history", "insights"] as const;
type ComplianceTab = (typeof TABS)[number];

const DEFAULT_TAB: ComplianceTab = "templates";

/** The names the tabs had before they were renamed to say what they hold. */
const LEGACY_TABS: Record<string, ComplianceTab> = {
    logs: "templates",
    approvals: "signoff",
    reports: "history",
};

function resolveTab(value: string | null): ComplianceTab {
    if (!value) return DEFAULT_TAB;
    if ((TABS as readonly string[]).includes(value)) return value as ComplianceTab;
    return LEGACY_TABS[value] ?? DEFAULT_TAB;
}

const TAB_DEFS: Array<{ value: ComplianceTab; label: string; icon: React.ComponentType<{ size?: number; className?: string }> }> = [
    { value: "templates", label: "Templates", icon: ClipboardList },
    { value: "signoff", label: "Sign-off", icon: FileSignature },
    { value: "history", label: "History", icon: History },
    { value: "insights", label: "Insights", icon: LineChart },
];

export function ComplianceHub({ role }: { role: "owner" | "manager" }) {
    const router = useRouter();
    const pathname = usePathname();
    const searchParams = useSearchParams();

    /**
     * The URL is the single source of truth for the active tab — there is no
     * local tab state to fall out of sync with it. Deriving it makes the back
     * button and a shared link behave correctly for free.
     */
    const activeTab = resolveTab(searchParams.get("tab"));

    const handleTabChange = (value: string) => {
        const params = new URLSearchParams(searchParams.toString());
        params.set("tab", value);
        router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    };

    // Badge the sign-off tab so the queue is visible without opening it.
    // Same query key as the panel, so the two share one fetch.
    const { data: pending } = useQuery({
        queryKey: ["compliance-approvals-queue"],
        queryFn: () => apiGet<{ submissions: unknown[]; total: number }>("/compliance-reports?status=pending_approval"),
    });
    // `total`, not the page length: the badge counts the whole queue even
    // though only the first page is fetched.
    const pendingCount = pending?.total ?? 0;

    return (
        <DashboardLayout
            role={role}
            pageTitle="Compliance"
            pageDescription="The checks your venue must record: the templates staff fill in, the logs waiting for sign-off, and the history behind them."
        >
            <Tabs value={activeTab} onValueChange={handleTabChange} className="w-full">
                {/* Phone: one sticky strip. `-top-3 -mt-3 pt-3` all equal main's
                    mobile top padding — a sticky child parks at the scroll
                    container's CONTENT edge, so without them a 12px strip above
                    the header showed the page scrolling past. Static from sm. */}
                <div
                    className={cn(
                        "sticky -top-3 -mt-3 z-30 -mx-4 border-b border-[hsl(var(--border))]/40 bg-[hsl(var(--background))]/95 px-4 pt-3 pb-2 backdrop-blur-md mb-4",
                        "sm:static sm:top-auto sm:z-auto sm:mx-0 sm:mt-0 sm:mb-6 sm:border-0 sm:bg-transparent sm:px-0 sm:pt-0 sm:pb-0 sm:backdrop-blur-none"
                    )}
                >
                    {/* The page name, on the phone only: DashboardLayout draws it on lg. */}
                    <h1 className="mb-2 text-lg font-bold tracking-tight text-[hsl(var(--foreground))] lg:hidden">
                        Compliance
                    </h1>

                    <TabsList
                        aria-label="Compliance sections"
                        className="grid h-auto w-full grid-cols-4 gap-1 rounded-xl border border-[hsl(var(--border))]/50 bg-[hsl(var(--muted))] p-1 sm:h-9 sm:gap-0 sm:p-0.5"
                    >
                        {TAB_DEFS.map(({ value, label, icon: Icon }) => (
                            <TabsTrigger
                                key={value}
                                value={value}
                                className="flex h-10 items-center justify-center gap-1.5 rounded-lg px-1 text-xs font-bold sm:h-auto sm:gap-2 sm:text-sm"
                            >
                                <Icon size={15} className="hidden sm:block" aria-hidden />
                                {label}
                                {value === "signoff" && pendingCount > 0 && (
                                    <span
                                        aria-label={`${pendingCount} waiting`}
                                        className="flex h-4 min-w-4 items-center justify-center rounded-full bg-[hsl(var(--danger))] px-1 text-[10px] font-black leading-none text-white sm:h-5 sm:min-w-5 sm:px-1.5"
                                    >
                                        {pendingCount}
                                    </span>
                                )}
                            </TabsTrigger>
                        ))}
                    </TabsList>
                </div>

                <TabsContent value="templates">
                    <TemplatesPanel role={role} />
                </TabsContent>

                <TabsContent value="signoff">
                    <ApprovalsPanel />
                </TabsContent>

                <TabsContent value="history">
                    <ReportsPanel role={role} />
                </TabsContent>

                <TabsContent value="insights">
                    <InsightsPanel />
                </TabsContent>
            </Tabs>
        </DashboardLayout>
    );
}
