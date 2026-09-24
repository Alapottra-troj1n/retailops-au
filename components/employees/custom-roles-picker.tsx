"use client";

import React, { useId, useMemo } from "react";
import Link from "next/link";
import { AlertTriangle, Briefcase, Layers, ShieldCheck, User } from "lucide-react";
import { cn } from "@/lib/utils";
import {
    ACCESS_LEVEL_LABELS,
    MAX_CUSTOM_ROLES,
    MODULES,
    MODULE_GROUPS,
    MODULES_BY_GROUP,
    effectiveAccessBreakdown,
    grantedModules,
    type AccessLevel,
    type ModuleKey,
} from "@/lib/permissions/modules";
import type { PermissionMap } from "@/types/database";

/** An owner-defined role, as far as these controls need to know it. */
export interface CustomRoleOption {
    role_id: string;
    name: string;
    permissions?: PermissionMap | null;
}

export type BaseLevel = "employee" | "supervisor" | "manager" | "custom";

const BASE_LABEL: Record<string, string> = {
    employee: "Employee",
    supervisor: "Supervisor",
    manager: "Manager",
    custom: "Custom roles only",
};

// ─────────────────────────── Base level ───────────────────────────

const BASE_LEVELS: { value: BaseLevel; title: string; detail: string; icon: React.ReactNode }[] = [
    {
        value: "employee",
        title: "Employee",
        detail: "Their own shifts, hours, leave and availability.",
        icon: <User size={18} aria-hidden="true" />,
    },
    {
        value: "supervisor",
        title: "Supervisor",
        detail: "Sees every roster and can mark attendance by hand.",
        icon: <ShieldCheck size={18} aria-hidden="true" />,
    },
    {
        value: "manager",
        title: "Manager",
        detail: "Runs the floor: rosters, the team, approvals and orders.",
        icon: <Briefcase size={18} aria-hidden="true" />,
    },
    {
        value: "custom",
        title: "Custom roles only",
        detail: "Nothing built in — only what their roles below allow.",
        icon: <Layers size={18} aria-hidden="true" />,
    },
];

interface BaseLevelPickerProps {
    value: string;
    onChange: (value: BaseLevel) => void;
    /** Levels that cannot be chosen right now (an invited or deactivated person). */
    isDisabled?: (value: BaseLevel) => boolean;
}

/**
 * The person's built-in access level, as four explained choices.
 *
 * A dropdown hid the one thing the owner needs to weigh — what each level
 * actually lets someone do — behind a click, and read the same for "Manager"
 * as for "Employee". Laid out, the four options can be compared at a glance.
 * A native radio group underneath, so arrow keys, focus and screen readers
 * work the way they do everywhere else.
 */
export function BaseLevelPicker({ value, onChange, isDisabled }: BaseLevelPickerProps) {
    const name = useId();
    return (
        <fieldset>
            <legend className="sr-only">Access level</legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
                {BASE_LEVELS.map((level) => {
                    const selected = value === level.value;
                    const disabled = !selected && !!isDisabled?.(level.value);
                    return (
                        <label
                            key={level.value}
                            className={cn(
                                "relative flex cursor-pointer gap-3 rounded-lg border bg-[hsl(var(--card))] p-3.5 transition-colors",
                                "has-focus-visible:ring-2 has-focus-visible:ring-[hsl(var(--brand))]/25 has-focus-visible:ring-offset-2",
                                selected
                                    ? "border-[hsl(var(--brand))] bg-[hsl(var(--brand-light))]"
                                    : "border-[hsl(var(--border))] hover:border-[hsl(var(--brand))]/40 hover:bg-[hsl(var(--muted))]/40",
                                disabled && "cursor-not-allowed opacity-50 hover:border-[hsl(var(--border))] hover:bg-[hsl(var(--card))]"
                            )}
                        >
                            <input
                                type="radio"
                                name={name}
                                value={level.value}
                                checked={selected}
                                disabled={disabled}
                                onChange={() => onChange(level.value)}
                                className="sr-only"
                            />
                            <span
                                className={cn(
                                    "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg",
                                    selected
                                        ? "bg-[hsl(var(--brand))] text-white"
                                        : "bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))]"
                                )}
                            >
                                {level.icon}
                            </span>
                            <span className="min-w-0">
                                <span
                                    className={cn(
                                        "block text-sm font-semibold",
                                        selected ? "text-[hsl(var(--brand))]" : "text-[hsl(var(--foreground))]"
                                    )}
                                >
                                    {level.title}
                                </span>
                                <span className="mt-0.5 block text-xs leading-snug text-[hsl(var(--muted-foreground))]">
                                    {level.detail}
                                </span>
                            </span>
                        </label>
                    );
                })}
            </div>
        </fieldset>
    );
}

// ─────────────────────────── Level meter ───────────────────────────

const LEVEL_STEPS: Record<AccessLevel, number> = { none: 0, read: 1, edit: 2, write: 3 };

/**
 * A level as three steps plus its words. The steps make "Full access" and
 * "View only" different shapes, so a column of them can be scanned without
 * reading every label; the words keep it unambiguous and readable aloud.
 */
function LevelMeter({ level }: { level: AccessLevel }) {
    const steps = LEVEL_STEPS[level];
    return (
        <span className="inline-flex items-center gap-2">
            <span className="flex items-end gap-0.5" aria-hidden="true">
                {[1, 2, 3].map((step) => (
                    <span
                        key={step}
                        className={cn(
                            "w-1.5 rounded-sm",
                            step === 1 ? "h-2" : step === 2 ? "h-2.5" : "h-3",
                            step <= steps ? "bg-[hsl(var(--foreground))]" : "bg-[hsl(var(--border))]"
                        )}
                    />
                ))}
            </span>
            <span className="w-22 text-xs font-medium text-[hsl(var(--foreground))]">
                {ACCESS_LEVEL_LABELS[level]}
            </span>
        </span>
    );
}

// ─────────────────────────── Custom roles ───────────────────────────

interface CustomRolesPickerProps {
    /** Every active role in the business (GET /api/roles). */
    roles: CustomRoleOption[] | undefined;
    /** Selected role ids, primary first. */
    value: string[];
    primaryId: string | null;
    onChange: (roleIds: string[], primaryId: string | null) => void;
    /** The person's base level. 'custom' means these roles are all they have. */
    baseRole: string;
    /**
     * Roles held that the list cannot offer — deleted or deactivated since they
     * were assigned. Shown so the owner can see and remove them.
     */
    heldNames?: Record<string, string>;
    /** No new roles can be added (an invited or deactivated person). */
    lockAdding?: boolean;
    className?: string;
}

/** "Roster, Sales and Visitor Log" — what a role opens, in a line. */
function summarise(permissions: PermissionMap | null | undefined): string {
    const labels = grantedModules(permissions).map((key) => MODULES[key].label);
    if (labels.length === 0) return "Opens nothing yet";
    if (labels.length <= 3) return labels.join(", ").replace(/, ([^,]*)$/, " and $1");
    return `${labels.slice(0, 3).join(", ")} and ${labels.length - 3} more`;
}

/**
 * The custom roles a person holds, and what the combination lets them open.
 *
 * Each role is a row that says what it opens, so choosing one is a decision
 * about access rather than about a name. Ticking selects; the Primary radio —
 * shown once two or more are held — picks the name they are shown under.
 *
 * Underneath, the result: every module the roles open, grouped the way the
 * Roles screen groups them, each with its level and, when roles overlap, which
 * role supplies it. Roles merge most-permissive-wins, which is simple to state
 * and easy to lose track of with three roles, so the owner sees the outcome
 * before saving rather than reasoning it out.
 */
export function CustomRolesPicker({
    roles,
    value,
    primaryId,
    onChange,
    baseRole,
    heldNames = {},
    lockAdding = false,
    className,
}: CustomRolesPickerProps) {
    const primaryName = useId();
    const isCustomOnly = baseRole === "custom";
    const atLimit = value.length >= MAX_CUSTOM_ROLES;
    const effectivePrimary = primaryId ?? value[0] ?? null;

    const options = useMemo(() => {
        const live = (roles ?? []).map((r) => ({ ...r, unavailable: false }));
        const missing = value
            .filter((id) => !live.some((r) => r.role_id === id))
            .map((id) => ({ role_id: id, name: heldNames[id] ?? "Unavailable role", permissions: null, unavailable: true }));
        return [...live, ...missing];
    }, [roles, value, heldNames]);

    const selectedRoles = useMemo(
        () =>
            value
                .map((id) => options.find((o) => o.role_id === id))
                .filter((r): r is (typeof options)[number] => !!r && !r.unavailable),
        [value, options]
    );

    const breakdown = useMemo(
        () => effectiveAccessBreakdown(selectedRoles.map((r) => ({ name: r.name, permissions: r.permissions }))),
        [selectedRoles]
    );
    const byModule = useMemo(() => new Map(breakdown.map((row) => [row.module, row])), [breakdown]);

    const toggle = (roleId: string) => {
        if (value.includes(roleId)) {
            const next = value.filter((id) => id !== roleId);
            onChange(next, effectivePrimary === roleId ? next[0] ?? null : effectivePrimary);
        } else {
            if (atLimit || lockAdding) return;
            const next = [...value, roleId];
            onChange(next, effectivePrimary ?? roleId);
        }
    };

    const makePrimary = (roleId: string) => {
        onChange([roleId, ...value.filter((id) => id !== roleId)], roleId);
    };

    return (
        <div className={cn("space-y-6", className)}>
            <div className="space-y-3">
                <div className="flex items-baseline justify-between gap-3">
                    <div>
                        <h4 className="text-sm font-semibold text-[hsl(var(--foreground))]">
                            {isCustomOnly ? "Custom roles" : `Extra access on top of ${BASE_LABEL[baseRole] ?? "their level"}`}
                            {isCustomOnly && <span className="ml-0.5 text-[hsl(var(--danger))]">*</span>}
                        </h4>
                        <p className="text-xs text-[hsl(var(--muted-foreground))]">
                            {isCustomOnly
                                ? "Everything this person can open comes from these roles."
                                : "Optional. Each role adds the modules it opens; it never takes any away."}
                        </p>
                    </div>
                    <span
                        className={cn(
                            "shrink-0 text-xs tabular-nums",
                            atLimit ? "font-semibold text-[hsl(var(--foreground))]" : "text-[hsl(var(--muted-foreground))]"
                        )}
                    >
                        {value.length} of {MAX_CUSTOM_ROLES}
                    </span>
                </div>

                {options.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-[hsl(var(--border))] px-4 py-5 text-center">
                        <p className="text-sm font-medium text-[hsl(var(--foreground))]">No custom roles yet</p>
                        <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
                            A role is a named set of modules, like &ldquo;Head Chef&rdquo; or &ldquo;Bookkeeper&rdquo;.{" "}
                            <Link href="/owner/settings/roles/new" className="font-semibold text-[hsl(var(--brand))] underline-offset-2 hover:underline">
                                Create one
                            </Link>
                        </p>
                    </div>
                ) : (
                    <ul className="divide-y divide-[hsl(var(--border))] overflow-hidden rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))]">
                        {options.map((role) => {
                            const selected = value.includes(role.role_id);
                            const isPrimary = selected && effectivePrimary === role.role_id;
                            const disabled = !selected && (atLimit || lockAdding || role.unavailable);
                            return (
                                <li
                                    key={role.role_id}
                                    className={cn(
                                        "flex items-center gap-3 px-3.5 py-3 transition-colors",
                                        selected && "bg-[hsl(var(--brand-light))]/60"
                                    )}
                                >
                                    <label
                                        className={cn(
                                            "flex min-w-0 flex-1 cursor-pointer items-center gap-3",
                                            disabled && "cursor-not-allowed opacity-50"
                                        )}
                                    >
                                        <input
                                            type="checkbox"
                                            checked={selected}
                                            disabled={disabled}
                                            onChange={() => toggle(role.role_id)}
                                            className="h-4 w-4 shrink-0 cursor-pointer rounded accent-[hsl(var(--brand))] disabled:cursor-not-allowed"
                                        />
                                        <span className="min-w-0">
                                            <span
                                                className={cn(
                                                    "block truncate text-sm font-semibold text-[hsl(var(--foreground))]",
                                                    role.unavailable && "line-through"
                                                )}
                                            >
                                                {role.name}
                                            </span>
                                            <span className="block truncate text-xs text-[hsl(var(--muted-foreground))]">
                                                {role.unavailable ? "Deleted since it was assigned — untick to remove" : summarise(role.permissions)}
                                            </span>
                                        </span>
                                    </label>
                                    {selected && value.length > 1 && (
                                        <label
                                            className={cn(
                                                "flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium transition-colors",
                                                isPrimary
                                                    ? "bg-[hsl(var(--brand))] text-white"
                                                    : "text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--muted))] hover:text-[hsl(var(--foreground))]",
                                                "has-focus-visible:ring-2 has-focus-visible:ring-[hsl(var(--brand))]/30"
                                            )}
                                        >
                                            <input
                                                type="radio"
                                                name={primaryName}
                                                checked={isPrimary}
                                                onChange={() => makePrimary(role.role_id)}
                                                className="sr-only"
                                                aria-label={`Make ${role.name} the primary role`}
                                            />
                                            {isPrimary ? "Primary" : "Make primary"}
                                        </label>
                                    )}
                                </li>
                            );
                        })}
                    </ul>
                )}

                {value.length > 1 && (
                    <p className="text-xs text-[hsl(var(--muted-foreground))]">
                        The primary role is the name this person is shown under
                        {isCustomOnly ? ", and the address their pages use" : ""}.
                    </p>
                )}
                {atLimit && !lockAdding && (
                    <p className="text-xs text-[hsl(var(--muted-foreground))]">
                        That&rsquo;s the most one person can hold. Untick one to choose another.
                    </p>
                )}
                {lockAdding && (
                    <p className="flex items-start gap-1.5 text-xs font-medium text-[hsl(var(--warning-fg))]">
                        <AlertTriangle size={13} className="mt-px shrink-0" aria-hidden="true" />
                        Roles can be removed from this person, but not added until they are active.
                    </p>
                )}
            </div>

            {selectedRoles.length > 0 && (
                <div className="space-y-3">
                    <div>
                        <h4 className="text-sm font-semibold text-[hsl(var(--foreground))]">What they can open</h4>
                        <p className="text-xs text-[hsl(var(--muted-foreground))]">
                            {isCustomOnly
                                ? "This is everything. Anything not listed stays hidden from them."
                                : `From these roles, in addition to everything ${BASE_LABEL[baseRole] ?? "their level"} already has.`}
                        </p>
                    </div>

                    {breakdown.length === 0 ? (
                        <p className="rounded-lg border border-dashed border-[hsl(var(--border))] px-4 py-4 text-xs text-[hsl(var(--muted-foreground))]">
                            {selectedRoles.length === 1 ? "This role doesn't" : "These roles don't"} open any modules yet. Set what{" "}
                            {selectedRoles.length === 1 ? "it opens" : "they open"} in{" "}
                            <Link href="/owner/settings/roles" className="font-semibold text-[hsl(var(--brand))] underline-offset-2 hover:underline">
                                Settings &rarr; Roles
                            </Link>
                            .
                        </p>
                    ) : (
                        <div className="overflow-hidden rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))]">
                            {MODULE_GROUPS.map((group) => {
                                const rows = MODULES_BY_GROUP[group.key]
                                    .map((key: ModuleKey) => byModule.get(key))
                                    .filter((row): row is NonNullable<typeof row> => !!row);
                                if (rows.length === 0) return null;
                                return (
                                    <div key={group.key} className="border-t border-[hsl(var(--border))] first:border-t-0">
                                        <p className="bg-[hsl(var(--muted))]/50 px-3.5 py-1.5 text-xs font-semibold text-[hsl(var(--muted-foreground))]">
                                            {group.label}
                                        </p>
                                        <ul className="divide-y divide-[hsl(var(--border))]">
                                            {rows.map((row) => (
                                                <li
                                                    key={row.module}
                                                    className="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-0.5 px-3.5 py-2.5 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,11rem)]"
                                                >
                                                    <span className="truncate text-sm font-medium text-[hsl(var(--foreground))]">
                                                        {MODULES[row.module].label}
                                                    </span>
                                                    <LevelMeter level={row.level} />
                                                    {selectedRoles.length > 1 && (
                                                        <span className="col-span-2 truncate text-xs text-[hsl(var(--muted-foreground))] sm:col-span-1 sm:text-right">
                                                            from {row.grantedBy.join(" & ")}
                                                        </span>
                                                    )}
                                                </li>
                                            ))}
                                        </ul>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            )}

            <p className="text-xs text-[hsl(var(--muted-foreground))]">
                What each role opens is set in{" "}
                <Link href="/owner/settings/roles" className="font-semibold text-[hsl(var(--brand))] underline-offset-2 hover:underline">
                    Settings &rarr; Roles
                </Link>
                . Where roles overlap, the higher level wins.
            </p>
        </div>
    );
}
