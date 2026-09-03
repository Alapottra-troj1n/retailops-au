"use client";

import React, { useState } from "react";
import { Sidebar } from "./sidebar";
import { TopNav } from "./topnav";
import { ImpersonationBanner } from "./impersonation-banner";
import { motion } from "framer-motion";
import { useAuth } from "@/hooks/use-auth";
import { cn } from "@/lib/utils";

import { MobileNav } from "./mobile-nav";
import { usePathname } from "next/navigation";

/**
 * The remembered sidebar width, cached at module scope.
 *
 * DashboardLayout is rendered by each PAGE rather than by a layout.tsx, so it
 * remounts on every navigation. State that starts at `defaultCollapsed` and is
 * corrected from localStorage in an effect therefore replayed that correction
 * every single time: click a module, the rail mounts at 72px, the effect flips
 * it, and the sidebar and the page margin animate open again. The width
 * appeared to lurch on every click.
 *
 * Holding the last read here survives the remount, so from the second
 * navigation on the correct width IS the initial state and nothing animates.
 *
 * Deliberately not read during render: localStorage does not exist during SSR,
 * and reading it while rendering would desync the one hydration pass. The
 * effect below fills it in.
 */
let rememberedCollapsed: boolean | null = null;

/** Cache and pass through, so nothing reassigns the binding from inside a component. */
function rememberCollapsed(next: boolean): boolean {
    rememberedCollapsed = next;
    return next;
}

interface DashboardLayoutProps {
    children: React.ReactNode;
    /**
     * The nav to render. Pages pass this as a literal. For a user whose live
     * auth role is "custom" the Sidebar and MobileNav ignore it and build from
     * the permission matrix instead — see the note in sidebar.tsx.
     */
    role: "owner" | "manager" | "supervisor" | "employee" | "custom";
    pageTitle: React.ReactNode;
    pageDescription?: string;
    businessName?: string;
    actions?: React.ReactNode;
    defaultCollapsed?: boolean;
}

export function DashboardLayout({
    children,
    role,
    pageTitle,
    pageDescription,
    businessName,
    actions,
    defaultCollapsed = true,
}: DashboardLayoutProps) {
    const { user } = useAuth();
    const pathname = usePathname();


    // Check if we're on a roster route
    const isRosterRoute = pathname?.includes('/roster');

    // The roster needs the width, so it always opens shut. Otherwise: the value
    // remembered from earlier in this session, and only failing that the prop.
    const [isCollapsed, setIsCollapsed] = useState(
        isRosterRoute ? true : rememberedCollapsed ?? defaultCollapsed
    );

    React.useEffect(() => {
        // Only the first mount of the session needs to read storage; after that
        // the cache above already held the answer before the first paint.
        if (rememberedCollapsed !== null) return;

        const saved = localStorage.getItem('sidebar-collapsed');
        if (saved !== null) {
            const savedCollapsed = rememberCollapsed(saved === 'true');
            // Do not undo the roster force-collapse.
            if (!isRosterRoute) setIsCollapsed(savedCollapsed);
        }
    }, [isRosterRoute]);

    // Save preference when manually changed
    const handleToggleCollapse = () => {
        const newState = rememberCollapsed(!isCollapsed);
        setIsCollapsed(newState);
        localStorage.setItem('sidebar-collapsed', newState.toString());
    };

    // Only force-collapse when navigating TO a roster route from a non-roster route
    const lastPathRef = React.useRef(pathname);
    React.useEffect(() => {
        const wasRoster = lastPathRef.current?.includes('/roster');
        if (isRosterRoute && !wasRoster) {
            setIsCollapsed(true);
        }
        lastPathRef.current = pathname;
    }, [pathname, isRosterRoute]);

    return (
        <div className="flex h-screen overflow-hidden bg-[hsl(var(--background))]">
            {/* Desktop Sidebar */}
            <div className="hidden lg:block">
                <Sidebar
                    role={role}
                    businessName={businessName || user?.business?.business_name}
                    isCollapsed={isCollapsed}
                    onToggleCollapse={handleToggleCollapse}
                />
            </div>


            {/* Main Content Area — dynamically offset by sidebar width */}
            <div
                className={cn(
                    "flex flex-1 flex-col min-w-0 overflow-hidden transition-[margin] duration-200 ease-[0.4,0,0.2,1]",
                    isCollapsed ? "lg:ml-18" : "lg:ml-65"
                )}
            >
                <ImpersonationBanner />
                <TopNav />

                {/* Page Content with fade-in animation */}
                <motion.main
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{ duration: 0.15 }}
                    /*
                      Reserve the scrollbar gutter permanently. Scrollbars here
                      take layout width (6px, see app/globals.css) rather than
                      overlaying, so a short page and a long one rendered at two
                      different content widths — everything jumped sideways as
                      you moved between modules.
                    */
                    style={{ scrollbarGutter: "stable" }}
                    className="flex-1 flex flex-col overflow-y-auto px-4 lg:px-6 pt-3 sm:pt-4 lg:pt-6 pb-28 lg:pb-6"
                >
                    {/* Page Content with fade-in animation */}
                    {(pageTitle || actions) && (
                        <div className={cn(
                            "justify-between mb-4 lg:mb-8 gap-3 sm:gap-4",
                            actions ? "flex flex-col sm:flex-row sm:items-center" : "hidden lg:flex lg:flex-row lg:items-center"
                        )}>
                            <div className="hidden lg:block">
                                <h1 className="text-2xl font-bold tracking-tight text-[hsl(var(--foreground))]">{pageTitle}</h1>
                                {pageDescription && (
                                    <p className="text-[hsl(var(--muted-foreground))] mt-1">{pageDescription}</p>
                                )}
                            </div>
                            {actions && (
                                <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
                                    {actions}
                                </div>
                            )}
                        </div>
                    )}

                    {children}
                </motion.main>
            </div>

            {/* Mobile Navigation Bar */}
            <MobileNav role={role} />
        </div>
    );
}
