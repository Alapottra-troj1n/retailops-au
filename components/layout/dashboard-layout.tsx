"use client";

import React, { useState } from "react";
import { Sidebar } from "./sidebar";
import { TopNav } from "./topnav";
import { ImpersonationBanner } from "./impersonation-banner";
import { motion } from "framer-motion";
import { useAuth } from "@/hooks/use-auth";
import { cn } from "@/lib/utils";

import { MobileNav } from "./mobile-nav";
import { ModuleTabs } from "./module-tabs";
import { usePathname } from "next/navigation";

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

    // Use localStorage to persist the user's preference
    const [isCollapsed, setIsCollapsed] = useState(defaultCollapsed || isRosterRoute);

    React.useEffect(() => {
        const saved = localStorage.getItem('sidebar-collapsed');
        if (saved !== null) {
            setIsCollapsed(saved === 'true');
        }
    }, []);

    // Save preference when manually changed
    const handleToggleCollapse = () => {
        const newState = !isCollapsed;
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

                {/*
                  Second-level nav for the current sidebar group — Attendance /
                  Timesheets / Leave / Approvals and friends.

                  Sits OUTSIDE <main> deliberately: it is chrome, so its position
                  must not depend on whether the page below it renders a title
                  block or actions, and it must not re-fade on every navigation.
                  Renders nothing when the group has fewer than two tabs.
                */}
                <ModuleTabs role={role} />

                {/* Page Content with fade-in animation */}
                <motion.main
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{ duration: 0.15 }}
                    /*
                      Reserve the scrollbar gutter permanently. Scrollbars here
                      take layout width (6px, see app/globals.css) rather than
                      overlaying, so a short tab page and a long one rendered at
                      two different content widths — everything jumped sideways
                      as you moved between tabs.
                    */
                    style={{ scrollbarGutter: "stable" }}
                    className="flex-1 flex flex-col overflow-y-auto px-4 lg:px-6 pt-0 lg:pt-6 pb-28 lg:pb-6"
                >
                    {/* Page Content with fade-in animation */}
                    {(pageTitle || actions) && (
                        <div className={cn(
                            "justify-between mb-4 lg:mb-8 gap-4",
                            actions ? "flex flex-col md:flex-row md:items-center pt-3 lg:pt-0" : "hidden lg:flex lg:flex-row lg:items-center"
                        )}>
                            <div className="hidden lg:block">
                                <h1 className="text-2xl font-bold tracking-tight text-[hsl(var(--foreground))]">{pageTitle}</h1>
                                {pageDescription && (
                                    <p className="text-[hsl(var(--muted-foreground))] mt-1">{pageDescription}</p>
                                )}
                            </div>
                            {actions && (
                                <div className="flex items-center gap-3 shrink-0">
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
