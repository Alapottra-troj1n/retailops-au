"use client";

import React from "react";
import { cn } from "@/lib/utils";
import { Eye, Pencil, Ban } from "lucide-react";
import {
    GRANTABLE_MODULES,
    MODULES,
    type AccessLevel,
    type ModuleKey,
    type PermissionMap,
} from "@/lib/permissions/modules";

/**
 * The module × access-level grid an owner ticks when defining a role.
 *
 * Rendered as three mutually-exclusive buttons per row rather than a checkbox
 * pair, because "read" and "write" are levels rather than independent flags —
 * write always implies read (see hasAccess), and a checkbox UI would let an
 * owner tick write-without-read and reasonably expect it to mean something.
 *
 * Deliberately uses plain buttons and a `useState` object in the parent: this
 * repo has no components/ui/checkbox.tsx, no components/ui/form.tsx, and no zod,
 * and react-hook-form is installed but imported nowhere. Matching the house
 * convention (see components/compliance/form-builder.tsx) beats introducing a
 * fourth form idiom for one screen.
 */

const LEVELS: { value: AccessLevel; label: string; icon: React.ReactNode; hint: string }[] = [
    { value: "none", label: "None", icon: <Ban size={14} />, hint: "Hidden entirely" },
    { value: "read", label: "Read", icon: <Eye size={14} />, hint: "Can view, cannot change" },
    { value: "write", label: "Write", icon: <Pencil size={14} />, hint: "Can view and change" },
];

interface RolePermissionMatrixProps {
    value: PermissionMap;
    onChange: (next: PermissionMap) => void;
    disabled?: boolean;
}

export function RolePermissionMatrix({ value, onChange, disabled }: RolePermissionMatrixProps) {
    const levelFor = (mod: ModuleKey): AccessLevel => value[mod] ?? "none";

    const setLevel = (mod: ModuleKey, level: AccessLevel) => {
        const next = { ...value };
        // Absent means none — keep the stored blob to real grants only, so it
        // matches exactly what the API stores after normalisePermissions().
        if (level === "none") {
            delete next[mod];
        } else {
            next[mod] = level;
        }
        onChange(next);
    };

    const grantedCount = GRANTABLE_MODULES.filter((m) => levelFor(m) !== "none").length;

    return (
        <div className="space-y-3">
            <div className="flex items-center justify-between">
                <p className="text-sm font-medium text-[hsl(var(--foreground))]">Module access</p>
                <p className="text-xs text-[hsl(var(--muted-foreground))]">
                    {grantedCount} of {GRANTABLE_MODULES.length} granted
                </p>
            </div>

            <div className="rounded-xl border border-[hsl(var(--border))] divide-y divide-[hsl(var(--border))]">
                {GRANTABLE_MODULES.map((mod) => {
                    const current = levelFor(mod);
                    return (
                        <div
                            key={mod}
                            className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
                        >
                            <div className="min-w-0">
                                <p className="text-sm font-medium text-[hsl(var(--foreground))]">
                                    {MODULES[mod].label}
                                </p>
                                <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                    {MODULES[mod].description}
                                </p>
                            </div>

                            <div
                                className="flex shrink-0 rounded-lg border border-[hsl(var(--border))] p-0.5"
                                role="radiogroup"
                                aria-label={`${MODULES[mod].label} access level`}
                            >
                                {LEVELS.map((lvl) => {
                                    const active = current === lvl.value;
                                    return (
                                        <button
                                            key={lvl.value}
                                            type="button"
                                            role="radio"
                                            aria-checked={active}
                                            disabled={disabled}
                                            title={lvl.hint}
                                            onClick={() => setLevel(mod, lvl.value)}
                                            className={cn(
                                                "flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors",
                                                "disabled:cursor-not-allowed disabled:opacity-50",
                                                active
                                                    ? "bg-[hsl(var(--brand))] text-white"
                                                    : "text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--muted))]"
                                            )}
                                        >
                                            {lvl.icon}
                                            {lvl.label}
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    );
                })}
            </div>

            <p className="text-xs text-[hsl(var(--muted-foreground))]">
                Settings and the Audit Log are never available to a custom role — a role that can
                edit roles could grant itself anything.
            </p>
        </div>
    );
}
