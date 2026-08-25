"use client";

import React from "react";
import { cn } from "@/lib/utils";
import { Eye, Pencil, Minus, Lock } from "lucide-react";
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
 * 1. Levels are a SCALE, not flags. "Full access" implies "View only" — see
 *    hasAccess() — so the three options are mutually exclusive and are rendered
 *    as one segmented control per module. A pair of checkboxes would let an
 *    owner tick write-without-read and reasonably expect it to mean something.
 *
 * 2. Modules are GROUPED. Seventeen rows in a flat list is what made this hard
 *    to read: nothing said where "Payroll" sat relative to "Timesheets", so
 *    every row had to be read individually. Grouping lets an owner scan to a
 *    section and skip the rest, and gives each group a bulk control.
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

const LEVELS: { value: AccessLevel; icon: React.ReactNode; short: string }[] = [
    { value: "none", icon: <Minus size={13} aria-hidden="true" />, short: "None" },
    { value: "read", icon: <Eye size={13} aria-hidden="true" />, short: "View" },
    { value: "write", icon: <Pencil size={13} aria-hidden="true" />, short: "Full" },
];

/** Escalating visual weight, so the three options read as a scale at a glance. */
const LEVEL_ACTIVE_CLASS: Record<AccessLevel, string> = {
    none: "bg-[hsl(var(--muted))] text-[hsl(var(--foreground))] shadow-sm",
    read: "bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))] shadow-sm",
    write: "bg-[hsl(var(--brand))] text-white shadow-sm",
};

interface SegmentedProps {
    value: AccessLevel;
    onChange: (level: AccessLevel) => void;
    disabled?: boolean;
    /** Announced to screen readers, e.g. "Payroll access level". */
    label: string;
    size?: "sm" | "md";
}

function AccessSegmented({ value, onChange, disabled, label, size = "md" }: SegmentedProps) {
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
        const next = forward
            ? (from + 1) % LEVELS.length
            : (from - 1 + LEVELS.length) % LEVELS.length;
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
                        disabled={disabled}
                        title={ACCESS_LEVEL_HINTS[lvl.value]}
                        onClick={() => onChange(lvl.value)}
                        onKeyDown={(e) => handleKeyDown(e, i)}
                        className={cn(
                            "flex items-center gap-1.5 rounded-md font-medium transition-all duration-150",
                            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] focus-visible:ring-offset-1",
                            "disabled:cursor-not-allowed",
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

                {grantedCount > 0 && (
                    <button
                        type="button"
                        disabled={disabled}
                        onClick={() => setLevels(GRANTABLE_MODULES, "none")}
                        className={cn(
                            "shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors",
                            "text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--muted))] hover:text-[hsl(var(--foreground))]",
                            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]",
                            "disabled:cursor-not-allowed disabled:opacity-50"
                        )}
                    >
                        Clear all
                    </button>
                )}
            </div>

            {/* ── Grouped module list ──────────────────────────────────── */}
            <div className="space-y-4">
                {MODULE_GROUPS.map((group) => {
                    const mods = MODULES_BY_GROUP[group.key].filter((m) => !MODULES[m].ownerOnly);
                    if (mods.length === 0) return null;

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
                                    </h4>
                                </div>

                                {/* Bulk-set the whole group. With 17 modules,
                                    setting each one individually is the slowest
                                    part of creating a role. */}
                                <AccessSegmented
                                    size="sm"
                                    label={`Set all ${group.label} modules`}
                                    value={
                                        mods.every((m) => levelFor(m) === "write") ? "write"
                                            : mods.every((m) => levelFor(m) === "read") ? "read"
                                                : mods.every((m) => levelFor(m) === "none") ? "none"
                                                    // Mixed: no option is current, so show none
                                                    // as unselected rather than claim a state.
                                                    : ("" as AccessLevel)
                                    }
                                    onChange={(lvl) => setLevels(mods, lvl)}
                                    disabled={disabled}
                                />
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
            <dl className="grid gap-x-4 gap-y-1.5 px-0.5 sm:grid-cols-3">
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
        </div>
    );
}
