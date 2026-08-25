"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { cn } from "@/lib/utils";
import { useQueryClient } from "@tanstack/react-query";
import { motion, AnimatePresence } from "framer-motion";
import { LogOut, Menu, Search, X } from "lucide-react";

import { useNavEntries, useNavRole } from "./sidebar";
import { moduleIcon } from "./module-icons";
import { buildSearchIndex, isEntryActive, searchNav } from "@/lib/nav/groups";

interface MobileNavProps {
    role: "owner" | "manager" | "supervisor" | "employee" | "custom";
}

/** Bottom-bar capacity, excluding the "More" button itself. */
const PRIMARY_TAB_LIMIT = 4;

export function MobileNav({ role }: MobileNavProps) {
    const pathname = usePathname();
    const router = useRouter();
    const queryClient = useQueryClient();
    const [moreOpen, setMoreOpen] = useState(false);
    const [query, setQuery] = useState("");

    // Built from the SAME grouped entries the sidebar renders. The two lists
    // used to be independent literals, which is how a module hidden from the
    // sidebar could still end up linked from this drawer.
    //
    // Grouping also made the split honest: at five to seven entries the bottom
    // bar covers most of the nav, where fifteen flat modules never could.
    const entries = useNavEntries(role);
    const navRole = useNavRole(role);

    const primary = entries.slice(0, PRIMARY_TAB_LIMIT);
    const more = entries.slice(PRIMARY_TAB_LIMIT);

    const index = useMemo(() => buildSearchIndex(entries, navRole), [entries, navRole]);
    const results = useMemo(() => searchNav(index, query, 12), [index, query]);
    const isSearching = query.trim().length > 0;

    // Highlight More when the open page lives behind it — including a page whose
    // group is in `more`, not just an exact href match.
    const isMoreActive = more.some((navEntry) => isEntryActive(navEntry, pathname));

    const closeDrawer = () => {
        setMoreOpen(false);
        setQuery("");
    };

    const handleLogout = async () => {
        closeDrawer();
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
                    {primary.map((navEntry) => {
                        const isActive = isEntryActive(navEntry, pathname);
                        return (
                            <Link
                                key={navEntry.id}
                                href={navEntry.href}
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
                                    {moduleIcon(navEntry.icon)}
                                </span>
                                <span className="text-[10px] font-medium leading-none">
                                    {navEntry.label}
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
                                            return (
                                                <Link
                                                    key={navEntry.id}
                                                    href={navEntry.href}
                                                    onClick={closeDrawer}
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
                                                        {moduleIcon(navEntry.icon)}
                                                    </span>
                                                    {navEntry.label}
                                                </Link>
                                            );
                                        })
                                    )}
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
