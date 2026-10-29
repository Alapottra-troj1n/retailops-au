"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Search, UserCheck, Users } from "lucide-react";
import { cn } from "@/lib/utils";
import { apiGet } from "@/lib/api-client";
import { useAuth } from "@/hooks/use-auth";
import { useStartImpersonation } from "@/hooks/use-start-impersonation";
import { Button } from "@/components/ui/button";
import {
    Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "@/components/ui/dialog";

interface ImpersonationCandidate {
    employee_id: string;
    user_id: string | null;
    first_name: string | null;
    last_name: string | null;
    email: string | null;
    role: string | null;
    role_title: string | null;
    status: string | null;
    role_name?: string | null;
    custom_roles?: { name: string }[] | null;
}

/** Same wording as the Access column on the Employees page. */
function accessLabel(row: ImpersonationCandidate): string {
    if (row.role === "manager") return "Business Manager";
    if (row.role === "supervisor") return "Supervisor";
    const names = (row.custom_roles ?? []).map((r) => r.name).filter(Boolean);
    if (names.length > 0) return names.length > 2 ? `${names[0]} +${names.length - 1}` : names.join(" + ");
    if (row.role === "custom") return row.role_name || "Custom Role";
    return "Staff";
}

function initialsOf(row: ImpersonationCandidate): string {
    return `${row.first_name?.[0] ?? ""}${row.last_name?.[0] ?? ""}`.toUpperCase() || "?";
}

interface ImpersonatePickerDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
}

/**
 * Owner-only picker opened from the profile menu.
 *
 * Lists every active person who has a login (only they can be impersonated,
 * see /api/impersonate/start), lets the owner search and pick one, and then
 * starts a read-only impersonation session as that person.
 */
export function ImpersonatePickerDialog({ open, onOpenChange }: ImpersonatePickerDialogProps) {
    const { user } = useAuth();
    const { startImpersonation, isStarting } = useStartImpersonation();
    const [search, setSearch] = useState("");
    const [selected, setSelected] = useState<ImpersonationCandidate | null>(null);

    // Clear the search and pick on close, so reopening never confirms a stale choice.
    const close = () => {
        setSearch("");
        setSelected(null);
        onOpenChange(false);
    };

    const { data, isLoading, isError } = useQuery({
        queryKey: ["employees", "impersonation-candidates"],
        queryFn: () => apiGet<ImpersonationCandidate[]>("/employees?status=active"),
        enabled: open && user?.role === "owner",
        staleTime: 30_000,
    });

    const candidates = useMemo(() => {
        const rows = Array.isArray(data) ? data : [];
        return rows
            .filter((r) => r.user_id && r.user_id !== user?.user_id && r.status === "active")
            .sort((a, b) =>
                `${a.first_name ?? ""} ${a.last_name ?? ""}`.localeCompare(`${b.first_name ?? ""} ${b.last_name ?? ""}`)
            );
    }, [data, user?.user_id]);

    const filtered = useMemo(() => {
        const q = search.trim().toLowerCase();
        if (!q) return candidates;
        return candidates.filter((r) =>
            [r.first_name, r.last_name, r.email, r.role_title, accessLabel(r)]
                .filter(Boolean)
                .some((v) => v!.toLowerCase().includes(q))
        );
    }, [candidates, search]);

    const handleConfirm = async () => {
        if (!selected?.user_id) return;
        const ok = await startImpersonation(selected.user_id);
        if (ok) close();
    };

    return (
        <Dialog open={open} onOpenChange={(next) => { if (!next && !isStarting) close(); }}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        <span className="flex h-8 w-8 items-center justify-center rounded-full bg-amber-100 dark:bg-amber-900/40">
                            <UserCheck size={16} className="text-amber-600 dark:text-amber-400" />
                        </span>
                        Impersonate User
                    </DialogTitle>
                    <DialogDescription className="pt-1">
                        Choose who to view the system as. Write actions are blocked while impersonating.
                    </DialogDescription>
                </DialogHeader>

                <div className="flex flex-col gap-3 py-2">
                    <div className="relative">
                        <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[hsl(var(--muted-foreground))]" />
                        <input
                            autoFocus
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                            placeholder="Search by name, email or role"
                            className="h-10 w-full rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] pl-9 pr-3 text-sm text-[hsl(var(--foreground))] placeholder:text-[hsl(var(--muted-foreground))] focus:outline-none focus:ring-2 focus:ring-[hsl(var(--ring))]"
                            id="impersonate-search"
                        />
                    </div>

                    <div className="max-h-72 overflow-y-auto rounded-lg border border-[hsl(var(--border))]">
                        {isLoading ? (
                            <div className="space-y-2 p-3">
                                {[0, 1, 2].map((i) => (
                                    <div key={i} className="h-12 animate-pulse rounded-md bg-[hsl(var(--muted))]" />
                                ))}
                            </div>
                        ) : isError ? (
                            <p className="p-6 text-center text-sm text-red-500">
                                Couldn&apos;t load your team. Please close this and try again.
                            </p>
                        ) : filtered.length === 0 ? (
                            <div className="flex flex-col items-center gap-2 p-6 text-center text-sm text-[hsl(var(--muted-foreground))]">
                                <Users size={20} />
                                {candidates.length === 0
                                    ? "No active team members with a login yet."
                                    : "No one matches your search."}
                            </div>
                        ) : (
                            <ul role="listbox" aria-label="Team members">
                                {filtered.map((row) => {
                                    const isSelected = selected?.employee_id === row.employee_id;
                                    return (
                                        <li key={row.employee_id}>
                                            <button
                                                type="button"
                                                role="option"
                                                aria-selected={isSelected}
                                                onClick={() => setSelected(row)}
                                                className={cn(
                                                    "flex w-full items-center gap-3 border-b border-[hsl(var(--border))] px-3 py-2.5 text-left transition-colors last:border-b-0",
                                                    isSelected
                                                        ? "bg-amber-50 dark:bg-amber-900/20"
                                                        : "hover:bg-[hsl(var(--muted))]"
                                                )}
                                            >
                                                <span className={cn(
                                                    "flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-bold",
                                                    isSelected
                                                        ? "bg-amber-500 text-white"
                                                        : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                                )}>
                                                    {initialsOf(row)}
                                                </span>
                                                <span className="min-w-0 flex-1">
                                                    <span className="block truncate text-sm font-semibold text-[hsl(var(--foreground))]">
                                                        {row.first_name} {row.last_name}
                                                    </span>
                                                    <span className="block truncate text-xs text-[hsl(var(--muted-foreground))]">
                                                        {accessLabel(row)} · {row.role_title || "No Job Title"}
                                                    </span>
                                                </span>
                                            </button>
                                        </li>
                                    );
                                })}
                            </ul>
                        )}
                    </div>

                    {selected && (
                        <div className="flex items-start gap-2 rounded-lg bg-amber-100/70 p-2.5 text-xs text-amber-700 dark:bg-amber-900/30 dark:text-amber-300">
                            <AlertTriangle size={13} className="mt-0.5 shrink-0" />
                            <span>
                                You will see the system exactly as {selected.first_name} sees it. No changes
                                you make will be saved.
                            </span>
                        </div>
                    )}
                </div>

                <DialogFooter>
                    <Button variant="outline" onClick={close} disabled={isStarting}>
                        Cancel
                    </Button>
                    <Button
                        onClick={handleConfirm}
                        loading={isStarting}
                        disabled={!selected?.user_id || isStarting}
                        className="bg-amber-500 hover:bg-amber-600 text-white shadow-md shadow-amber-500/30 border-0"
                        id="confirm-impersonate-picker-btn"
                    >
                        <UserCheck size={16} />
                        {selected ? `View as ${selected.first_name}` : "Select a person"}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
