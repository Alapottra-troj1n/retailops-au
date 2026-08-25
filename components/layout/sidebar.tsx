"use client";

import React, { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { motion, AnimatePresence } from "framer-motion";
import {
    LayoutDashboard,
    Users,
    CalendarDays,
    CalendarRange,
    CalendarCheck,
    Clock,
    FileText,
    Palmtree,
    DollarSign,
    BarChart3,
    ScrollText,
    Receipt,
    ShieldCheck,
    ChevronLeft,
    ChevronRight,
    MonitorSmartphone,
    ClipboardList,
    Package,
    ClipboardCheck,
    ShoppingCart,
    Settings,
    UserCheck,
} from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { MODULES, grantedModules, primaryPathFor, slugPathFor } from "@/lib/permissions/modules";

export interface NavItem {
    label: string;
    href: string;
    icon: React.ReactNode;
    badge?: string | number;
}

interface SidebarProps {
    role: "owner" | "manager" | "supervisor" | "employee" | "custom";
    businessName?: string;
    isCollapsed?: boolean;
    onToggleCollapse?: () => void;
}

/**
 * Resolves the `icon` name on a ModuleDef to a component. The registry stores a
 * name rather than JSX so lib/permissions/modules.ts stays importable by the
 * edge middleware.
 */
const MODULE_ICONS: Record<string, React.ReactNode> = {
    LayoutDashboard: <LayoutDashboard size={20} />,
    Users: <Users size={20} />,
    CalendarDays: <CalendarDays size={20} />,
    CalendarRange: <CalendarRange size={20} />,
    CalendarCheck: <CalendarCheck size={20} />,
    Clock: <Clock size={20} />,
    FileText: <FileText size={20} />,
    Palmtree: <Palmtree size={20} />,
    DollarSign: <DollarSign size={20} />,
    BarChart3: <BarChart3 size={20} />,
    ScrollText: <ScrollText size={20} />,
    Receipt: <Receipt size={20} />,
    ShieldCheck: <ShieldCheck size={20} />,
    ClipboardList: <ClipboardList size={20} />,
    ClipboardCheck: <ClipboardCheck size={20} />,
    Package: <Package size={20} />,
    ShoppingCart: <ShoppingCart size={20} />,
    UserCheck: <UserCheck size={20} />,
    Settings: <Settings size={20} />,
};

/**
 * Build the nav for an owner-defined custom role from its permission matrix.
 *
 * Exported so mobile-nav.tsx builds from exactly the same list — two nav
 * components disagreeing about what a role can reach is how a "hidden" module
 * ends up linked from the drawer.
 */
export function buildCustomNav(
    permissions: Record<string, string> | null | undefined,
    roleSlug?: string | null
): NavItem[] {
    return grantedModules(permissions as any).map((key) => ({
        label: MODULES[key].label,
        // Link to the role's own address — /business-developer/sales — which the
        // middleware rewrites back onto the canonical page. Falls back to the
        // canonical path when the role has no slug (a pre-028 row), so the nav
        // still works, just with the plainer URL.
        href: roleSlug ? slugPathFor(roleSlug, key) : primaryPathFor(key),
        icon: MODULE_ICONS[MODULES[key].icon] ?? <LayoutDashboard size={20} />,
    }));
}

/**
 * Every item within a nav list carries a DISTINCT icon — the icon is the only
 * thing visible when the sidebar is collapsed, so two entries sharing one are
 * indistinguishable. Previously Approvals and Audit Log were both ShieldCheck,
 * and Compliance Reports and Analytics were both BarChart3.
 *
 * Settings is deliberately absent: it lives in the profile dropdown
 * (components/layout/topnav.tsx) instead.
 */
const ownerNav: NavItem[] = [
    { label: "Dashboard", href: "/owner/dashboard", icon: <LayoutDashboard size={20} /> },
    { label: "Employees", href: "/owner/employees", icon: <Users size={20} /> },
    { label: "Roster", href: "/owner/roster", icon: <CalendarDays size={20} /> },
    { label: "Checklists", href: "/owner/checklists", icon: <ClipboardList size={20} /> },
    { label: "Compliance", href: "/owner/compliance", icon: <ClipboardCheck size={20} /> },
    { label: "Visitor Log", href: "/owner/visitor-log", icon: <UserCheck size={20} /> },
    { label: "Order Guide", href: "/owner/order-guide", icon: <Package size={20} /> },
    { label: "Attendance", href: "/owner/attendance", icon: <Clock size={20} /> },
    { label: "Approvals", href: "/owner/approvals", icon: <ShieldCheck size={20} /> },
    { label: "Timesheets", href: "/owner/timesheets", icon: <FileText size={20} /> },
    { label: "Leave", href: "/owner/leave", icon: <Palmtree size={20} /> },
    { label: "Payroll", href: "/owner/payroll", icon: <DollarSign size={20} /> },
    { label: "Sales", href: "/owner/sales", icon: <Receipt size={20} /> },
    { label: "Analytics", href: "/owner/analytics", icon: <BarChart3 size={20} /> },
    { label: "Audit Log", href: "/owner/audit", icon: <ScrollText size={20} /> },
];

const managerNav: NavItem[] = [
    { label: "Dashboard", href: "/manager/dashboard", icon: <LayoutDashboard size={20} /> },
    { label: "Team", href: "/manager/team", icon: <Users size={20} /> },
    { label: "Roster", href: "/manager/roster", icon: <CalendarDays size={20} /> },
    { label: "Checklists", href: "/manager/checklists", icon: <ClipboardList size={20} /> },
    { label: "Compliance", href: "/manager/compliance", icon: <ClipboardCheck size={20} /> },
    { label: "Visitor Log", href: "/manager/visitor-log", icon: <UserCheck size={20} /> },
    { label: "My Shifts", href: "/manager/shifts", icon: <CalendarCheck size={20} /> },
    { label: "Attendance", href: "/manager/attendance", icon: <Clock size={20} /> },
    { label: "Timesheets", href: "/manager/timesheets", icon: <FileText size={20} /> },
    { label: "Leave", href: "/manager/leave", icon: <Palmtree size={20} /> },
    { label: "Approvals", href: "/manager/approvals", icon: <ShieldCheck size={20} /> },
];

const employeeNav: NavItem[] = [
    { label: "Dashboard", href: "/employee/dashboard", icon: <LayoutDashboard size={20} /> },
    { label: "Attendance", href: "/employee/attendance", icon: <Clock size={20} /> },
    { label: "My Shifts", href: "/employee/shifts", icon: <CalendarCheck size={20} /> },
    { label: "Availability", href: "/employee/availability", icon: <CalendarDays size={20} /> },
    { label: "Visitor Log", href: "/employee/visitor-log", icon: <UserCheck size={20} /> },
    { label: "Timesheets", href: "/employee/timesheets", icon: <FileText size={20} /> },
    { label: "Leave", href: "/employee/leave", icon: <Palmtree size={20} /> },
];

const supervisorNav: NavItem[] = [
    { label: "Dashboard", href: "/supervisor/dashboard", icon: <LayoutDashboard size={20} /> },
    { label: "Roster", href: "/supervisor/roster", icon: <CalendarDays size={20} /> },
    { label: "Attendance", href: "/supervisor/attendance", icon: <Clock size={20} /> },
];

const navMap = {
    owner: ownerNav,
    manager: managerNav,
    supervisor: supervisorNav,
    employee: employeeNav,
};

export function Sidebar({ role, businessName = "AU Payroll", isCollapsed = false, onToggleCollapse }: SidebarProps) {
    const pathname = usePathname();
    const { user } = useAuth();

    // Pages pass `role` as a literal — role="owner" in 29 of them, role="manager"
    // in 19 — because until now the prefix and the role were the same thing. A
    // custom role reuses those same pages, so the prop is wrong for them by
    // construction. Deferring to the LIVE auth role here makes every existing
    // page work unmodified; the prop still decides for the four built-in roles,
    // so nothing about their nav changes.
    const items: NavItem[] =
        user?.role === "custom"
            ? buildCustomNav(user.permissions, user.role_slug)
            : navMap[role as keyof typeof navMap] ?? navMap.employee;

    return (
        <motion.aside
            initial={false}
            animate={{ width: isCollapsed ? 72 : 260 }}
            transition={{ duration: 0.2, ease: [0.4, 0, 0.2, 1] }}
            className="fixed left-0 top-0 z-40 flex h-screen flex-col border-r border-[hsl(var(--sidebar-muted))] bg-[hsl(var(--sidebar))] text-[hsl(var(--sidebar-foreground))] shadow-[1px_0_0_0_hsl(var(--sidebar-muted))]"
        >

            {/* Logo / Business Name */}
            <div className="flex h-16 items-center gap-3 border-b border-[hsl(var(--sidebar-muted))] px-4">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[hsl(var(--sidebar-accent))] text-white font-bold text-sm">
                    {(businessName || "A").charAt(0).toUpperCase()}
                </div>
                <AnimatePresence>
                    {!isCollapsed && (
                        <motion.span
                            initial={{ opacity: 0, width: 0 }}
                            animate={{ opacity: 1, width: "auto" }}
                            exit={{ opacity: 0, width: 0 }}
                            className="truncate text-sm font-semibold overflow-hidden whitespace-nowrap"
                        >
                            {businessName || "AU Payroll"}
                        </motion.span>
                    )}
                </AnimatePresence>
            </div>

            {/* Navigation Links */}
            <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
                {items.map((item) => {
                    const isActive = pathname === item.href || pathname?.startsWith(item.href + "/");
                    return (
                        <Link
                            key={item.label}
                            href={item.href}
                            className={cn(
                                "flex items-center gap-3.5 rounded-xl px-4 py-3 text-sm font-medium transition-all duration-150",
                                isActive
                                    ? "bg-[hsl(var(--sidebar-accent))] text-white shadow-md shadow-[hsl(var(--sidebar-accent))/20]"
                                    : "text-[hsl(var(--sidebar-foreground))]/60 hover:bg-[hsl(var(--sidebar-muted))] hover:text-[hsl(var(--sidebar-foreground))]"
                            )}

                            title={isCollapsed ? item.label : undefined}
                        >
                            <span className="shrink-0">{item.icon}</span>
                            <AnimatePresence>
                                {!isCollapsed && (
                                    <motion.span
                                        initial={{ opacity: 0, width: 0 }}
                                        animate={{ opacity: 1, width: "auto" }}
                                        exit={{ opacity: 0, width: 0 }}
                                        className="overflow-hidden whitespace-nowrap"
                                    >
                                        {item.label}
                                    </motion.span>
                                )}
                            </AnimatePresence>
                            {!isCollapsed && item.badge && (
                                <span className="ml-auto flex h-5 min-w-5 items-center justify-center rounded-full bg-[hsl(var(--danger))] px-1.5 text-[10px] font-bold text-white">
                                    {item.badge}
                                </span>
                            )}
                        </Link>
                    );
                })}
            </nav>

            {/* Bottom Section — Collapse Toggle only */}
            {onToggleCollapse && (
                <div className="border-t border-[hsl(var(--sidebar-muted))] p-3">
                    <button
                        onClick={onToggleCollapse}
                        className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm text-[hsl(var(--sidebar-foreground))]/70 hover:bg-[hsl(var(--sidebar-muted))] hover:text-[hsl(var(--sidebar-foreground))] transition-colors"
                    >
                        {isCollapsed ? <ChevronRight size={18} /> : <ChevronLeft size={18} />}
                        <AnimatePresence>
                            {!isCollapsed && (
                                <motion.span initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                                    Collapse
                                </motion.span>
                            )}
                        </AnimatePresence>
                    </button>
                </div>
            )}
        </motion.aside>
    );
}
