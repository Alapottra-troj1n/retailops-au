"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { cn } from "@/lib/utils";
import { motion, AnimatePresence } from "framer-motion";
import { ChevronLeft, ChevronRight, Search, X } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { moduleIcon } from "./module-icons";
import {
    buildCustomNavEntries,
    buildSearchIndex,
    isEntryActive,
    navEntriesFor,
    searchNav,
    type NavEntry,
    type SearchItem,
} from "@/lib/nav/groups";

interface SidebarProps {
    role: "owner" | "manager" | "supervisor" | "employee" | "custom";
    businessName?: string;
    isCollapsed?: boolean;
    onToggleCollapse?: () => void;
}

/**
 * The nav entries for a user, grouped.
 *
 * Exported so mobile-nav.tsx and the tab strip build from exactly the same list
 * — two nav surfaces disagreeing about what a role can reach is how a "hidden"
 * module ends up linked from the drawer.
 *
 * Pages pass `role` as a literal — role="owner" in 29 of them, role="manager" in
 * 19 — because until custom roles existed the prefix and the role were the same
 * thing. A custom role reuses those same pages, so the prop is wrong for them by
 * construction; the LIVE auth role wins in that one case, which is what lets
 * every existing page work unmodified.
 */
export function useNavEntries(role: string): NavEntry[] {
    const { user } = useAuth();
    const isCustom = user?.role === "custom";
    const permissions = user?.permissions;
    const roleSlug = user?.role_slug;

    return useMemo(
        () => (isCustom ? buildCustomNavEntries(permissions, roleSlug) : navEntriesFor(role)),
        [isCustom, permissions, roleSlug, role]
    );
}

/** The role string the nav should be built for, after the custom-role override. */
export function useNavRole(role: string): string {
    const { user } = useAuth();
    return user?.role === "custom" ? "custom" : role;
}

export function Sidebar({ role, businessName = "AU Payroll", isCollapsed = false, onToggleCollapse }: SidebarProps) {
    const pathname = usePathname();
    const router = useRouter();

    const entries = useNavEntries(role);
    const navRole = useNavRole(role);

    const [query, setQuery] = useState("");
    const [highlighted, setHighlighted] = useState(0);
    const inputRef = useRef<HTMLInputElement>(null);

    const index = useMemo(() => buildSearchIndex(entries, navRole), [entries, navRole]);
    const results = useMemo(() => searchNav(index, query), [index, query]);
    const isSearching = query.trim().length > 0;

    // Derived, not stored: the result list shrinks as the user keeps typing, so
    // the stored index can point past the end. Clamping here rather than in an
    // effect keeps the render consistent with the results it is rendering —
    // an effect would paint one frame with an out-of-range highlight first.
    const activeIndex = highlighted < results.length ? highlighted : 0;

    // Collapsing unmounts the input but not its state, so without this a query
    // typed before collapsing would still be sitting there — with the nav
    // replaced by its stale results — the next time the sidebar is opened.
    // Adjusted during render (React's documented pattern for reacting to a prop
    // change) rather than in an effect, which would render the stale list once.
    const [wasCollapsed, setWasCollapsed] = useState(isCollapsed);
    if (isCollapsed !== wasCollapsed) {
        setWasCollapsed(isCollapsed);
        if (isCollapsed && query) {
            setQuery("");
            setHighlighted(0);
        }
    }

    // Ctrl/Cmd+K from anywhere. Expands the sidebar first when collapsed, since
    // there is no input to focus at 72px.
    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
                event.preventDefault();
                if (isCollapsed) onToggleCollapse?.();
                // Deferred: at 72px the input is still unmounted this tick.
                requestAnimationFrame(() => inputRef.current?.focus());
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [isCollapsed, onToggleCollapse]);

    const clearSearch = () => {
        setQuery("");
        setHighlighted(0);
    };

    const openResult = (item: SearchItem) => {
        clearSearch();
        inputRef.current?.blur();
        router.push(item.href);
    };

    const onSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
        if (event.key === "Escape") {
            event.preventDefault();
            if (isSearching) clearSearch();
            else inputRef.current?.blur();
            return;
        }
        if (!results.length) return;

        if (event.key === "ArrowDown") {
            event.preventDefault();
            setHighlighted((activeIndex + 1) % results.length);
        } else if (event.key === "ArrowUp") {
            event.preventDefault();
            setHighlighted((activeIndex - 1 + results.length) % results.length);
        } else if (event.key === "Enter") {
            event.preventDefault();
            openResult(results[activeIndex]);
        }
    };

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

            {/*
              Module search.

              Grouping put eleven modules one level down — there is no top-level
              link to Leave, Compliance or Sales any more — so this is the direct
              route to anything, including the sub-pages that were always buried.
              Collapsed, it degrades to a button that expands and focuses, since
              an input cannot fit in 72px.
            */}
            <div className="px-3 pt-3">
                {isCollapsed ? (
                    <button
                        onClick={() => {
                            onToggleCollapse?.();
                            requestAnimationFrame(() => inputRef.current?.focus());
                        }}
                        title="Search modules (Ctrl+K)"
                        aria-label="Search modules"
                        className="flex w-full items-center justify-center rounded-xl py-2.5 text-[hsl(var(--sidebar-foreground))]/60 hover:bg-[hsl(var(--sidebar-muted))] hover:text-[hsl(var(--sidebar-foreground))] transition-colors"
                    >
                        <Search size={20} />
                    </button>
                ) : (
                    <div className="relative">
                        <Search
                            size={16}
                            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[hsl(var(--sidebar-foreground))]/40"
                        />
                        <input
                            ref={inputRef}
                            type="text"
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                            onKeyDown={onSearchKeyDown}
                            placeholder="Search modules..."
                            aria-label="Search modules"
                            className="w-full rounded-xl border border-[hsl(var(--sidebar-muted))] bg-[hsl(var(--sidebar-muted))]/40 py-2 pl-9 pr-8 text-sm text-[hsl(var(--sidebar-foreground))] placeholder:text-[hsl(var(--sidebar-foreground))]/40 outline-none transition-colors focus:border-[hsl(var(--sidebar-accent))] focus:bg-[hsl(var(--sidebar-muted))]"
                        />
                        {isSearching && (
                            <button
                                onClick={clearSearch}
                                aria-label="Clear search"
                                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 text-[hsl(var(--sidebar-foreground))]/40 hover:text-[hsl(var(--sidebar-foreground))] transition-colors"
                            >
                                <X size={14} />
                            </button>
                        )}
                    </div>
                )}
            </div>

            {/* Navigation — replaced in place by results while searching, so the
                list does not jump and no overlay covers the page. */}
            <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
                {isSearching && !isCollapsed ? (
                    results.length === 0 ? (
                        <p className="px-4 py-3 text-sm text-[hsl(var(--sidebar-foreground))]/50">
                            No modules match &ldquo;{query.trim()}&rdquo;
                        </p>
                    ) : (
                        results.map((item, i) => (
                            <button
                                key={`${item.href}-${item.label}`}
                                onClick={() => openResult(item)}
                                onMouseEnter={() => setHighlighted(i)}
                                className={cn(
                                    "flex w-full flex-col items-start rounded-xl px-4 py-2.5 text-left transition-colors",
                                    i === activeIndex
                                        ? "bg-[hsl(var(--sidebar-accent))] text-white"
                                        : "text-[hsl(var(--sidebar-foreground))]/70 hover:bg-[hsl(var(--sidebar-muted))]"
                                )}
                            >
                                <span className="text-sm font-medium">{item.label}</span>
                                {item.group !== item.label && (
                                    <span
                                        className={cn(
                                            "text-[11px]",
                                            i === activeIndex
                                                ? "text-white/70"
                                                : "text-[hsl(var(--sidebar-foreground))]/40"
                                        )}
                                    >
                                        {item.group}
                                    </span>
                                )}
                            </button>
                        ))
                    )
                ) : (
                    entries.map((navEntry) => {
                        const isActive = isEntryActive(navEntry, pathname);
                        return (
                            <Link
                                key={navEntry.id}
                                href={navEntry.href}
                                className={cn(
                                    "flex items-center gap-3.5 rounded-xl px-4 py-3 text-sm font-medium transition-all duration-150",
                                    isActive
                                        ? "bg-[hsl(var(--sidebar-accent))] text-white shadow-md shadow-[hsl(var(--sidebar-accent))/20]"
                                        : "text-[hsl(var(--sidebar-foreground))]/60 hover:bg-[hsl(var(--sidebar-muted))] hover:text-[hsl(var(--sidebar-foreground))]"
                                )}
                                title={isCollapsed ? navEntry.label : undefined}
                            >
                                <span className="shrink-0">{moduleIcon(navEntry.icon)}</span>
                                <AnimatePresence>
                                    {!isCollapsed && (
                                        <motion.span
                                            initial={{ opacity: 0, width: 0 }}
                                            animate={{ opacity: 1, width: "auto" }}
                                            exit={{ opacity: 0, width: 0 }}
                                            className="overflow-hidden whitespace-nowrap"
                                        >
                                            {navEntry.label}
                                        </motion.span>
                                    )}
                                </AnimatePresence>
                            </Link>
                        );
                    })
                )}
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
