"use client";

import { Check } from "lucide-react";
import { cn } from "@/lib/utils";
import type { AudienceRole } from "@/lib/training-rules";

export const BUILT_IN_ROLES: { role: AudienceRole; label: string }[] = [
    { role: "manager", label: "Managers" },
    { role: "supervisor", label: "Supervisors" },
    { role: "employee", label: "Employees" },
];

/** Built-in and custom roles as toggle chips. Nothing chosen = everyone. */
export function RoleChips({
    roles, customRoleIds, customRoles, onRoles, onCustomRoles,
}: {
    roles: AudienceRole[];
    customRoleIds: string[];
    customRoles: { role_id: string; name: string }[];
    onRoles: (r: AudienceRole[]) => void;
    onCustomRoles: (ids: string[]) => void;
}) {
    const toggle = <T,>(list: T[], v: T) => list.includes(v) ? list.filter(x => x !== v) : [...list, v];
    return (
        <div className="flex flex-wrap gap-2">
            {BUILT_IN_ROLES.map(r => (
                <Chip key={r.role} active={roles.includes(r.role)} label={r.label} onClick={() => onRoles(toggle(roles, r.role))} />
            ))}
            {customRoles.map(r => (
                <Chip key={r.role_id} active={customRoleIds.includes(r.role_id)} label={r.name} onClick={() => onCustomRoles(toggle(customRoleIds, r.role_id))} />
            ))}
        </div>
    );
}

export function Chip({ active, label, onClick, count }: { active: boolean; label: string; onClick: () => void; count?: number }) {
    return (
        <button
            type="button"
            aria-pressed={active}
            onClick={onClick}
            className={cn(
                "inline-flex min-h-10 items-center gap-2 rounded-full border px-3.5 text-sm font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]",
                active ? "border-[hsl(var(--brand))] bg-[hsl(var(--brand))]/10 text-[hsl(var(--brand))]" : "border-[hsl(var(--border))] text-[hsl(var(--foreground))] hover:bg-[hsl(var(--muted))]/60"
            )}
        >
            {active && <Check size={14} aria-hidden="true" />}
            {label}
            {count !== undefined && <span className={cn("tabular-nums text-xs", active ? "text-[hsl(var(--brand))]/80" : "text-[hsl(var(--muted-foreground))]")}>{count}</span>}
        </button>
    );
}

/** "Everyone", or the chosen role names. */
export function describeRoles(
    target: { roles: string[]; custom_role_ids: string[] },
    customRoles: { role_id: string; name: string }[]
): string {
    const names = [
        ...BUILT_IN_ROLES.filter(r => target.roles.includes(r.role)).map(r => r.label),
        ...customRoles.filter(r => target.custom_role_ids.includes(r.role_id)).map(r => r.name),
    ];
    return names.length === 0 ? "Everyone" : names.join(", ");
}
