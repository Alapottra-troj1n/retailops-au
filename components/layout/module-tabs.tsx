"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { useNavEntries } from "./sidebar";
import { findEntryForPath, isMemberActive, visibleTabs } from "@/lib/nav/groups";

interface ModuleTabsProps {
    role: "owner" | "manager" | "supervisor" | "employee" | "custom";
}

/**
 * The second level of navigation: the modules that share the current sidebar
 * group.
 *
 * Every tab is a plain Link to a REAL route — there is no client tab state and
 * nothing to sync to the URL, because each tab already is a URL. That is the
 * whole reason grouping cost no page rewrites: /owner/leave is still
 * /owner/leave, it just renders this strip above itself now.
 *
 * Rendered as chrome directly under the top nav rather than inside <main>, and
 * that placement is load-bearing. Inside main it sat below the page-title block,
 * whose height changes with whether a page passes `actions` — so the strip
 * jumped vertically as you moved between tabs, and re-ran main's fade-in each
 * time. Out here its position cannot depend on what the page renders.
 *
 * Renders nothing when the current group has fewer than two visible tabs (or no
 * group at all, e.g. /profile), so ungrouped pages look untouched.
 */
export function ModuleTabs({ role }: ModuleTabsProps) {
    const pathname = usePathname();
    const entries = useNavEntries(role);

    const group = findEntryForPath(entries, pathname);
    if (!group) return null;

    const tabs = visibleTabs(group);
    if (tabs.length < 2) return null;

    return (
        <div className="shrink-0 border-b border-[hsl(var(--border))] bg-[hsl(var(--background))] px-4 lg:px-6">
            {/*
              Scrolls rather than wraps — four tabs plus a long label overflows a
              narrow viewport, and a wrapped second row would change the header's
              height between tabs, which is the shift this placement exists to
              avoid. `no-scrollbar` (app/globals.css) keeps the overflow without
              painting a scrollbar across the tabs.
            */}
            <nav
                className="no-scrollbar flex gap-1 overflow-x-auto"
                aria-label={`${group.label} sections`}
            >
                {tabs.map((member) => {
                    const isActive = isMemberActive(member, pathname);
                    return (
                        <Link
                            key={member.key}
                            href={member.href}
                            aria-current={isActive ? "page" : undefined}
                            className={cn(
                                "relative whitespace-nowrap px-3 py-3 text-sm font-medium transition-colors",
                                isActive
                                    ? "text-[hsl(var(--brand))]"
                                    : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                            )}
                        >
                            {member.label}
                            {isActive && (
                                <span className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-[hsl(var(--brand))]" />
                            )}
                        </Link>
                    );
                })}
            </nav>
        </div>
    );
}
