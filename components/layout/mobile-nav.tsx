"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { cn } from "@/lib/utils";
import { useAuth } from "@/hooks/use-auth";
import { useQueryClient } from "@tanstack/react-query";
import { motion, AnimatePresence } from "framer-motion";
import {
    LayoutDashboard,
    CalendarDays,
    CalendarCheck,
    Clock,
    FileText,
    Users,
    DollarSign,
    BarChart3,
    ScrollText,
    Receipt,
    ShieldCheck,
    Palmtree,
    LogOut,
    Menu,
    X,
    ClipboardList,
    Package,
    ClipboardCheck,
    UserCheck,
} from "lucide-react";

import { buildCustomNav } from "./sidebar";

interface MobileNavProps {
    role: "owner" | "manager" | "supervisor" | "employee" | "custom";
}

/** Bottom-bar capacity, excluding the "More" button itself. */
const PRIMARY_TAB_LIMIT = 4;

// Primary bottom-bar tabs (max 4, excluding "More")
const primaryNav = {
    owner: [
        { label: "Home", href: "/owner/dashboard", icon: <LayoutDashboard size={20} /> },
        { label: "Team", href: "/owner/employees", icon: <Users size={20} /> },
        { label: "Roster", href: "/owner/roster", icon: <CalendarDays size={20} /> },
    ],
    manager: [
        { label: "Home", href: "/manager/dashboard", icon: <LayoutDashboard size={20} /> },
        { label: "Team", href: "/manager/team", icon: <Users size={20} /> },
        { label: "Roster", href: "/manager/roster", icon: <CalendarDays size={20} /> },
        { label: "Shifts", href: "/manager/shifts", icon: <CalendarCheck size={20} /> },
    ],
    supervisor: [
        { label: "Home", href: "/supervisor/dashboard", icon: <LayoutDashboard size={20} /> },
        { label: "Roster", href: "/supervisor/roster", icon: <CalendarDays size={20} /> },
        { label: "Attendance", href: "/supervisor/attendance", icon: <Clock size={20} /> },
    ],
    employee: [
        { label: "Home", href: "/employee/dashboard", icon: <LayoutDashboard size={20} /> },
        { label: "Shifts", href: "/employee/shifts", icon: <CalendarCheck size={20} /> },
        { label: "Availability", href: "/employee/availability", icon: <CalendarDays size={20} /> },
        { label: "Timesheets", href: "/employee/timesheets", icon: <FileText size={20} /> },
        { label: "Leave", href: "/employee/leave", icon: <Palmtree size={20} /> },
    ],
};

/**
 * Secondary routes that appear in the "More" drawer.
 *
 * Icons are distinct within each list — see the note in sidebar.tsx. Settings
 * is intentionally absent; it lives in the profile dropdown (topnav.tsx).
 */
const moreNav = {
    owner: [
        { label: "Payroll", href: "/owner/payroll", icon: <DollarSign size={20} /> },
        { label: "Checklists", href: "/owner/checklists", icon: <ClipboardList size={20} /> },
        { label: "Compliance", href: "/owner/compliance", icon: <ClipboardCheck size={20} /> },
        { label: "Visitor Log", href: "/owner/visitor-log", icon: <UserCheck size={20} /> },
        { label: "Order Guide", href: "/owner/order-guide", icon: <Package size={20} /> },
        { label: "Attendance", href: "/owner/attendance", icon: <Clock size={20} /> },
        { label: "Timesheets", href: "/owner/timesheets", icon: <FileText size={20} /> },
        { label: "Leave", href: "/owner/leave", icon: <Palmtree size={20} /> },
        { label: "Approvals", href: "/owner/approvals", icon: <ShieldCheck size={20} /> },
        { label: "Sales", href: "/owner/sales", icon: <Receipt size={20} /> },
        { label: "Analytics", href: "/owner/analytics", icon: <BarChart3 size={20} /> },
        { label: "Audit Log", href: "/owner/audit", icon: <ScrollText size={20} /> },
    ],
    manager: [
        { label: "Checklists", href: "/manager/checklists", icon: <ClipboardList size={20} /> },
        { label: "Compliance", href: "/manager/compliance", icon: <ClipboardCheck size={20} /> },
        { label: "Visitor Log", href: "/manager/visitor-log", icon: <UserCheck size={20} /> },
        { label: "Attendance", href: "/manager/attendance", icon: <Clock size={20} /> },
        { label: "Timesheets", href: "/manager/timesheets", icon: <FileText size={20} /> },
        { label: "Leave", href: "/manager/leave", icon: <Palmtree size={20} /> },
        { label: "Approvals", href: "/manager/approvals", icon: <ShieldCheck size={20} /> },
    ],
    supervisor: [],
    employee: [
        { label: "Attendance", href: "/employee/attendance", icon: <Clock size={20} /> },
        { label: "Visitor Log", href: "/employee/visitor-log", icon: <UserCheck size={20} /> },
    ],
};

export function MobileNav({ role }: MobileNavProps) {
    const pathname = usePathname();
    const router = useRouter();
    const queryClient = useQueryClient();
    const { user } = useAuth();
    const [moreOpen, setMoreOpen] = useState(false);

    // Same reasoning as sidebar.tsx: pages pass `role` as a literal, so for a
    // custom role the prop is wrong by construction and the live auth role wins.
    // Built from buildCustomNav() — the SAME list the sidebar uses — because two
    // nav components disagreeing is how a module hidden from the sidebar ends up
    // still linked from the drawer.
    const isCustom = user?.role === "custom";
    const customNav = isCustom ? buildCustomNav(user?.permissions, user?.role_slug) : [];

    const primary = isCustom
        ? customNav.slice(0, PRIMARY_TAB_LIMIT)
        : primaryNav[role as keyof typeof primaryNav] || primaryNav.employee;
    const more = isCustom
        ? customNav.slice(PRIMARY_TAB_LIMIT)
        : moreNav[role as keyof typeof moreNav] || moreNav.employee;

    // Check if current page is in the "more" section to highlight the More button
    const isMoreActive = more.some(
        (item) => pathname === item.href || pathname?.startsWith(item.href + "/")
    );

    const handleLogout = async () => {
        setMoreOpen(false);
        try {
            await fetch("/api/auth/logout", { method: "POST" });
            queryClient.clear();
            router.push("/login");
        } catch {
            queryClient.clear();
            router.push("/login");
        }
    };

    return (
        <>
            {/*
              Bottom App Bar — docked, not floating.

              This used to be an inset pill (`bottom-4`, `max-w-sm`, centred).
              Docking it edge to edge gives the tabs the full width to sit in,
              removes the strip of page that showed underneath it, and puts the
              targets against the screen edge where a thumb already rests.
              The safe-area inset keeps the row clear of the iOS home indicator.
            */}
            <nav className="fixed inset-x-0 bottom-0 z-50 lg:hidden">
                <div
                    className="flex items-center justify-around border-t border-[hsl(var(--border))] bg-[hsl(var(--card))]/95 px-1 pt-1 backdrop-blur-lg"
                    style={{ paddingBottom: "max(0.25rem, env(safe-area-inset-bottom))" }}
                >
                    {/* Primary nav items */}
                    {primary.map((item) => {
                        const isActive =
                            pathname === item.href || pathname?.startsWith(item.href + "/");
                        return (
                            <Link
                                key={item.label}
                                href={item.href}
                                className={cn(
                                    // flex-1 so the tabs divide the full width evenly
                                    // now that the bar spans the screen.
                                    "flex flex-1 flex-col items-center justify-center gap-1 min-h-11 py-1.5 px-1 rounded-xl transition-all duration-200",
                                    isActive
                                        ? "text-[hsl(var(--brand))] bg-[hsl(var(--brand-light))]/50 font-medium"
                                        : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                                )}
                            >
                                <span
                                    className={cn(
                                        "transition-transform duration-200",
                                        isActive && "scale-110"
                                    )}
                                >
                                    {item.icon}
                                </span>
                                <span className="text-[10px] font-medium leading-none">
                                    {item.label}
                                </span>
                            </Link>
                        );
                    })}

                    {/* More button */}
                    <button
                        onClick={() => setMoreOpen(true)}
                        className={cn(
                            "flex flex-1 flex-col items-center justify-center gap-1 min-h-11 py-1.5 px-1 rounded-xl transition-all duration-200",
                            isMoreActive || moreOpen
                                ? "text-[hsl(var(--brand))] bg-[hsl(var(--brand-light))]/50 font-medium"
                                : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                        )}
                    >
                        <span className={cn("transition-transform duration-200", moreOpen && "scale-110")}>
                            <Menu size={20} />
                        </span>
                        <span className="text-[10px] font-medium leading-none">More</span>
                    </button>
                </div>
            </nav>

            {/* More Drawer */}
            <AnimatePresence>
                {moreOpen && (
                    <>
                        {/* Backdrop */}
                        <motion.div
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            transition={{ duration: 0.2 }}
                            className="fixed inset-0 z-60 bg-black/50 backdrop-blur-sm lg:hidden"
                            onClick={() => setMoreOpen(false)}
                        />

                        {/* Drawer panel */}
                        <motion.div
                            initial={{ y: "100%" }}
                            animate={{ y: 0 }}
                            exit={{ y: "100%" }}
                            transition={{ duration: 0.28, ease: [0.4, 0, 0.2, 1] }}
                            className="fixed bottom-0 left-0 right-0 z-61 lg:hidden rounded-t-3xl bg-[hsl(var(--card))] border-t border-[hsl(var(--border))] shadow-2xl overflow-hidden"
                        >
                            {/* Handle bar */}
                            <div className="flex justify-center pt-3 pb-1">
                                <div className="w-10 h-1 rounded-full bg-[hsl(var(--muted-foreground))]/30" />
                            </div>

                            {/* Header */}
                            <div className="flex items-center justify-between px-5 py-4 border-b border-[hsl(var(--border))]">
                                <h3 className="text-sm font-bold text-[hsl(var(--foreground))] uppercase tracking-wider">
                                    More Options
                                </h3>
                                <button
                                    onClick={() => setMoreOpen(false)}
                                    className="p-2 rounded-xl text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--muted))] transition-colors"
                                >
                                    <X size={18} />
                                </button>
                            </div>

                            {/* More nav links */}
                            <div className="px-2 py-2 max-h-[55vh] overflow-y-auto">
                                <div className="flex flex-col">
                                    {more.map((item) => {
                                        const isActive =
                                            pathname === item.href ||
                                            (item.href !== "/profile" &&
                                                pathname?.startsWith(item.href + "/"));
                                        return (
                                            <Link
                                                key={item.label}
                                                href={item.href}
                                                onClick={() => setMoreOpen(false)}
                                                className={cn(
                                                    "flex items-center gap-4 px-4 py-3.5 text-sm font-medium transition-colors",
                                                    isActive
                                                        ? "text-[hsl(var(--brand))]"
                                                        : "text-[hsl(var(--foreground))] hover:text-[hsl(var(--brand))]"
                                                )}
                                            >
                                                <span className={cn(
                                                    "shrink-0",
                                                    isActive
                                                        ? "text-[hsl(var(--brand))]"
                                                        : "text-[hsl(var(--muted-foreground))]"
                                                )}>
                                                    {item.icon}
                                                </span>
                                                {item.label}
                                            </Link>
                                        );
                                    })}
                                </div>
                            </div>

                            {/* Sign out */}
                            <div className="px-4 pb-8 pt-2 border-t border-[hsl(var(--border))]">
                                <button
                                    onClick={handleLogout}
                                    className="flex w-full items-center gap-4 px-4 py-3.5 text-sm font-semibold text-red-500 hover:text-red-600 transition-colors"
                                >
                                    <LogOut size={18} />
                                    Sign Out
                                </button>
                            </div>
                        </motion.div>
                    </>
                )}
            </AnimatePresence>
        </>
    );
}
