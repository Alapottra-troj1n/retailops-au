"use client";

import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, ChevronDown, Download, MoreHorizontal, Search, ShieldCheck, Trash2, Undo2, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { apiDelete, apiPatch } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { ConfirmationModal } from "@/components/ui/confirmation-modal";
import { useConfirm } from "@/components/ui/use-confirm";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useBusinessTimezone } from "@/lib/timezone-context";
import { STATUS_LABEL, assignmentStatus, awaitingSignoff, effectiveDueDate, localDate, type AssignmentStatus, type TrainingAssignment } from "@/lib/training-rules";
import { StatusPill } from "@/components/training/status-pill";
import { TRAINING_HUB_KEY, formatDay, formatStamp, type TrainingHubData } from "@/components/training/types";

type StatusFilter = "" | AssignmentStatus | "awaiting";

interface Row extends TrainingAssignment {
    display: AssignmentStatus;
    /** The due date or, for a refresher, the date the completion runs out. */
    dueBy: string | null;
    awaiting: boolean;
    title: string;
    categoryId: string | null;
}

/**
 * The training dashboard (PDF §7.4, AC8): one row per person with how much of
 * their training is done, overdue and waiting for sign-off. Open a person to
 * see each item, sign it off, change its due date or un-assign it.
 *
 * Worked out in the browser from GET /api/training, with the same status rules
 * the server uses (lib/training-rules.ts).
 */
export function ProgressTab({ data, onAssign }: { data: TrainingHubData; onAssign: (employeeIds?: string[]) => void }) {
    const queryClient = useQueryClient();
    const { businessTimezone } = useBusinessTimezone();
    const [search, setSearch] = useState("");
    const [role, setRole] = useState("");
    const [categoryId, setCategoryId] = useState("");
    const [status, setStatus] = useState<StatusFilter>("");
    const [openPeople, setOpenPeople] = useState<string[]>([]);
    const [dueFor, setDueFor] = useState<Row | null>(null);
    const [removing, setRemoving] = useState<Row | null>(null);
    const [confirm, confirmDialog] = useConfirm();

    const itemById = useMemo(() => new Map(data.items.map(i => [i.item_id, i])), [data.items]);

    // Only current staff, as the server's dashboard does — someone who has left
    // keeps their records but no longer counts towards the totals.
    const rows: Row[] = useMemo(() => {
        const current = new Set(data.staff.map(s => s.employee_id));
        return data.assignments.filter(a => current.has(a.employee_id)).map(a => {
        const item = itemById.get(a.item_id);
        return {
            ...a,
            display: assignmentStatus(a, data.today, item, data.timezone),
            dueBy: effectiveDueDate(a, item, data.timezone),
            awaiting: awaitingSignoff(a, item),
            title: item?.title ?? "Deleted item",
            categoryId: item?.category_id ?? null,
        };
        });
    }, [data.assignments, data.staff, data.today, data.timezone, itemById]);

    const totals = {
        required: rows.length,
        completed: rows.filter(r => r.display === "completed").length,
        overdue: rows.filter(r => r.display === "overdue").length,
        awaiting: rows.filter(r => r.awaiting).length,
    };

    const rowMatches = (r: Row) =>
        (!categoryId || r.categoryId === categoryId) &&
        (!status || (status === "awaiting" ? r.awaiting : r.display === status));
    const filtersOn = !!categoryId || !!status;

    const q = search.trim().toLowerCase();
    const people = data.staff
        .filter(p => (!q || `${p.name} ${p.role_label}`.toLowerCase().includes(q)) &&
            (!role || (role.startsWith("custom:") ? p.custom_role_ids.includes(role.slice(7)) : p.role === role)))
        .map(p => {
            const mine = rows.filter(r => r.employee_id === p.employee_id && rowMatches(r));
            return {
                ...p,
                rows: mine.sort((x, y) => order(x) - order(y) || (x.due_date ?? "9999").localeCompare(y.due_date ?? "9999")),
                completed: mine.filter(r => r.display === "completed").length,
                overdue: mine.filter(r => r.display === "overdue").length,
                awaiting: mine.filter(r => r.awaiting).length,
            };
        })
        .filter(p => p.rows.length > 0 || !filtersOn)
        .sort((x, y) => y.overdue - x.overdue || y.awaiting - x.awaiting || x.name.localeCompare(y.name));

    const refresh = () => queryClient.invalidateQueries({ queryKey: TRAINING_HUB_KEY });
    const patch = useMutation({
        mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) => apiPatch(`/training/assignments/${id}`, body),
        onSuccess: (_r, v) => {
            toast.success(v.body.action === "sign_off" ? "Signed off" : v.body.action === "undo_sign_off" ? "Sign-off removed" : "Due date updated");
            setDueFor(null);
            refresh();
        },
        onError: (err: Error) => toast.error(err.message),
    });
    const remove = useMutation({
        mutationFn: (id: string) => apiDelete(`/training/assignments/${id}`),
        onSuccess: () => { toast.success("Training un-assigned"); setRemoving(null); refresh(); },
        onError: (err: Error) => toast.error(err.message),
    });

    // Training matrix to CSV (PDF §13): one row per person, one column per
    // item, over the people and items the filters show.
    const exportCsv = () => {
        const shownRows = people.flatMap(p => p.rows);
        const itemIds = [...new Set(shownRows.map(r => r.item_id))]
            .sort((x, y) => (itemById.get(x)?.title ?? "").localeCompare(itemById.get(y)?.title ?? ""));
        const cell = (r: Row | undefined) => {
            if (!r) return "";
            const done = r.completed_at ? localDate(r.completed_at, data.timezone) : "";
            if (r.display === "completed") return `Completed ${done}${r.signed_off_at ? " (signed off)" : r.awaiting ? " (awaiting sign-off)" : ""}`;
            if (r.display === "refresher_due") return `Refresher due ${r.dueBy ?? ""}`;
            if (r.display === "overdue") return `Overdue (due ${r.dueBy ?? ""})`;
            return r.dueBy ? `Not started (due ${r.dueBy})` : STATUS_LABEL.not_started;
        };
        const header = ["Name", "Role", "Assigned", "Completed", "Overdue", ...itemIds.map(id => itemById.get(id)?.title ?? "Deleted item")];
        const lines = [header, ...people.map(p => {
            const byItem = new Map(p.rows.map(r => [r.item_id, r]));
            return [p.name, p.role_label, String(p.rows.length), String(p.completed), String(p.overdue), ...itemIds.map(id => cell(byItem.get(id)))];
        })];
        // Quoted, and a leading = + - @ neutralised so a spreadsheet cannot run it as a formula.
        const esc = (v: string) => `"${(/^[=+\-@]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"`;
        const csv = "\uFEFF" + lines.map(l => l.map(esc).join(",")).join("\r\n");
        const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = `training-matrix-${data.today}.csv`;
        link.click();
        URL.revokeObjectURL(url);
    };

    const toggleOpen = (id: string) => setOpenPeople(l => l.includes(id) ? l.filter(x => x !== id) : [...l, id]);
    const pct = totals.required ? Math.round((totals.completed / totals.required) * 100) : 0;

    return (
        <div className="space-y-4">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <StatButton label="Assigned" value={totals.required} active={status === ""} onClick={() => setStatus("")} />
                <StatButton label={`Completed · ${pct}%`} value={totals.completed} tone="success" active={status === "completed"} onClick={() => setStatus(s => s === "completed" ? "" : "completed")} />
                <StatButton label="Overdue" value={totals.overdue} tone={totals.overdue ? "danger" : undefined} active={status === "overdue"} onClick={() => setStatus(s => s === "overdue" ? "" : "overdue")} />
                <StatButton label="Awaiting sign-off" value={totals.awaiting} tone={totals.awaiting ? "warning" : undefined} active={status === "awaiting"} onClick={() => setStatus(s => s === "awaiting" ? "" : "awaiting")} />
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto_auto_auto_auto]">
                <div className="relative">
                    <Search size={15} aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-[hsl(var(--muted-foreground))]" />
                    <input
                        value={search}
                        onChange={e => setSearch(e.target.value)}
                        placeholder="Search people"
                        aria-label="Search people"
                        className="h-11 w-full rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] pl-9 pr-3 text-base placeholder:text-[hsl(var(--muted-foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] sm:h-9 sm:text-sm"
                    />
                </div>
                <NativeSelect value={role} onChange={e => setRole(e.target.value)} aria-label="Role" className="sm:w-40">
                    <option value="">All roles</option>
                    <option value="manager">Managers</option>
                    <option value="supervisor">Supervisors</option>
                    <option value="employee">Employees</option>
                    {data.custom_roles.map(r => <option key={r.role_id} value={`custom:${r.role_id}`}>{r.name}</option>)}
                </NativeSelect>
                <NativeSelect value={categoryId} onChange={e => setCategoryId(e.target.value)} aria-label="Category" className="sm:w-40">
                    <option value="">All categories</option>
                    {data.categories.map(c => <option key={c.category_id} value={c.category_id}>{c.name}</option>)}
                </NativeSelect>
                <NativeSelect value={status} onChange={e => setStatus(e.target.value as StatusFilter)} aria-label="Status" className="sm:w-44">
                    <option value="">Any status</option>
                    <option value="not_started">Not started</option>
                    <option value="refresher_due">Refresher due</option>
                    <option value="overdue">Overdue</option>
                    <option value="completed">Completed</option>
                    <option value="awaiting">Awaiting sign-off</option>
                </NativeSelect>
                <Button variant="outline" className="h-11 sm:h-9" onClick={exportCsv} disabled={people.length === 0}>
                    <Download size={15} aria-hidden="true" /> Export CSV
                </Button>
            </div>

            {data.staff.length === 0 ? (
                <Empty text="No staff with a login yet. Training can be assigned once staff have accounts." />
            ) : people.length === 0 ? (
                <Empty text="Nobody matches these filters." />
            ) : (
                <ul className="overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]">
                    {people.map(p => {
                        const open = openPeople.includes(p.employee_id);
                        const total = p.rows.length;
                        const done = total ? Math.round((p.completed / total) * 100) : 0;
                        return (
                            <li key={p.employee_id} className="border-b border-[hsl(var(--border))] last:border-0">
                                <div className="flex items-center gap-2 px-3 py-2.5 sm:px-4">
                                    <button
                                        type="button"
                                        onClick={() => toggleOpen(p.employee_id)}
                                        aria-expanded={open}
                                        className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
                                    >
                                        <ChevronDown size={16} className={cn("shrink-0 text-[hsl(var(--muted-foreground))] transition-transform", open && "rotate-180")} aria-hidden="true" />
                                        <span className="min-w-0 flex-1">
                                            <span className="block truncate text-sm font-semibold text-[hsl(var(--foreground))]">{p.name}</span>
                                            <span className="block truncate text-xs text-[hsl(var(--muted-foreground))]">{p.role_label}</span>
                                        </span>
                                        {total > 0 ? (
                                            <span className="hidden w-40 items-center gap-2 sm:flex">
                                                <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-[hsl(var(--muted))]" aria-hidden="true">
                                                    <span className={cn("block h-full rounded-full", done === 100 ? "bg-[hsl(var(--success))]" : "bg-[hsl(var(--brand))]")} style={{ width: `${done}%` }} />
                                                </span>
                                                <span className="text-xs font-medium tabular-nums">{p.completed}/{total}</span>
                                            </span>
                                        ) : (
                                            <span className="text-xs text-[hsl(var(--muted-foreground))]">Nothing assigned</span>
                                        )}
                                        <span className="flex shrink-0 gap-1">
                                            {p.overdue > 0 && <span className="rounded-full bg-[hsl(var(--danger-light))] px-2 py-0.5 text-xs font-medium tabular-nums text-[hsl(var(--danger-fg))]">{p.overdue} overdue</span>}
                                            {p.awaiting > 0 && <span className="rounded-full bg-[hsl(var(--warning-light))] px-2 py-0.5 text-xs font-medium tabular-nums text-[hsl(var(--warning-fg))]">{p.awaiting} to sign off</span>}
                                            {total > 0 && <span className="rounded-full bg-[hsl(var(--muted))] px-2 py-0.5 text-xs font-medium tabular-nums sm:hidden">{p.completed}/{total}</span>}
                                        </span>
                                    </button>
                                    {data.can_assign && (
                                        <Button size="icon" variant="ghost" aria-label={`Assign training to ${p.name}`} title="Assign training" onClick={() => onAssign([p.employee_id])}>
                                            <UserPlus size={17} />
                                        </Button>
                                    )}
                                </div>

                                {open && (
                                    p.rows.length === 0 ? (
                                        <p className="border-t border-[hsl(var(--border))]/70 bg-[hsl(var(--muted))]/30 px-4 py-4 text-sm text-[hsl(var(--muted-foreground))]">Nothing assigned{filtersOn ? " that matches these filters" : ""}.</p>
                                    ) : (
                                        <ul className="border-t border-[hsl(var(--border))]/70 bg-[hsl(var(--muted))]/30">
                                            {p.rows.map(r => {
                                                const self = !!data.my_employee_id && data.my_employee_id === r.employee_id;
                                                // Due dates and un-assigning are for training not yet done. A
                                                // refresher's date comes from the completion, not from here.
                                                const notDone = r.status !== "completed";
                                                const hasActions = data.can_assign || (data.can_unassign && notDone);
                                                return (
                                                    <li key={r.assignment_id} className="flex items-center gap-3 border-b border-[hsl(var(--border))]/50 py-2 pl-10 pr-3 last:border-0 sm:pl-11 sm:pr-4">
                                                        <span className="min-w-0 flex-1">
                                                            <span className="block truncate text-sm text-[hsl(var(--foreground))]">{r.title}</span>
                                                            <span className="block truncate text-xs text-[hsl(var(--muted-foreground))]">
                                                                {r.status === "completed"
                                                                    ? `Completed ${formatStamp(r.completed_at, businessTimezone)}${r.signed_off_at ? ` · signed off ${formatStamp(r.signed_off_at, businessTimezone)}` : ""}${r.dueBy ? ` · refresher ${formatDay(r.dueBy)}` : ""}`
                                                                    : r.dueBy ? `Due ${formatDay(r.dueBy)}` : `Assigned ${formatDay(r.assigned_date)}`}
                                                                {r.quiz_score != null && ` · quiz ${r.quiz_score}%`}
                                                                {!r.assigned_by && (r.pack_id ? " · auto-assigned" : " · self-started")}
                                                            </span>
                                                        </span>
                                                        <StatusPill status={r.display} awaitingSignoff={r.awaiting} signedOff={!!r.signed_off_at} />
                                                        {r.awaiting && data.can_assign && !self && (
                                                            <Button size="sm" variant="success" className="hidden sm:inline-flex" loading={patch.isPending && patch.variables?.id === r.assignment_id}
                                                                onClick={() => patch.mutate({ id: r.assignment_id, body: { action: "sign_off" } })}>
                                                                Sign off
                                                            </Button>
                                                        )}
                                                        {hasActions ? (
                                                            <DropdownMenu>
                                                                <DropdownMenuTrigger asChild>
                                                                    <button aria-label={`Actions for ${r.title}`} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--muted))] data-[state=open]:bg-[hsl(var(--muted))]">
                                                                        <MoreHorizontal size={17} aria-hidden="true" />
                                                                    </button>
                                                                </DropdownMenuTrigger>
                                                                <DropdownMenuContent align="end" className="min-w-52">
                                                                    {data.can_assign && r.awaiting && !self && (
                                                                        <DropdownMenuItem className="min-h-10" onSelect={() => patch.mutate({ id: r.assignment_id, body: { action: "sign_off" } })}>
                                                                            <ShieldCheck size={15} aria-hidden="true" /> Sign off
                                                                        </DropdownMenuItem>
                                                                    )}
                                                                    {data.can_assign && r.signed_off_at && (
                                                                        <DropdownMenuItem className="min-h-10" onSelect={async () => {
                                                                            if (!(await confirm({
                                                                                title: `Undo the sign-off for "${r.title}"?`,
                                                                                description: `The sign-off on ${p.name}'s training will be removed. It stays marked as completed.`,
                                                                                confirmLabel: "Undo sign-off",
                                                                                variant: "warning",
                                                                            }))) return;
                                                                            patch.mutate({ id: r.assignment_id, body: { action: "undo_sign_off" } });
                                                                        }}>
                                                                            <Undo2 size={15} aria-hidden="true" /> Undo sign-off
                                                                        </DropdownMenuItem>
                                                                    )}
                                                                    {data.can_assign && notDone && (
                                                                        <DropdownMenuItem className="min-h-10" onSelect={() => setDueFor(r)}>
                                                                            <CalendarClock size={15} aria-hidden="true" /> {r.due_date ? "Change due date" : "Set due date"}
                                                                        </DropdownMenuItem>
                                                                    )}
                                                                    {data.can_unassign && notDone && (
                                                                        <>
                                                                            <DropdownMenuSeparator />
                                                                            <DropdownMenuItem className="min-h-10 text-[hsl(var(--danger-fg))] focus:bg-[hsl(var(--danger-light))] focus:text-[hsl(var(--danger-fg))]" onSelect={() => setRemoving(r)}>
                                                                                <Trash2 size={15} aria-hidden="true" /> Un-assign
                                                                            </DropdownMenuItem>
                                                                        </>
                                                                    )}
                                                                </DropdownMenuContent>
                                                            </DropdownMenu>
                                                        ) : <span className="w-9" aria-hidden="true" />}
                                                    </li>
                                                );
                                            })}
                                        </ul>
                                    )
                                )}
                            </li>
                        );
                    })}
                </ul>
            )}

            <DueDateDialog
                row={dueFor}
                today={data.today}
                saving={patch.isPending}
                onClose={() => setDueFor(null)}
                onSave={(due) => dueFor && patch.mutate({ id: dueFor.assignment_id, body: { action: "set_due_date", due_date: due || null } })}
            />
            <ConfirmationModal
                isOpen={!!removing}
                onClose={() => setRemoving(null)}
                onConfirm={() => removing && remove.mutate(removing.assignment_id)}
                title="Un-assign this training?"
                description={<>&ldquo;{removing?.title}&rdquo; will be taken off their list. You can assign it again later.</>}
                confirmLabel="Un-assign"
                variant="danger"
                isLoading={remove.isPending}
            />
            {confirmDialog}
        </div>
    );
}

/** Overdue first, then awaiting sign-off, to do, done. */
function order(r: Row): number {
    if (r.display === "overdue") return 0;
    if (r.awaiting) return 1;
    if (r.display === "refresher_due") return 2;
    if (r.display === "not_started") return 3;
    return 4;
}

function StatButton({ label, value, tone, active, onClick }: {
    label: string; value: number; tone?: "success" | "danger" | "warning"; active: boolean; onClick: () => void;
}) {
    return (
        <button
            type="button"
            aria-pressed={active}
            onClick={onClick}
            className={cn(
                "rounded-xl border bg-[hsl(var(--card))] px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]",
                active ? "border-[hsl(var(--brand))] ring-1 ring-[hsl(var(--brand))]" : "border-[hsl(var(--border))] hover:bg-[hsl(var(--muted))]/40"
            )}
        >
            <span className={cn(
                "block text-xl font-semibold tabular-nums",
                tone === "success" ? "text-[hsl(var(--success-fg))]" : tone === "danger" ? "text-[hsl(var(--danger-fg))]" : tone === "warning" ? "text-[hsl(var(--warning-fg))]" : "text-[hsl(var(--foreground))]"
            )}>{value}</span>
            <span className="block text-xs text-[hsl(var(--muted-foreground))]">{label}</span>
        </button>
    );
}

function Empty({ text }: { text: string }) {
    return <p className="rounded-xl border border-dashed border-[hsl(var(--border))] px-6 py-10 text-center text-sm text-[hsl(var(--muted-foreground))]">{text}</p>;
}

function DueDateDialog({ row, today, saving, onClose, onSave }: {
    row: Row | null; today: string; saving: boolean; onClose: () => void; onSave: (due: string) => void;
}) {
    const [due, setDue] = useState("");
    const [forId, setForId] = useState<string | null>(null);
    if (row && forId !== row.assignment_id) {
        setForId(row.assignment_id);
        setDue(row.due_date ?? "");
    }
    return (
        <Dialog open={!!row} onOpenChange={(v) => { if (!v) { onClose(); setForId(null); } }}>
            <DialogContent className="sm:max-w-sm">
                <DialogHeader>
                    <DialogTitle>Due date</DialogTitle>
                    <DialogDescription>{row?.title}</DialogDescription>
                </DialogHeader>
                <DialogBody>
                    <Input type="date" label="Due by" min={today} value={due} onChange={e => setDue(e.target.value)} hint="Leave empty for no due date." />
                </DialogBody>
                <DialogFooter>
                    <Button variant="outline" className="h-11 w-full sm:h-10 sm:w-auto" onClick={onClose}>Cancel</Button>
                    <Button className="h-11 w-full sm:h-10 sm:w-auto" disabled={!!due && due < today} loading={saving} onClick={() => onSave(due)}>Save</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
