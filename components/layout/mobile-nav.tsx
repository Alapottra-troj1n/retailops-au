"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { useQueryClient } from "@tanstack/react-query";
import { motion, AnimatePresence } from "framer-motion";
import { Eye, LogOut, Menu, Search, X } from "lucide-react";

import { useAuth } from "@/hooks/use-auth";
import { useExitImpersonation } from "@/hooks/use-exit-impersonation";
import { useNavEntries, useNavRole } from "./sidebar";
import { moduleIcon } from "./module-icons";
import {
    buildSearchIndex,
    isEntryActive,
    isGroup,
    isMemberActive,
    memberId,
    mobileBarItems,
    searchNav,
    visibleChildren,
} from "@/lib/nav/groups";
import { releasePushSubscription } from "@/components/push-notification-manager";
import { badgeLabel, usePendingSalesApprovals } from "@/components/sales/use-pending-sales-approvals";

interface MobileNavProps {
    role: "owner" | "manager" | "supervisor" | "employee" | "custom";
}

/** Bottom-bar capacity, excluding the "More" button itself. */
const PRIMARY_TAB_LIMIT = 4;

export function MobileNav({ role }: MobileNavProps) {
    const pathname = usePathname();
    const queryClient = useQueryClient();
    const { user } = useAuth();
    const { exitImpersonation, isExiting } = useExitImpersonation();
    const [moreOpen, setMoreOpen] = useState(false);
    const [query, setQuery] = useState("");

    const isImpersonating = !!user?.is_impersonating;

    // Built from the SAME entries the sidebar renders. The two lists used to be
    // independent literals, which is how a module hidden from the sidebar could
    // still end up linked from this drawer.
    const entries = useNavEntries(role);
    const navRole = useNavRole(role);

    // Sales entries waiting for the owner: a dot on the tab, a count in the drawer.
    const pendingSales = usePendingSalesApprovals(role);
    const badgeFor = (key: string) => (key === "sales" ? pendingSales : 0);

    /**
     * The bottom bar takes individual MODULES, not groups.
     *
     * A group in a four-slot bar is a dead end: tapping it either guesses which
     * child you meant or opens something else to choose from, and both are worse
     * than the direct link a bar like this exists to give. The drawer below
     * still groups, because there the nesting is what keeps a long list
     * readable.
     */
    //
    // Which four is decided per role in lib/nav/groups (MOBILE_BAR_KEYS), with
    // the flat list filling in behind — a manager gets My Shifts here instead of
    // Task Management.
    const primary = useMemo(
        // The owner's and employee's bars hold five; everyone else four.
        () => mobileBarItems(
            entries,
            navRole,
            navRole === "owner" || navRole === "employee" ? 5 : PRIMARY_TAB_LIMIT
        ),
        [entries, navRole]
    );

    // Something waiting that the bar itself does not show: mark More.
    const moreHasBadge = pendingSales > 0 && !primary.some((item) => item.key === "sales");

    /** The drawer is the full map, grouped — not the leftovers from the bar. */
    const more = entries;

    const index = useMemo(() => buildSearchIndex(entries, navRole), [entries, navRole]);
    const results = useMemo(() => searchNav(index, query, 12), [index, query]);
    const isSearching = query.trim().length > 0;

    // Highlight More only for a page you cannot already reach from the bar —
    // the drawer holds everything, so "is it in the drawer" is always true and
    // would leave More permanently lit.
    const isMoreActive =
        !primary.some((item) => isMemberActive(item, pathname)) &&
        entries.some((navEntry) => isEntryActive(navEntry, pathname));

    const closeDrawer = () => {
        setMoreOpen(false);
        setQuery("");
    };

    const handleLogout = async () => {
        closeDrawer();
        try {
            // Stop this device getting the leaving person's pushes.
            await releasePushSubscription();
            await fetch("/api/auth/logout", { method: "POST" });
            queryClient.clear();
            // A full load, not router.push: the router remembers signed-in
            // redirects (e.g. "/" → dashboard) that would replay after logout.
            window.location.assign("/login");
        } catch {
            queryClient.clear();
            // A full load, not router.push: the router remembers signed-in
            // redirects (e.g. "/" → dashboard) that would replay after logout.
            window.location.assign("/login");
        }
    };

    const handleExitImpersonation = async () => {
        closeDrawer();
        await exitImpersonation();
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
              The top padding is deliberately generous: with pt-1 the icons sat
              hard against the border and the bar read as cramped. The page
              keeps pb-28 under it (dashboard-layout.tsx), which still clears
              this height with room to spare.
            */}
            <nav className="fixed inset-x-0 bottom-0 z-50 lg:hidden">
                <div
                    className="flex items-center justify-around border-t border-[hsl(var(--border))] bg-[hsl(var(--card))]/95 px-1 pt-3 backdrop-blur-lg"
                    style={{ paddingBottom: "max(0.25rem, env(safe-area-inset-bottom))" }}
                >
                    {/* Primary nav items */}
                    {primary.map((item) => {
                        const isActive = isMemberActive(item, pathname);
                        return (
                            <Link
                                key={item.href}
                                href={item.href}
                                className={cn(
                                    // flex-1 so the tabs divide the full width evenly
                                    // now that the bar spans the screen.
                                    "flex flex-1 flex-col items-center justify-center gap-1 min-h-12 py-2 px-1 rounded-xl transition-all duration-200",
                                    isActive
                                        ? "text-[hsl(var(--brand))]"
                                        : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                                )}
                            >
                                <span
                                    className={cn(
                                        "relative transition-transform duration-200",
                                        isActive && "scale-110 text-[hsl(var(--brand))]"
                                    )}
                                >
                                    {moduleIcon(item.icon)}
                                    {badgeFor(item.key) > 0 && <NavDot count={badgeFor(item.key)} />}
                                </span>
                                <span className={cn(
                                    "w-full truncate px-0.5 text-center text-[10px] leading-none",
                                    isActive ? "font-bold text-[hsl(var(--brand))]" : "font-medium"
                                )}>
                                    {MOBILE_SHORT_LABELS[item.key] ?? item.label}
                                </span>
                            </Link>
                        );
                    })}

                    {/* More button */}
                    <button
                        onClick={() => setMoreOpen(true)}
                        className={cn(
                            "flex flex-1 flex-col items-center justify-center gap-1 min-h-12 py-2 px-1 rounded-xl transition-all duration-200",
                            isMoreActive || moreOpen
                                ? "text-[hsl(var(--brand))]"
                                : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                        )}
                    >
                        <span className={cn("relative transition-transform duration-200", (moreOpen || isMoreActive) && "scale-110 text-[hsl(var(--brand))]")}>
                            <Menu size={20} />
                            {moreHasBadge && <NavDot count={pendingSales} />}
                        </span>
                        <span className={cn(
                            "text-[10px] leading-none",
                            isMoreActive || moreOpen ? "font-bold text-[hsl(var(--brand))]" : "font-medium"
                        )}>More</span>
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
                            onClick={closeDrawer}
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
                                    onClick={closeDrawer}
                                    className="p-2 rounded-xl text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--muted))] transition-colors"
                                >
                                    <X size={18} />
                                </button>
                            </div>

                            {/* Search — the drawer is where the overflow modules
                                live, so it is also where searching for one pays
                                off most. Matches the sidebar's index exactly. */}
                            <div className="px-4 pt-3">
                                <div className="relative">
                                    <Search
                                        size={16}
                                        className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[hsl(var(--muted-foreground))]"
                                    />
                                    <input
                                        type="text"
                                        value={query}
                                        onChange={(e) => setQuery(e.target.value)}
                                        placeholder="Search modules..."
                                        aria-label="Search modules"
                                        className="w-full rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--muted))]/40 py-2.5 pl-9 pr-3 text-sm text-[hsl(var(--foreground))] placeholder:text-[hsl(var(--muted-foreground))] outline-none focus:border-[hsl(var(--brand))]"
                                    />
                                </div>
                            </div>

                            {/* Results while searching, the overflow groups otherwise */}
                            <div className="px-2 py-2 max-h-[45vh] overflow-y-auto">
                                <div className="flex flex-col">
                                    {isSearching ? (
                                        results.length === 0 ? (
                                            <p className="px-4 py-4 text-sm text-[hsl(var(--muted-foreground))]">
                                                No modules match &ldquo;{query.trim()}&rdquo;
                                            </p>
                                        ) : (
                                            results.map((item) => (
                                                <Link
                                                    key={`${item.href}-${item.label}`}
                                                    href={item.href}
                                                    onClick={closeDrawer}
                                                    className="flex flex-col px-4 py-3 text-sm transition-colors hover:text-[hsl(var(--brand))]"
                                                >
                                                    <span className="font-medium text-[hsl(var(--foreground))]">
                                                        {item.label}
                                                    </span>
                                                    {item.group !== item.label && (
                                                        <span className="text-[11px] text-[hsl(var(--muted-foreground))]">
                                                            {item.group}
                                                        </span>
                                                    )}
                                                </Link>
                                            ))
                                        )
                                    ) : (
                                        more.map((navEntry) => {
                                            const isActive = isEntryActive(navEntry, pathname);
                                            const children = isGroup(navEntry) ? visibleChildren(navEntry) : [];

                                            // A group reads as a heading with its
                                            // modules listed under it. No expand
                                            // toggle here: the drawer is already a
                                            // deliberate detour, and burying a
                                            // second level inside it would be one
                                            // tap too many.
                                            if (children.length > 0) {
                                                return (
                                                    <div key={navEntry.id} className="py-1">
                                                        <div className="flex items-center gap-4 px-4 pb-1 pt-2 text-[11px] font-bold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                                                            <span className="shrink-0">{moduleIcon(navEntry.icon)}</span>
                                                            {navEntry.label}
                                                        </div>
                                                        {children.map((child) => {
                                                            const childActive = isMemberActive(child, pathname);
                                                            return (
                                                                <Link
                                                                    key={memberId(child)}
                                                                    href={child.href}
                                                                    onClick={closeDrawer}
                                                                    className={cn(
                                                                        "flex items-center gap-2 py-3 pl-14 pr-4 text-sm transition-colors",
                                                                        childActive
                                                                            ? "font-bold text-[hsl(var(--brand))]"
                                                                            : "font-normal text-[hsl(var(--foreground))] hover:text-[hsl(var(--brand))]"
                                                                    )}
                                                                >
                                                                    <span className="flex-1">{child.label}</span>
                                                                    <NavCount count={badgeFor(child.key)} />
                                                                </Link>
                                                            );
                                                        })}
                                                    </div>
                                                );
                                            }

                                            return (
                                                <Link
                                                    key={navEntry.id}
                                                    href={navEntry.href}
                                                    onClick={closeDrawer}
                                                    className={cn(
                                                        "flex items-center gap-4 px-4 py-3.5 text-sm transition-colors",
                                                        isActive
                                                            ? "font-bold text-[hsl(var(--brand))]"
                                                            : "font-normal text-[hsl(var(--foreground))] hover:text-[hsl(var(--brand))]"
                                                    )}
                                                >
                                                    <span className={cn(
                                                        "shrink-0",
                                                        isActive
                                                            ? "text-[hsl(var(--brand))]"
                                                            : "text-[hsl(var(--muted-foreground))]"
                                                    )}>
                                                        {moduleIcon(navEntry.icon)}
                                                    </span>
                                                    <span className="flex-1">{navEntry.label}</span>
                                                    <NavCount count={navEntry.members.reduce((n, m) => n + badgeFor(m.key), 0)} />
                                                </Link>
                                            );
                                        })
                                    )}
                                </div>
                            </div>

                            {/* Sign out — or, while impersonating, the way back
                                out of it. Not both: signing out here would end
                                the OWNER's session in order to leave a session
                                that is not theirs. Mirrors the profile menu in
                                topnav.tsx. */}
                            <div className="px-4 pb-8 pt-2 border-t border-[hsl(var(--border))]">
                                {isImpersonating ? (
                                    <button
                                        onClick={handleExitImpersonation}
                                        disabled={isExiting}
                                        className="flex w-full items-center gap-4 px-4 py-3.5 text-sm font-semibold text-amber-600 transition-colors hover:text-amber-700 disabled:cursor-not-allowed disabled:opacity-60 dark:text-amber-400"
                                    >
                                        {isExiting ? (
                                            <span className="size-4.5 w-4.5 shrink-0 animate-spin rounded-full border-2 border-amber-500/40 border-t-amber-500" />
                                        ) : (
                                            <Eye size={18} />
                                        )}
                                        {isExiting ? "Exiting…" : "Exit Impersonation"}
                                    </button>
                                ) : (
                                    <button
                                        onClick={handleLogout}
                                        className="flex w-full items-center gap-4 px-4 py-3.5 text-sm font-semibold text-red-500 hover:text-red-600 transition-colors"
                                    >
                                        <LogOut size={18} />
                                        Sign Out
                                    </button>
                                )}
                            </div>
                        </motion.div>
                    </>
                )}
            </AnimatePresence>
        </>
    );
}

/** A count pill beside a drawer row. */
function NavCount({ count }: { count: number }) {
    if (count <= 0) return null;
    return (
        <span
            className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-[hsl(var(--brand))] px-1.5 text-[11px] font-bold tabular-nums leading-none text-white"
            aria-label={`${count} waiting for approval`}
        >
            {badgeLabel(count)}
        </span>
    );
}

/** A dot on a bottom-bar icon. */
function NavDot({ count }: { count: number }) {
    return (
        <span
            className="absolute -right-1.5 -top-1 h-2.5 w-2.5 rounded-full bg-[hsl(var(--brand))] ring-2 ring-[hsl(var(--card))]"
            aria-label={`${count} waiting for approval`}
        />
    );
}

/** Shorter names for the bottom bar only, where a tab is a fifth of a phone wide. */
const MOBILE_SHORT_LABELS: Partial<Record<string, string>> = {
    checklists: "Tasks",
};

