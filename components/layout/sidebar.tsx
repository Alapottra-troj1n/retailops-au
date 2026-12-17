"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { cn } from "@/lib/utils";
import { motion, AnimatePresence, Reorder, useDragControls } from "framer-motion";
import { ChevronDown, GripVertical, PanelLeftClose, PanelLeftOpen, Search, X } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { moduleIcon } from "./module-icons";
import {
    applyChildOrder,
    applyNavOrder,
    buildCustomNavEntries,
    buildSearchIndex,
    findEntryForPath,
    isEntryActive,
    isGroup,
    isMemberActive,
    memberIcon,
    navEntriesFor,
    readNavChildOrder,
    readNavExpanded,
    readNavOrder,
    searchNav,
    visibleChildren,
    withAddOnEntries,
    memberId,
    writeNavChildOrder,
    writeNavExpanded,
    writeNavOrder,
    type NavEntry,
    type NavMember,
    type SearchItem,
} from "@/lib/nav/groups";
import { hasAnyGrant, isAddOnBaseRole } from "@/lib/permissions/modules";
import { badgeLabel, usePendingSalesApprovals } from "@/components/sales/use-pending-sales-approvals";

/**
 * The remembered nav arrangement, cached at module scope.
 *
 * Same reason as `rememberedCollapsed` in dashboard-layout.tsx: this component
 * remounts on every navigation, so restoring the drag order and the open groups
 * from localStorage in an effect replayed that restore each time. The nav
 * rendered in DEFAULT order and with the wrong groups open, then rearranged
 * itself a frame later — under the pointer of whoever had just clicked. Holding
 * the last read here makes the restored arrangement the first thing painted on
 * every navigation after the first.
 */
type NavPrefs = {
    order: string[] | null;
    expanded: Record<string, boolean>;
    /** Per-group child order, keyed by NavEntry id. See NAV_CHILD_ORDER_STORAGE_KEY. */
    childOrder: Record<string, string[]>;
};

let rememberedPrefs: NavPrefs | null = null;

/** Cache and pass through, so callers read `setPrefs(rememberPrefs(next))`. */
function rememberPrefs(next: NavPrefs): NavPrefs {
    rememberedPrefs = next;
    return next;
}

interface SidebarProps {
    role: "owner" | "manager" | "supervisor" | "employee" | "custom";
    businessName?: string;
    isCollapsed?: boolean;
    onToggleCollapse?: () => void;
}


/**
 * The nav entries for a user, grouped.
 *
 * Exported so mobile-nav.tsx builds from exactly the same list — two nav
 * surfaces disagreeing about what a role can reach is how a "hidden" module ends
 * up linked from the drawer.
 *
 * Pages pass `role` as a literal — role="owner" in 29 of them, role="manager" in
 * 19 — because until custom roles existed the prefix and the role were the same
 * thing. A custom role reuses those same pages, so the prop is wrong for them by
 * construction; the LIVE auth role wins in that one case, which is what lets
 * every existing page work unmodified.
 */
export function useNavEntries(role: string): NavEntry[] {
    const { user } = useAuth();
    // base_role, not role: on a page reached through an add-on, `role` reads
    // "custom" (see useAuth), and the nav must still be the person's own.
    const baseRole = user?.base_role;
    const isCustom = baseRole === "custom";
    const permissions = user?.permissions;
    const roleSlug = user?.role_slug;
    // A manager, supervisor or Staff member holding custom roles: their own
    // nav — by their REAL role, not the page's literal — with the add-on
    // modules woven into it where they normally live (see withAddOnEntries).
    const hasAddOns = isAddOnBaseRole(baseRole) && hasAnyGrant(permissions);

    return useMemo(() => {
        if (isCustom) return buildCustomNavEntries(permissions, roleSlug);
        if (hasAddOns) return withAddOnEntries(navEntriesFor(baseRole!), permissions, baseRole);
        return navEntriesFor(role);
    }, [isCustom, hasAddOns, baseRole, permissions, roleSlug, role]);
}

/** The role string the nav should be built for, after the custom-role override. */
export function useNavRole(role: string): string {
    const { user } = useAuth();
    if (user?.base_role === "custom") return "custom";
    if (isAddOnBaseRole(user?.base_role) && hasAnyGrant(user?.permissions)) return user!.base_role;
    return role;
}

/**
 * One nested row inside an open group — a link to the module, plus its own drag
 * handle.
 *
 * Its own component for the same reason NavRow is: useDragControls has to be
 * called per item, so a handle can only address the row it belongs to.
 */
/**
 * Things waiting on the person, by module key — today, staff sales entries for
 * the owner to approve. A group adds up its children, so a closed group (or
 * the collapsed rail) still shows that something inside it needs attention.
 */
const NavBadgesContext = React.createContext<Partial<Record<string, number>>>({});

function useMemberBadge(member: NavMember): number {
    return React.useContext(NavBadgesContext)[member.key] ?? 0;
}

function useEntryBadge(navEntry: NavEntry): number {
    const badges = React.useContext(NavBadgesContext);
    return navEntry.members.reduce((sum, m) => sum + (m.hidden ? 0 : badges[m.key] ?? 0), 0);
}

/** A count pill beside a label. */
function CountBadge({ count, active = false }: { count: number; active?: boolean }) {
    if (count <= 0) return null;
    return (
        <span
            className={cn(
                "inline-flex h-[1.125rem] min-w-[1.125rem] shrink-0 items-center justify-center rounded-full px-1 text-[10px] font-bold tabular-nums leading-none",
                active ? "bg-white text-[hsl(var(--sidebar-accent))]" : "bg-[hsl(var(--brand))] text-white"
            )}
            aria-label={`${count} waiting for approval`}
        >
            {badgeLabel(count)}
        </span>
    );
}

/** A dot on an icon, where there is no room for a number (the 72px rail). */
function IconWithDot({ icon, count }: { icon: React.ReactNode; count: number }) {
    return (
        <span className="relative inline-flex shrink-0">
            {icon}
            {count > 0 && (
                <span
                    className="absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full bg-[hsl(var(--brand))] ring-2 ring-[hsl(var(--sidebar))]"
                    aria-label={`${count} waiting for approval`}
                />
            )}
        </span>
    );
}

function NavChildRow({
    child,
    isActive,
}: {
    child: NavMember;
    isActive: boolean;
}) {
    const dragControls = useDragControls();
    const badge = useMemberBadge(child);

    return (
        <Reorder.Item
            value={memberId(child)}
            // Handle-only, exactly as at the top level: without it a child row is
            // itself the drag target, and every click meant to navigate risks
            // being swallowed as a two-pixel drag instead.
            dragListener={false}
            dragControls={dragControls}
            layout="position"
            transition={{ duration: 0.18, ease: [0.4, 0, 0.2, 1] }}
            className="list-none"
        >
            <div className="group/child flex items-center gap-0.5">
                <Link
                    href={child.href}
                    title={child.label}
                    className={cn(
                        "flex flex-1 items-center gap-2 rounded-lg px-3 py-2 text-[13px] text-[hsl(var(--sidebar-foreground))] transition-colors min-w-0",
                        isActive
                            ? "bg-[hsl(var(--sidebar-muted))] font-bold"
                            : "font-normal hover:bg-[hsl(var(--sidebar-muted))]/60"
                    )}
                >
                    <span className="min-w-0 flex-1 truncate">{child.label}</span>
                    <CountBadge count={badge} />
                </Link>

                {/*
                  The child handle, on the right — lined up with the group handle
                  directly above it, so the whole rail has ONE column you grab
                  things by rather than a second one that appears when a group
                  opens.

                  Revealed on hover rather than always drawn. A group of four
                  children would otherwise add four more grips to a rail that
                  already shows one per top-level row, and the nested list is the
                  part that most needs to stay quiet.

                  focus-within on the row reveals it too, so tabbing to the link
                  shows the handle beside it rather than leaving a control that
                  only exists for a mouse. No tabIndex of its own: dragging is
                  pointer-driven, and a tab stop that does nothing when you press
                  a key is worse than no tab stop at all.
                */}
                <span
                    onPointerDown={(event) => dragControls.start(event)}
                    role="button"
                    aria-label={`Reorder ${child.label}`}
                    title="Drag to reorder"
                    className="shrink-0 cursor-grab touch-none rounded-md p-1 text-[hsl(var(--muted-foreground))] opacity-0 transition-opacity hover:bg-[hsl(var(--sidebar-muted))] hover:text-[hsl(var(--sidebar-foreground))] active:cursor-grabbing group-hover/child:opacity-100 group-focus-within/child:opacity-100"
                >
                    <GripVertical size={14} />
                </span>
            </div>
        </Reorder.Item>
    );
}

/**
 * One top-level row: a draggable group that expands, or a draggable plain link.
 *
 * Split into its own component because useDragControls has to be called per
 * item — the handle needs a controls object belonging to just this row.
 */
function NavRow({
    navEntry,
    isCollapsed,
    pathname,
    isOpen,
    onToggle,
    childOrder,
    onReorderChildren,
}: {
    navEntry: NavEntry;
    isCollapsed: boolean;
    pathname: string | null;
    isOpen: boolean;
    onToggle: () => void;
    /** This group's saved child order, or undefined for registry order. */
    childOrder?: string[];
    onReorderChildren: (keys: string[]) => void;
}) {
    const dragControls = useDragControls();
    // Children are arranged by the same rules as the top-level rows: the saved
    // order first, anything it does not mention appended in registry order.
    const children = useMemo(
        () => applyChildOrder(visibleChildren(navEntry), childOrder),
        [navEntry, childOrder]
    );
    const childKeys = useMemo(() => children.map((child) => memberId(child)), [children]);
    const expandable = isGroup(navEntry) && !isCollapsed;
    const isActive = isEntryActive(navEntry, pathname);
    const badge = useEntryBadge(navEntry);
    const badges = React.useContext(NavBadgesContext);

    /**
     * Collapsed, a group has nowhere to expand into — so at 72px its children
     * were unreachable and the rail hid most of the app behind a link to
     * whichever child happened to be first. Clicking the group's icon now opens
     * its children as icons directly beneath it, inside the rail.
     *
     * In the rail rather than in a floating panel: the rail is where the rest of
     * the nav is, so the children push the icons below them down exactly as the
     * labelled accordion does at full width. Nothing overlays the page, nothing
     * needs positioning against the viewport, and the open group stays open
     * while you look at what is in it.
     *
     * Its own state, not the group's persisted `isOpen`. That one is restored
     * from storage and defaults to whichever group holds the current page — fine
     * for a 260px rail with room for it, but it would leave the collapsed rail
     * taller than it looks like it should be before anything has been clicked.
     */
    const collapsedGroup = isGroup(navEntry) && isCollapsed && children.length > 0;
    const [stackOpen, setStackOpen] = useState(false);

    /**
     * Has the open/close accordion finished moving? See its className below.
     *
     * Driven by a timer matched to the accordion's own duration rather than by
     * onAnimationComplete: a group that is ALREADY open on first paint (the
     * restored one holding the current page) mounts under
     * `AnimatePresence initial={false}`, which skips the animation — and with it
     * the completion callback that would ever have unclipped it.
     */
    const [settled, setSettled] = useState(false);

    // Re-clip the moment a group starts opening or closing, so the wipe is never
    // drawn with its content spilling out. Adjusted during render — the same
    // pattern `wasCollapsed` above uses — because an effect would paint one
    // frame unclipped first.
    const [wasOpen, setWasOpen] = useState(isOpen);
    if (isOpen !== wasOpen) {
        setWasOpen(isOpen);
        if (settled) setSettled(false);
    }

    useEffect(() => {
        if (!isOpen) return;
        // 180ms of accordion, plus a frame's grace.
        const timer = setTimeout(() => setSettled(true), 220);
        return () => clearTimeout(timer);
    }, [isOpen]);

    // Widening the rail hands the group back to the labelled accordion, so the
    // icon stack must not still be open underneath it when the rail narrows
    // again. Cleared during render rather than in an effect, which is React's
    // documented way to react to a prop change and is the pattern the search box
    // uses further down.
    const [wasCollapsed, setWasCollapsed] = useState(isCollapsed);
    if (isCollapsed !== wasCollapsed) {
        setWasCollapsed(isCollapsed);
        if (stackOpen) setStackOpen(false);
    }

    // px-3/gap-3 rather than px-4/gap-3.5: buys ~14px of label width, which is
    // the difference between a long group name fitting and not.
    //
    // The transition names its properties instead of using `transition-all`.
    // All of them meant padding, width and the label itself were animated too,
    // so every row lagged visibly behind the rail whenever it changed width and
    // behind the accordion whenever a group opened.
    //
    // Every module label is --sidebar-foreground at FULL opacity — 16.6:1 on
    // this rail — and the state is carried by weight, not by fading the text.
    // Dimming was the wrong lever here: the rail is hsl(210 20% 98%), all but
    // white, so any alpha on a near-black token turns it grey (/60 measured
    // 4.6:1 and /75 only 7.7:1), and every inactive module read as disabled
    // rather than as simply not the current page.
    //
    // So: inactive is plain black at font-normal, active is bold inside its
    // filled accent row. Both are fully legible, and the one you are on is the
    // one that is heavier — which is the difference a glance should pick up.
    const rowClass = cn(
        "flex flex-1 items-center gap-3 rounded-xl px-3 py-3 text-sm transition-[color,background-color,box-shadow] duration-150 min-w-0",
        isActive
            ? "bg-[hsl(var(--sidebar-accent))] font-bold text-white shadow-md shadow-[hsl(var(--sidebar-accent))/20]"
            : "font-normal text-[hsl(var(--sidebar-foreground))] hover:bg-[hsl(var(--sidebar-muted))]"
    );

    return (
        <Reorder.Item
            value={navEntry.id}
            // Handle-only dragging. Without this the whole row is a drag target,
            // and every click meant to expand a group risks registering as a
            // two-pixel drag instead.
            dragListener={false}
            dragControls={dragControls}
            /*
              Position only, and on a tween.

              Reorder.Item animates layout by default, so opening a group
              animated the item's own HEIGHT at the same time as the accordion
              inside it was animating that height — two animations racing over
              one measurement, on the springy curve meant for dragging. Rows
              below drifted and overshot, and it read as the list re-ordering
              itself rather than a group opening. Animating position only, with
              the same tween the accordion uses, leaves one motion to follow.
            */
            layout="position"
            transition={{ duration: 0.18, ease: [0.4, 0, 0.2, 1] }}
            className="list-none"
        >
            <div className="flex items-center gap-0.5">
                {expandable ? (
                    // title on every row, not just the truncated ones: group
                    // names like "Compliance" can still be wider than the
                    // 260px rail can show, so the full name has to be one hover
                    // away rather than guessable from an ellipsis.
                    <button
                        onClick={onToggle}
                        aria-expanded={isOpen}
                        title={navEntry.label}
                        className={rowClass}
                    >
                        <span className="shrink-0">{moduleIcon(navEntry.icon)}</span>
                        <span className="flex-1 truncate text-left">{navEntry.label}</span>
                        {/* Open, the child row carries the number; closed, the group does. */}
                        {!isOpen && <CountBadge count={badge} active={isActive} />}
                        <ChevronDown
                            size={16}
                            className={cn(
                                "shrink-0 transition-transform duration-200",
                                isOpen ? "rotate-0" : "-rotate-90"
                            )}
                        />
                    </button>
                ) : collapsedGroup ? (
                    // The icon opens the group rather than navigating to
                    // whichever child happens to be first — which was the old
                    // behaviour, and reached none of the others.
                    <button
                        type="button"
                        onClick={() => setStackOpen((open) => !open)}
                        aria-expanded={stackOpen}
                        title={navEntry.label}
                        className={rowClass}
                    >
                        <IconWithDot icon={moduleIcon(navEntry.icon)} count={stackOpen ? 0 : badge} />
                    </button>
                ) : (
                    <Link href={navEntry.href} className={rowClass} title={navEntry.label}>
                        {isCollapsed
                            ? <IconWithDot icon={moduleIcon(navEntry.icon)} count={badge} />
                            : <span className="shrink-0">{moduleIcon(navEntry.icon)}</span>}
                        {!isCollapsed && <span className="flex-1 truncate">{navEntry.label}</span>}
                        {!isCollapsed && <CountBadge count={badge} active={isActive} />}
                    </Link>
                )}

                {/*
                  Drag handle — hidden while collapsed, where the rail is only
                  wide enough for the icon itself.

                  Colour is --muted-foreground at FULL opacity, not a faded tint
                  of --sidebar-foreground. The sidebar sits at 98% lightness, so
                  35% of a near-black token landed around #a8adb8 and the grip's
                  six small dots simply vanished into the white. --muted-foreground
                  (215 16% 47%) is the token built to stay legible on this
                  surface, and it carries its own value in dark mode too.

                  The active row is filled with the accent blue, where a grey
                  reads worse than the white the rest of that row already uses.
                */}
                {!isCollapsed && (
                    <span
                        onPointerDown={(event) => dragControls.start(event)}
                        role="button"
                        aria-label={`Reorder ${navEntry.label}`}
                        title="Drag to reorder"
                        className={cn(
                            "shrink-0 cursor-grab touch-none rounded-md p-1 transition-colors active:cursor-grabbing",
                            isActive
                                ? "text-white/70 hover:bg-white/20 hover:text-white"
                                : "text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--sidebar-muted))] hover:text-[hsl(var(--sidebar-foreground))]"
                        )}
                    >
                        <GripVertical size={18} />
                    </span>
                )}
            </div>

            {/* Nested children */}
            <AnimatePresence initial={false}>
                {expandable && isOpen && (
                    <motion.div
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: "auto", opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.18, ease: [0.4, 0, 0.2, 1] }}
                        /*
                          overflow-hidden ONLY while the height is animating.

                          It is what makes the open/close read as a wipe rather
                          than a jump, so it cannot go — but left on permanently
                          it clips a child dragged past the group's own bounds,
                          and the bottom row of a group is exactly the one you
                          drag downward. Dropped the moment the accordion
                          settles, and put back the moment it starts to close.
                        */
                        className={settled ? "overflow-visible" : "overflow-hidden"}
                    >
                        {/* The rule traces the nesting, so a child row reads as
                            belonging to the group above rather than floating.

                            Its own Reorder.Group, nested inside the top-level
                            one. Framer scopes a group to its own `values`, so a
                            child can be dragged among its siblings but never out
                            of the group it belongs to — which is the behaviour
                            that matches the model: a member is defined by its
                            module and its group, and moving Leaves under Payroll
                            would mean nothing to the permission layer. */}
                        <Reorder.Group
                            as="ul"
                            axis="y"
                            values={childKeys}
                            onReorder={onReorderChildren}
                            className="ml-6 mt-1 space-y-0.5 border-l border-[hsl(var(--sidebar-muted))] pl-3"
                        >
                            {children.map((child) => (
                                <NavChildRow
                                    key={memberId(child)}
                                    child={child}
                                    isActive={isMemberActive(child, pathname)}
                                />
                            ))}
                        </Reorder.Group>
                    </motion.div>
                )}
            </AnimatePresence>

            {/* Nested modules, collapsed — the children's own icons, stacked
                under the group's. The height animation opens the space and the
                icons drop into it one after another, so the stack reads as
                coming out of the icon that was clicked rather than appearing
                around it. `title` carries the label, the same way every other
                row in a 72px rail names itself. */}
            <AnimatePresence initial={false}>
                {collapsedGroup && stackOpen && (
                    <motion.div
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: "auto", opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.2, ease: [0.4, 0, 0.2, 1] }}
                        className="overflow-hidden"
                    >
                        <div className="mt-1 flex flex-col items-center gap-1">
                            {children.map((child, index) => {
                                const childActive = isMemberActive(child, pathname);
                                return (
                                    <motion.div
                                        key={memberId(child)}
                                        initial={{ opacity: 0, y: -8 }}
                                        animate={{ opacity: 1, y: 0 }}
                                        transition={{
                                            duration: 0.18,
                                            // Staggered off the parent so they
                                            // arrive in the order they are read,
                                            // top down, instead of all at once.
                                            delay: 0.04 + index * 0.035,
                                            ease: [0.4, 0, 0.2, 1],
                                        }}
                                    >
                                        <Link
                                            href={child.href}
                                            title={child.label}
                                            aria-label={child.label}
                                            className={cn(
                                                "flex h-10 w-10 items-center justify-center rounded-lg transition-colors",
                                                childActive
                                                    ? "bg-[hsl(var(--sidebar-accent))] text-white shadow-sm"
                                                    : "text-[hsl(var(--sidebar-foreground))] hover:bg-[hsl(var(--sidebar-muted))]"
                                            )}
                                        >
                                            <IconWithDot icon={moduleIcon(memberIcon(child))} count={badges[child.key] ?? 0} />
                                        </Link>
                                    </motion.div>
                                );
                            })}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </Reorder.Item>
    );
}

export function Sidebar({ role, businessName = "RetailOps AU", isCollapsed = false, onToggleCollapse }: SidebarProps) {
    const pathname = usePathname();
    const router = useRouter();

    const entries = useNavEntries(role);
    const navRole = useNavRole(role);
    const pendingSales = usePendingSalesApprovals(role);
    const navBadges = useMemo(() => ({ sales: pendingSales }), [pendingSales]);

    const [query, setQuery] = useState("");
    const [highlighted, setHighlighted] = useState(0);
    /**
     * The two remembered arrangements, held as ONE piece of state.
     *
     * They are restored together from a single effect, and two separate
     * setStates there would cascade an extra render on every mount — so they
     * travel together rather than as two hooks that always change at once.
     */
    const [prefs, setPrefs] = useState<NavPrefs>(
        () => rememberedPrefs ?? { order: null, expanded: {}, childOrder: {} }
    );
    const inputRef = useRef<HTMLInputElement>(null);

    // Restore the drag order and the open/closed groups. Deliberately after
    // mount rather than in a lazy initialiser: localStorage does not exist
    // during SSR, and reading it while rendering would desync server and client.
    // Only the first mount of the session needs it — see rememberedPrefs.
    useEffect(() => {
        if (rememberedPrefs) return;

        const savedOrder = readNavOrder();
        const savedExpanded = readNavExpanded();
        const savedChildOrder = readNavChildOrder();
        const restored = rememberPrefs({
            order: savedOrder,
            expanded: savedExpanded ?? {},
            childOrder: savedChildOrder ?? {},
        });
        if (savedOrder || savedExpanded || savedChildOrder) setPrefs(restored);
    }, []);

    const { order, expanded, childOrder } = prefs;

    const orderedEntries = useMemo(() => applyNavOrder(entries, order), [entries, order]);
    const orderIds = useMemo(() => orderedEntries.map((e) => e.id), [orderedEntries]);

    const index = useMemo(() => buildSearchIndex(entries, navRole), [entries, navRole]);
    const results = useMemo(() => searchNav(index, query), [index, query]);
    const isSearching = query.trim().length > 0;

    // Derived, not stored: the result list shrinks as the user keeps typing, so
    // the stored index can point past the end. Clamping here rather than in an
    // effect keeps the render consistent with the results it is rendering.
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

    const activeGroupId = findEntryForPath(entries, pathname)?.id;

    /**
     * A group is open if the user said so, and otherwise if it holds the page
     * being viewed — so you can always see where you are without hunting, but an
     * explicit close is never undone behind your back.
     */
    const isOpen = (navEntry: NavEntry) => expanded[navEntry.id] ?? navEntry.id === activeGroupId;

    const toggleGroup = (navEntry: NavEntry) => {
        const nextExpanded = { ...expanded, [navEntry.id]: !isOpen(navEntry) };
        setPrefs(rememberPrefs({ order, expanded: nextExpanded, childOrder }));
        writeNavExpanded(nextExpanded);
    };

    const handleReorder = (ids: string[]) => {
        setPrefs(rememberPrefs({ order: ids, expanded, childOrder }));
        writeNavOrder(ids);
    };

    /**
     * A group's children were rearranged.
     *
     * Stored per group id and merged into whatever is already saved, so
     * arranging one group never rewrites the arrangement of another — the
     * groups are independent lists that happen to share a storage key.
     */
    const handleReorderChildren = (entryId: string, keys: string[]) => {
        const nextChildOrder = { ...childOrder, [entryId]: keys };
        setPrefs(rememberPrefs({ order, expanded, childOrder: nextChildOrder }));
        writeNavChildOrder(nextChildOrder);
    };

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

            {/* Logo / Business Name. The collapse toggle is NOT here — it lives
                in the top nav of the right-hand panel (topnav.tsx), so it stays
                in one fixed place whether the sidebar is open or shut. */}
            <div className="flex h-16 items-center gap-3 border-b border-[hsl(var(--sidebar-muted))] px-4">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[hsl(var(--sidebar-accent))] text-sm font-bold text-white">
                    {(businessName || "R").charAt(0).toUpperCase()}
                </div>
                <AnimatePresence>
                    {!isCollapsed && (
                        <motion.span
                            initial={{ opacity: 0, width: 0 }}
                            animate={{ opacity: 1, width: "auto" }}
                            exit={{ opacity: 0, width: 0 }}
                            className="truncate overflow-hidden whitespace-nowrap text-sm font-semibold"
                        >
                            {businessName || "RetailOps AU"}
                        </motion.span>
                    )}
                </AnimatePresence>
            </div>

            {/*
              Module search.

              Nesting puts most modules one level down — there is no top-level
              row for Leaves, Compliance or Timesheet any more — so this is the
              direct route to anything, including the sub-pages that were always
              buried. Collapsed, it degrades to a button that expands and
              focuses, since an input cannot fit in 72px.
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
                        className="flex w-full items-center justify-center rounded-xl py-2.5 text-[hsl(var(--sidebar-foreground))]/75 hover:bg-[hsl(var(--sidebar-muted))] hover:text-[hsl(var(--sidebar-foreground))] transition-colors"
                    >
                        <Search size={20} />
                    </button>
                ) : (
                    <div className="relative">
                        <Search
                            size={16}
                            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[hsl(var(--sidebar-foreground))]/60"
                        />
                        <input
                            ref={inputRef}
                            type="text"
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                            onKeyDown={onSearchKeyDown}
                            placeholder="Search modules..."
                            aria-label="Search modules"
                            className="w-full rounded-xl border border-[hsl(var(--sidebar-muted))] bg-[hsl(var(--sidebar-muted))]/40 py-2 pl-9 pr-8 text-sm text-[hsl(var(--sidebar-foreground))] placeholder:text-[hsl(var(--sidebar-foreground))]/60 outline-none transition-colors focus:border-[hsl(var(--sidebar-accent))] focus:bg-[hsl(var(--sidebar-muted))]"
                        />
                        {isSearching && (
                            <button
                                onClick={clearSearch}
                                aria-label="Clear search"
                                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 text-[hsl(var(--sidebar-foreground))]/60 hover:text-[hsl(var(--sidebar-foreground))] transition-colors"
                            >
                                <X size={14} />
                            </button>
                        )}
                    </div>
                )}
            </div>

            {/* Navigation — replaced in place by results while searching, so the
                list does not jump and no overlay covers the page. */}
            <nav className="flex-1 overflow-y-auto overflow-x-hidden px-3 py-4">
                {isSearching && !isCollapsed ? (
                    <div className="space-y-1">
                        {results.length === 0 ? (
                            <p className="px-4 py-3 text-sm text-[hsl(var(--sidebar-foreground))]/70">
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
                                            ? "bg-[hsl(var(--sidebar-accent))] font-bold text-white"
                                            : "font-normal text-[hsl(var(--sidebar-foreground))] hover:bg-[hsl(var(--sidebar-muted))]"
                                    )}
                                >
                                    <span className="text-sm">{item.label}</span>
                                    {item.group !== item.label && (
                                        <span
                                            className={cn(
                                                "text-[11px]",
                                                i === activeIndex
                                                    ? "text-white/70"
                                                    : "text-[hsl(var(--sidebar-foreground))]/60"
                                            )}
                                        >
                                            {item.group}
                                        </span>
                                    )}
                                </button>
                            ))
                        )}
                    </div>
                ) : (
                    <Reorder.Group
                        as="ul"
                        axis="y"
                        values={orderIds}
                        onReorder={handleReorder}
                        className="space-y-1"
                    >
                        <NavBadgesContext.Provider value={navBadges}>
                        {orderedEntries.map((navEntry) => (
                            <NavRow
                                key={navEntry.id}
                                navEntry={navEntry}
                                isCollapsed={isCollapsed}
                                pathname={pathname}
                                isOpen={isOpen(navEntry)}
                                onToggle={() => toggleGroup(navEntry)}
                                childOrder={childOrder[navEntry.id]}
                                onReorderChildren={(keys) => handleReorderChildren(navEntry.id, keys)}
                            />
                        ))}
                        </NavBadgesContext.Provider>
                    </Reorder.Group>
                )}
            </nav>

            {/* Bottom Section — collapse toggle.

                It sits at the foot of the panel it controls rather than in the
                top nav, so the control and the thing it collapses are the same
                object. PanelLeftClose / PanelLeftOpen show the state the click
                produces, which reads more plainly than a bare chevron. Sign out
                moved the other way, into the profile menu in topnav.tsx. */}
            {onToggleCollapse && (
                <div className="border-t border-[hsl(var(--sidebar-muted))] p-3">
                    <button
                        onClick={onToggleCollapse}
                        title={isCollapsed ? "Expand sidebar" : "Collapse sidebar"}
                        aria-label={isCollapsed ? "Expand sidebar" : "Collapse sidebar"}
                        aria-expanded={!isCollapsed}
                        className={cn(
                            "flex w-full items-center gap-3 rounded-lg py-2 text-sm font-medium text-[hsl(var(--sidebar-foreground))]/75 transition-colors hover:bg-[hsl(var(--sidebar-muted))] hover:text-[hsl(var(--sidebar-foreground))]",
                            isCollapsed ? "justify-center px-0" : "px-3"
                        )}
                    >
                        {isCollapsed ? (
                            <PanelLeftOpen size={18} className="shrink-0" />
                        ) : (
                            <PanelLeftClose size={18} className="shrink-0" />
                        )}
                        {!isCollapsed && <span>Collapse</span>}
                    </button>
                </div>
            )}
        </motion.aside>
    );
}
