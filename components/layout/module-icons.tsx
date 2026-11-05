"use client";

import React from "react";
import {
    LayoutDashboard,
    Users,
    CalendarDays,
    CalendarRange,
    CalendarCheck,
    CalendarClock,
    Clock,
    Fingerprint,
    FileText,
    Umbrella,
    DollarSign,
    BarChart3,
    ScrollText,
    Receipt,
    ShieldCheck,
    CheckCheck,
    ClipboardList,
    ClipboardCheck,
    Megaphone,
    Package,
    BookOpen,
    ShoppingCart,
    UserCheck,
    Settings,
    Gauge,
    ClockCheck,
    Files,
    CalendarOff,
    GraduationCap,
    School,
} from "lucide-react";

/**
 * Resolves the `icon` NAME carried by a ModuleDef (lib/permissions/modules.ts)
 * or a NavEntry (lib/nav/groups.ts) to a component.
 *
 * Both registries store a name rather than JSX so they stay importable by the
 * edge middleware and by any non-React caller. This map is the one place that
 * turns a name back into something renderable — it lives outside sidebar.tsx so
 * the sidebar, the tab strip and the mobile nav cannot drift on what an icon
 * means.
 */
export const MODULE_ICONS: Record<string, React.ReactNode> = {
    LayoutDashboard: <LayoutDashboard size={20} />,
    Users: <Users size={20} />,
    CalendarDays: <CalendarDays size={20} />,
    CalendarRange: <CalendarRange size={20} />,
    CalendarCheck: <CalendarCheck size={20} />,
    CalendarClock: <CalendarClock size={20} />,
    Clock: <Clock size={20} />,
    Fingerprint: <Fingerprint size={20} />,
    FileText: <FileText size={20} />,
    Umbrella: <Umbrella size={20} />,
    Palmtree: <Umbrella size={20} />,
    DollarSign: <DollarSign size={20} />,
    BarChart3: <BarChart3 size={20} />,
    ScrollText: <ScrollText size={20} />,
    Receipt: <Receipt size={20} />,
    ShieldCheck: <ShieldCheck size={20} />,
    CheckCheck: <CheckCheck size={20} />,
    ClipboardList: <ClipboardList size={20} />,
    ClipboardCheck: <ClipboardCheck size={20} />,
    Megaphone: <Megaphone size={20} />,
    Package: <Package size={20} />,
    BookOpen: <BookOpen size={20} />,
    ShoppingCart: <ShoppingCart size={20} />,
    UserCheck: <UserCheck size={20} />,
    Settings: <Settings size={20} />,
    GraduationCap: <GraduationCap size={20} />,
    // Team views of a module Staff also reach personally — see TEAM_ICONS in
    // lib/nav/groups.ts. Distinct from the personal page's glyph, because the
    // collapsed sidebar shows nothing but the icon.
    Gauge: <Gauge size={20} />,
    ClockCheck: <ClockCheck size={20} />,
    Files: <Files size={20} />,
    CalendarOff: <CalendarOff size={20} />,
    School: <School size={20} />,
};

/** Falls back to the dashboard glyph so an unmapped name never renders a hole. */
export function moduleIcon(name: string): React.ReactNode {
    return MODULE_ICONS[name] ?? <LayoutDashboard size={20} />;
}
