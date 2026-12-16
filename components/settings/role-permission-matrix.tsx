"use client";

import React from "react";
import { cn } from "@/lib/utils";
import { useConfirm } from "@/components/ui/use-confirm";
import { Eye, Pencil, Minus, Lock, Search, X, ShieldCheck } from "lucide-react";
import {
    ACCESS_LEVEL_HINTS,
    ACCESS_LEVEL_LABELS,
    GRANTABLE_MODULES,
    MODULES,
    MODULES_BY_GROUP,
    MODULE_GROUPS,
    type AccessLevel,
    type ModuleKey,
    type PermissionMap,
} from "@/lib/permissions/modules";

/**
 * The module × access-level grid an owner fills in when defining a role.
 *
 * THREE DESIGN DECISIONS WORTH KNOWING
 *
 * 1. Levels are a SCALE, not flags. "Full access" implies "Add & edit" implies
 *    "View only" — see hasAccess() — so the four options are mutually exclusive
 *    and are rendered as one segmented control per module. A set of checkboxes
 *    would let an owner tick delete-without-read and reasonably expect it to
 *    mean something.
 *
 * 2. Modules are GROUPED, and SEARCHABLE. Seventeen rows in a flat list is what
 *    made this hard to read: nothing said where "Payroll" sat relative to
 *    "Timesheets", so every row had to be read individually. Grouping lets an
 *    owner scan to a section and skip the rest, and gives each group a bulk
 *    control; the filter above it goes straight to a module by name when the
 *    owner already knows which one they want.
 *
 * 3. State is never colour-only. Each level carries an icon and a text label as
 *    well as a background, so the selected option survives greyscale, low
 *    vision, and every form of colour blindness.
 *
 * Plain buttons and a useState object in the parent, deliberately: this repo has
 * no components/ui/checkbox.tsx, no form.tsx, no zod, and react-hook-form is
 * installed but imported nowhere. Matching the house convention beats adding a
 * fourth form idiom for one screen.
 */

/**
 * Ascending, and the order they render in — the control only reads as a scale
 * if it is laid out like one.
 *
 * "Edit" is deliberately the longest label of the four. It is the level whose
 * meaning is not self-evident from one word, and the one an owner is most
 * likely to pick by mistake for "Full", so its title attribute and the legend
 * below both spell out that it stops at deletion.
 */
const LEVELS: { value: AccessLevel; icon: React.ReactNode; short: string }[] = [
    { value: "none", icon: <Minus size={13} aria-hidden="true" />, short: "None" },
    { value: "read", icon: <Eye size={13} aria-hidden="true" />, short: "View" },
    { value: "edit", icon: <Pencil size={13} aria-hidden="true" />, short: "Edit" },
    { value: "write", icon: <ShieldCheck size={13} aria-hidden="true" />, short: "Full" },
];

/** Escalating visual weight, so the four options read as a scale at a glance. */
const LEVEL_ACTIVE_CLASS: Record<AccessLevel, string> = {
    none: "bg-[hsl(var(--muted))] text-[hsl(var(--foreground))] shadow-sm",
    read: "bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))] shadow-sm",
    // Between the pale "view" tint and the solid "full" fill, so the step up to
    // delete-capable stays visible rather than blending into the level below it.
    edit: "bg-[hsl(var(--brand))]/15 text-[hsl(var(--brand))] ring-1 ring-inset ring-[hsl(var(--brand))]/40 shadow-sm",
    write: "bg-[hsl(var(--brand))] text-white shadow-sm",
};

interface SegmentedProps {
    value: AccessLevel;
    onChange: (level: AccessLevel) => void;
    disabled?: boolean;
    /** Announced to screen readers, e.g. "Payroll access level". */
    label: string;
    size?: "sm" | "md";
    /**
     * The highest level that means anything here. Options above it stay in
     * place (so the control still reads as the same four-step scale) but are
     * disabled, titled with `unavailableHint`. Used by the WhatsApp assistant
     * settings, where e.g. Sales stops at View.
     */
    maxLevel?: AccessLevel;
    unavailableHint?: string;
}

export function AccessSegmented({ value, onChange, disabled, label, size = "md", maxLevel, unavailableHint }: SegmentedProps) {
    const maxIndex = maxLevel ? LEVELS.findIndex((l) => l.value === maxLevel) : LEVELS.length - 1;
    const refs = React.useRef<(HTMLButtonElement | null)[]>([]);

    // A group control shows no selection when its modules are mixed. Roving
    // tabindex would then put -1 on every option and drop the whole control out
    // of the tab order, so with nothing selected the first option is the tab
    // stop — the standard radiogroup behaviour for an empty group.
    const activeIndex = LEVELS.findIndex((l) => l.value === value);
    const tabStop = activeIndex === -1 ? 0 : activeIndex;

    // Arrow keys move between options, which is what a radiogroup is expected to
    // do. Without this the control is reachable by Tab but the options are not
    // operable from the keyboard in the way their role advertises.
    const handleKeyDown = (e: React.KeyboardEvent, index: number) => {
        const forward = e.key === "ArrowRight" || e.key === "ArrowDown";
        const back = e.key === "ArrowLeft" || e.key === "ArrowUp";
        if (!forward && !back) return;

        e.preventDefault();
        const from = activeIndex === -1 ? index : activeIndex;
        // Wrap within the options that can be chosen.
        const span = maxIndex + 1;
        const next = forward ? (from + 1) % span : (from - 1 + span) % span;
        onChange(LEVELS[next].value);
        refs.current[next]?.focus();
    };

    return (
        <div
            role="radiogroup"
            aria-label={label}
            className={cn(
                "inline-flex shrink-0 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-0.5",
                disabled && "opacity-50"
            )}
        >
            {LEVELS.map((lvl, i) => {
                const active = value === lvl.value;
                const unavailable = i > maxIndex;
                return (
                    <button
                        key={lvl.value}
                        ref={(el) => { refs.current[i] = el; }}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        // Roving tabindex: the group is one tab stop, the arrow
                        // keys move within it.
                        tabIndex={i === tabStop ? 0 : -1}
                        disabled={disabled || unavailable}
                        title={unavailable ? unavailableHint : ACCESS_LEVEL_HINTS[lvl.value]}
                        aria-disabled={unavailable || undefined}
                        onClick={() => onChange(lvl.value)}
                        onKeyDown={(e) => handleKeyDown(e, i)}
                        className={cn(
                            "flex items-center gap-1.5 rounded-md font-medium transition-all duration-150",
                            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] focus-visible:ring-offset-1",
                            "disabled:cursor-not-allowed",
                            unavailable && "opacity-40 line-through decoration-[hsl(var(--muted-foreground))]/60",
                            size === "sm" ? "px-2 py-1 text-[11px]" : "px-2.5 py-1.5 text-xs",
                            active
                                ? LEVEL_ACTIVE_CLASS[lvl.value]
                                : "text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--muted))] hover:text-[hsl(var(--foreground))]"
                        )}
                    >
                        {lvl.icon}
                        {lvl.short}
                    </button>
                );
            })}
        </div>
    );
}

interface RolePermissionMatrixProps {
    value: PermissionMap;
    onChange: (next: PermissionMap) => void;
    disabled?: boolean;
}

export function RolePermissionMatrix({ value, onChange, disabled }: RolePermissionMatrixProps) {
    const levelFor = (mod: ModuleKey): AccessLevel => value[mod] ?? "none";

    const [query, setQuery] = React.useState("");
    const searchRef = React.useRef<HTMLInputElement>(null);
    const [confirm, confirmDialog] = useConfirm();

    /**
     * Which modules the filter leaves visible.
     *
     * Matched against the module's LABEL and its DESCRIPTION, not just the
     * label: an owner looking for where clock-ins live searches "clock", which
     * appears nowhere in the word "Attendance" but is the first word of its
     * description. Matching titles alone would send them back to reading all
     * seventeen rows, which is the problem the box exists to solve.
     */
    const trimmedQuery = query.trim().toLowerCase();
    const matches = React.useMemo(() => {
        if (!trimmedQuery) return null; // null == not filtering, show everything
        return new Set(
            GRANTABLE_MODULES.filter((m) => {
                const { label, description } = MODULES[m];
                return (
                    label.toLowerCase().includes(trimmedQuery) ||
                    (description ?? "").toLowerCase().includes(trimmedQuery)
                );
            })
        );
    }, [trimmedQuery]);

    const visibleFor = (mods: ModuleKey[]) => (matches ? mods.filter((m) => matches.has(m)) : mods);
    const matchCount = matches ? matches.size : GRANTABLE_MODULES.length;

    /**
     * The level every module in `mods` is on, or "" when they disagree.
     *
     * "" is not an AccessLevel — it is deliberately a value no option carries,
     * so a mixed group renders with nothing selected rather than claiming a
     * state none of its modules is actually in. Compared against the first
     * module rather than through a chain of per-level `.every()` calls, so that
     * adding a level (as "edit" just was) cannot leave one case unhandled and
     * make a uniform group read as mixed.
     */
    const sharedLevel = (mods: ModuleKey[]): AccessLevel => {
        const first = levelFor(mods[0]);
        return mods.every((m) => levelFor(m) === first) ? first : ("" as AccessLevel);
    };

    const setLevels = (mods: ModuleKey[], level: AccessLevel) => {
        const next = { ...value };
        for (const mod of mods) {
            // Absent means none — keep the stored blob to real grants only, so
            // it matches exactly what normalisePermissions() writes.
            if (level === "none") delete next[mod];
            else next[mod] = level;
        }
        onChange(next);
    };

    const grantedCount = GRANTABLE_MODULES.filter((m) => levelFor(m) !== "none").length;
    /** Granted AND currently visible -- what "Clear all" would actually remove. */
    const clearableCount = visibleFor(GRANTABLE_MODULES).filter((m) => levelFor(m) !== "none").length;

    return (
        <div className="space-y-3">
            {/* ── Summary + global actions ─────────────────────────────── */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--muted))]/40 px-3.5 py-3">
                <div className="min-w-0">
                    <p className="text-sm font-semibold text-[hsl(var(--foreground))]">
                        {/* tabular-nums so the count does not jog the layout as it changes */}
                        <span className="tabular-nums">{grantedCount}</span> of{" "}
                        <span className="tabular-nums">{GRANTABLE_MODULES.length}</span> modules granted
                    </p>
                    <p className="text-xs text-[hsl(var(--muted-foreground))]">
                        Anything left on <span className="font-medium">None</span> stays hidden from this role.
                    </p>
                </div>

                {/*
                  Scoped to what the filter is showing. "Clear all" while a
                  search is narrowing the list to three modules must not revoke
                  the fourteen the owner cannot see -- so it says what it will
                  actually do, and does that.
                */}
                {clearableCount > 0 && (
                    <button
                        type="button"
                        disabled={disabled}
                        onClick={async () => {
                            if (!(await confirm({
                                title: matches
                                    ? `Clear access to these ${clearableCount} modules?`
                                    : "Clear access to all modules?",
                                description: matches
                                    ? `The ${clearableCount} granted modules shown go back to None for this role. Nothing changes for staff until you save the role.`
                                    : "Every module goes back to None for this role. Nothing changes for staff until you save the role.",
                                confirmLabel: "Clear access",
                                variant: "warning",
                            }))) return;
                            setLevels(visibleFor(GRANTABLE_MODULES), "none");
                        }}
                        className={cn(
                            "shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors",
                            "text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--muted))] hover:text-[hsl(var(--foreground))]",
                            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]",
                            "disabled:cursor-not-allowed disabled:opacity-50"
                        )}
                    >
                        {matches ? `Clear these ${clearableCount}` : "Clear all"}
                    </button>
                )}
            </div>

            {/*
              Module filter.

              A plain <input type="search"> rather than the shared <Input>: this
              sits inside the role <form>, and a bare Enter in a form whose only
              other control is a submit button submits it. onKeyDown swallows
              Enter here so typing a module name and pressing return filters the
              list instead of saving the role -- the one keystroke most likely to
              follow typing in a box.
            */}
            <div className="relative">
                <Search
                    size={15}
                    aria-hidden="true"
                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[hsl(var(--muted-foreground))]"
                />
                <input
                    ref={searchRef}
                    type="search"
                    value={query}
                    disabled={disabled}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key === "Enter") e.preventDefault();
                        if (e.key === "Escape" && query) {
                            e.preventDefault();
                            setQuery("");
                        }
                    }}
                    placeholder="Search modules by name or what they do..."
                    aria-label="Search modules"
                    aria-describedby="module-search-status"
                    className={cn(
                        // 16px on phones: anything smaller makes iOS zoom the
                        // viewport in on focus and never zoom back out.
                        "h-11 w-full rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]",
                        "pl-9 pr-9 text-base sm:h-10 sm:text-sm",
                        "placeholder:text-[hsl(var(--muted-foreground))]",
                        "focus:border-[hsl(var(--brand))] focus:outline-none focus:ring-2 focus:ring-[hsl(var(--ring))]/20",
                        "disabled:cursor-not-allowed disabled:opacity-50",
                        // The WebKit affordance is unstyleable and duplicates the
                        // button below it.
                        "[&::-webkit-search-cancel-button]:appearance-none"
                    )}
                />
                {query && (
                    <button
                        type="button"
                        onClick={() => {
                            setQuery("");
                            searchRef.current?.focus();
                        }}
                        aria-label="Clear module search"
                        className={cn(
                            "absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1.5",
                            "text-[hsl(var(--muted-foreground))] transition-colors",
                            "hover:bg-[hsl(var(--muted))] hover:text-[hsl(var(--foreground))]",
                            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
                        )}
                    >
                        <X size={14} aria-hidden="true" />
                    </button>
                )}
            </div>

            {/*
              Announced, not just drawn: with the list filtered, a screen reader
              user has no other way to tell how much of it is left.
            */}
            <p
                id="module-search-status"
                role="status"
                aria-live="polite"
                className={cn(
                    "px-0.5 text-xs text-[hsl(var(--muted-foreground))]",
                    !trimmedQuery && "sr-only"
                )}
            >
                {trimmedQuery
                    ? matchCount === 0
                        ? `No module matches "${query.trim()}".`
                        : `${matchCount} of ${GRANTABLE_MODULES.length} modules match "${query.trim()}". Groups with no match are hidden.`
                    : `Showing all ${GRANTABLE_MODULES.length} modules.`}
            </p>

            {/* ── Grouped module list ──────────────────────────────────── */}
            <div className="space-y-4">
                {matchCount === 0 && (
                    <div className="rounded-xl border border-dashed border-[hsl(var(--border))] px-4 py-8 text-center">
                        <Search
                            size={22}
                            aria-hidden="true"
                            className="mx-auto mb-2 text-[hsl(var(--muted-foreground))] opacity-40"
                        />
                        <p className="text-sm font-medium text-[hsl(var(--foreground))]">
                            Nothing matches &ldquo;{query.trim()}&rdquo;
                        </p>
                        <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
                            Settings and the Audit Log are owner-only and never appear here.
                        </p>
                        <button
                            type="button"
                            onClick={() => {
                                setQuery("");
                                searchRef.current?.focus();
                            }}
                            className="mt-3 rounded-lg px-2.5 py-1.5 text-xs font-medium text-[hsl(var(--brand))] transition-colors hover:bg-[hsl(var(--brand-light))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
                        >
                            Show all modules
                        </button>
                    </div>
                )}

                {MODULE_GROUPS.map((group) => {
                    const all = MODULES_BY_GROUP[group.key].filter((m) => !MODULES[m].ownerOnly);
                    // What the filter leaves of this group. A group with no match
                    // drops out entirely rather than rendering an empty header.
                    const mods = visibleFor(all);
                    if (mods.length === 0) return null;

                    /*
                      Counted and bulk-set over the VISIBLE rows, not the whole
                      group. With "payroll" typed, "Set all Finance modules" that
                      quietly also set Sales and Analytics would be granting
                      access to modules the owner cannot currently see.
                    */
                    const groupGranted = mods.filter((m) => levelFor(m) !== "none").length;

                    return (
                        <section key={group.key} aria-labelledby={`grp-${group.key}`}>
                            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 px-0.5">
                                <div className="min-w-0">
                                    <h4
                                        id={`grp-${group.key}`}
                                        className="text-[11px] font-bold uppercase tracking-wider text-[hsl(var(--muted-foreground))]"
                                    >
                                        {group.label}
                                        {groupGranted > 0 && (
                                            <span className="ml-1.5 font-medium normal-case tracking-normal text-[hsl(var(--brand))]">
                                                {groupGranted} on
                                            </span>
                                        )}
                                        {/* Says the group is not showing all of
                                            itself, so a missing module reads as
                                            filtered rather than absent. */}
                                        {matches && mods.length < all.length && (
                                            <span className="ml-1.5 font-medium normal-case tracking-normal text-[hsl(var(--muted-foreground))]">
                                                {mods.length} of {all.length} shown
                                            </span>
                                        )}
                                    </h4>
                                </div>

                                {/*
                                  Bulk-set the group. With 17 modules, setting
                                  each one individually is the slowest part of
                                  creating a role.

                                  Hidden while the list is filtered. A search
                                  that narrows a group to one or two modules
                                  leaves this control sitting directly above a
                                  near-identical one on the module's own card,
                                  where it reads as a duplicate of that row
                                  rather than as a control over the group — and
                                  the shortcut it exists to provide is worth
                                  nothing once there is only a row or two left
                                  to set.
                                */}
                                {!matches && (
                                    <AccessSegmented
                                        size="sm"
                                        label={`Set all ${group.label} modules`}
                                        value={sharedLevel(mods)}
                                        onChange={(lvl) => setLevels(mods, lvl)}
                                        disabled={disabled}
                                    />
                                )}
                            </div>

                            <div className="overflow-hidden rounded-xl border border-[hsl(var(--border))] divide-y divide-[hsl(var(--border))]">
                                {mods.map((mod) => {
                                    const current = levelFor(mod);
                                    return (
                                        <div
                                            key={mod}
                                            className={cn(
                                                "flex flex-col gap-2 px-3.5 py-3 transition-colors sm:flex-row sm:items-center sm:justify-between sm:gap-4",
                                                current !== "none"
                                                    ? "bg-[hsl(var(--brand-light))]/25"
                                                    : "bg-[hsl(var(--card))]"
                                            )}
                                        >
                                            <div className="min-w-0">
                                                <p className="text-sm font-medium text-[hsl(var(--foreground))]">
                                                    {MODULES[mod].label}
                                                </p>
                                                <p className="text-xs leading-relaxed text-[hsl(var(--muted-foreground))]">
                                                    {MODULES[mod].description}
                                                </p>
                                            </div>

                                            <AccessSegmented
                                                label={`${MODULES[mod].label} access level`}
                                                value={current}
                                                onChange={(lvl) => setLevels([mod], lvl)}
                                                disabled={disabled}
                                            />
                                        </div>
                                    );
                                })}
                            </div>
                        </section>
                    );
                })}
            </div>

            {/* ── Why some modules are absent ──────────────────────────── */}
            <p className="flex items-start gap-2 rounded-lg bg-[hsl(var(--muted))]/40 px-3 py-2.5 text-xs leading-relaxed text-[hsl(var(--muted-foreground))]">
                <Lock size={14} className="mt-px shrink-0" aria-hidden="true" />
                <span>
                    <span className="font-medium text-[hsl(var(--foreground))]">Settings</span> and the{" "}
                    <span className="font-medium text-[hsl(var(--foreground))]">Audit Log</span> are
                    owner-only and cannot be granted — a role that can edit roles could grant itself
                    anything.
                </span>
            </p>

            {/* Legend. Levels are a scale, and this is where that is stated
                once rather than implied by three abbreviations. */}
            <dl className="grid gap-x-4 gap-y-1.5 px-0.5 sm:grid-cols-2 lg:grid-cols-4">
                {LEVELS.map((lvl) => (
                    <div key={lvl.value} className="flex items-start gap-1.5">
                        <span className="mt-0.5 text-[hsl(var(--muted-foreground))]">{lvl.icon}</span>
                        <div className="min-w-0">
                            <dt className="text-xs font-semibold text-[hsl(var(--foreground))]">
                                {ACCESS_LEVEL_LABELS[lvl.value]}
                            </dt>
                            <dd className="text-[11px] leading-snug text-[hsl(var(--muted-foreground))]">
                                {ACCESS_LEVEL_HINTS[lvl.value]}
                            </dd>
                        </div>
                    </div>
                ))}
            </dl>
            {confirmDialog}
        </div>
    );
}
