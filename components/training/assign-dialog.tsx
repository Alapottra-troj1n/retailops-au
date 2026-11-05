"use client";

import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Search, Send, Users } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { apiPost } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { selectRecipients } from "@/lib/staff-messages-rules";
import type { AudienceRole, TrainingItem, TrainingPack } from "@/lib/training-rules";
import { CONTENT_ICON } from "@/components/training/content-icon";
import { BUILT_IN_ROLES, Chip } from "@/components/training/role-chips";
import { TRAINING_HUB_KEY, type TrainingStaff } from "@/components/training/types";

type What = "items" | "pack";
type Who = "all" | "roles" | "people";

const groupLabel = "text-[10px] font-black uppercase tracking-wider text-[hsl(var(--muted-foreground))]";

export interface AssignPreset {
    itemIds?: string[];
    packId?: string;
    employeeIds?: string[];
}

/**
 * Assign training items or a whole pack to everyone, to roles, or to chosen
 * people, with an optional due date (PDF §7.2, AC6, AC7). Anyone who already
 * has an item is skipped by the server, never given it twice.
 */
export function AssignDialog({
    open, preset, items, packs, staff, customRoles, today, onClose,
}: {
    open: boolean;
    preset: AssignPreset | null;
    items: TrainingItem[];
    packs: TrainingPack[];
    staff: TrainingStaff[];
    customRoles: { role_id: string; name: string }[];
    today: string;
    onClose: () => void;
}) {
    const queryClient = useQueryClient();
    const activeItems = items.filter(i => i.is_active);
    const activePacks = packs.filter(p => p.is_active);

    // Mounted fresh for each open, starting from what was pressed: an item, a pack or a person.
    const [what, setWhat] = useState<What>(preset?.packId ? "pack" : "items");
    const [itemIds, setItemIds] = useState<string[]>(preset?.itemIds ?? []);
    const [packId, setPackId] = useState(preset?.packId ?? "");
    const [who, setWho] = useState<Who>("people");
    const [roles, setRoles] = useState<AudienceRole[]>([]);
    const [customRoleIds, setCustomRoleIds] = useState<string[]>([]);
    const [people, setPeople] = useState<string[]>(preset?.employeeIds ?? []);
    const [itemSearch, setItemSearch] = useState("");
    const [peopleSearch, setPeopleSearch] = useState("");
    const [due, setDue] = useState("");

    const audience = who === "all" ? { type: "all" as const }
        : who === "roles" ? { type: "roles" as const, roles, custom_role_ids: customRoleIds }
        : { type: "people" as const, employee_ids: people };

    const reach = useMemo(() => selectRecipients(
        staff.map(s => ({ employee_id: s.employee_id, user_id: s.employee_id, role: s.role, custom_role_ids: s.custom_role_ids })),
        audience,
        null
    ).length,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [staff, who, roles, customRoleIds, people]);

    const roleCount = (r: AudienceRole) => staff.filter(s => s.role === r).length;
    const customCount = (id: string) => staff.filter(s => s.custom_role_ids.includes(id)).length;
    const toggle = <T,>(list: T[], v: T, set: (l: T[]) => void) => set(list.includes(v) ? list.filter(x => x !== v) : [...list, v]);

    const iq = itemSearch.trim().toLowerCase();
    const shownItems = activeItems.filter(i => !iq || i.title.toLowerCase().includes(iq));
    const pq = peopleSearch.trim().toLowerCase();
    const shownPeople = staff.filter(p => !pq || `${p.name} ${p.role_label}`.toLowerCase().includes(pq));
    const chosenPack = activePacks.find(p => p.pack_id === packId);
    const itemCount = what === "pack" ? (chosenPack?.item_ids.filter(id => activeItems.some(i => i.item_id === id)).length ?? 0) : itemIds.length;

    const save = useMutation({
        mutationFn: () => apiPost<{ created: number; skipped: number }>("/training/assign", {
            ...(what === "pack" ? { pack_id: packId } : { item_ids: itemIds }),
            audience,
            due_date: due || null,
        }),
        onSuccess: (res) => {
            toast.success(res.skipped > 0 ? `Assigned ${res.created} — ${res.skipped} already had it` : `Assigned ${res.created}`);
            queryClient.invalidateQueries({ queryKey: TRAINING_HUB_KEY });
            onClose();
        },
        onError: (err: Error) => toast.error(err.message),
    });

    const problem =
        what === "items" && itemIds.length === 0 ? "Choose training" :
        what === "pack" && !packId ? "Choose a pack" :
        reach === 0 ? (who === "people" ? "Choose people" : who === "roles" ? "Choose a role with people in it" : "Nobody to assign to") :
        due && due < today ? "Due date is in the past" : null;

    return (
        <Dialog open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
            <DialogContent variant="sheet" className="sm:max-w-xl">
                <DialogHeader>
                    <DialogTitle>Assign training</DialogTitle>
                    <DialogDescription>It shows up on their My Training page.</DialogDescription>
                </DialogHeader>

                <DialogBody className="space-y-6">
                    <fieldset>
                        <legend className={groupLabel}>What</legend>
                        <Segmented value={what} onChange={setWhat} options={[["items", "Training items"], ["pack", "A pack"]]} label="What to assign" />

                        {what === "items" ? (
                            <div className="mt-3 overflow-hidden rounded-lg border border-[hsl(var(--border))]">
                                <SearchBox value={itemSearch} onChange={setItemSearch} placeholder="Search training" />
                                <ul className="max-h-56 overflow-y-auto overscroll-contain">
                                    {shownItems.length === 0 && <li className="px-3 py-4 text-center text-sm text-[hsl(var(--muted-foreground))]">{activeItems.length === 0 ? "There are no active training items yet." : "Nothing matches."}</li>}
                                    {shownItems.map(i => {
                                        const Icon = CONTENT_ICON[i.content_type];
                                        const checked = itemIds.includes(i.item_id);
                                        return (
                                            <li key={i.item_id} className="border-b border-[hsl(var(--border))]/60 last:border-0">
                                                <label className={cn("flex min-h-12 cursor-pointer items-center gap-3 px-3", checked ? "bg-[hsl(var(--brand))]/5" : "hover:bg-[hsl(var(--muted))]/50")}>
                                                    <input type="checkbox" checked={checked} onChange={() => toggle(itemIds, i.item_id, setItemIds)} className="h-4 w-4 accent-[hsl(var(--brand))]" />
                                                    <Icon size={15} className="shrink-0 text-[hsl(var(--muted-foreground))]" aria-hidden="true" />
                                                    <span className="min-w-0 flex-1 truncate text-sm">{i.title}</span>
                                                </label>
                                            </li>
                                        );
                                    })}
                                </ul>
                            </div>
                        ) : (
                            <div className="mt-3">
                                <NativeSelect value={packId} onChange={e => setPackId(e.target.value)} aria-label="Pack">
                                    <option value="">{activePacks.length === 0 ? "No active packs yet" : "Choose a pack…"}</option>
                                    {activePacks.map(p => <option key={p.pack_id} value={p.pack_id}>{p.name} ({p.item_ids.length})</option>)}
                                </NativeSelect>
                                {chosenPack && itemCount < chosenPack.item_ids.length && (
                                    <p className="mt-1.5 text-xs text-[hsl(var(--muted-foreground))]">
                                        {chosenPack.item_ids.length - itemCount} inactive item(s) in this pack will be left out.
                                    </p>
                                )}
                            </div>
                        )}
                    </fieldset>

                    <fieldset>
                        <legend className={groupLabel}>Who</legend>
                        <Segmented value={who} onChange={setWho} options={[["people", "People"], ["roles", "By role"], ["all", "Everyone"]]} label="Who to assign to" />

                        {who === "roles" && (
                            <div className="mt-3 flex flex-wrap gap-2">
                                {BUILT_IN_ROLES.map(r => (
                                    <Chip key={r.role} active={roles.includes(r.role)} label={r.label} count={roleCount(r.role)} onClick={() => toggle(roles, r.role, setRoles)} />
                                ))}
                                {customRoles.map(r => (
                                    <Chip key={r.role_id} active={customRoleIds.includes(r.role_id)} label={r.name} count={customCount(r.role_id)} onClick={() => toggle(customRoleIds, r.role_id, setCustomRoleIds)} />
                                ))}
                            </div>
                        )}

                        {who === "people" && (
                            <div className="mt-3 overflow-hidden rounded-lg border border-[hsl(var(--border))]">
                                <SearchBox value={peopleSearch} onChange={setPeopleSearch} placeholder="Search by name or role" />
                                <ul className="max-h-60 overflow-y-auto overscroll-contain">
                                    {shownPeople.length === 0 && <li className="px-3 py-4 text-center text-sm text-[hsl(var(--muted-foreground))]">{staff.length === 0 ? "No staff with a login yet." : "Nobody matches."}</li>}
                                    {shownPeople.map(p => {
                                        const checked = people.includes(p.employee_id);
                                        return (
                                            <li key={p.employee_id} className="border-b border-[hsl(var(--border))]/60 last:border-0">
                                                <label className={cn("flex min-h-12 cursor-pointer items-center gap-3 px-3", checked ? "bg-[hsl(var(--brand))]/5" : "hover:bg-[hsl(var(--muted))]/50")}>
                                                    <input type="checkbox" checked={checked} onChange={() => toggle(people, p.employee_id, setPeople)} className="h-4 w-4 accent-[hsl(var(--brand))]" />
                                                    <span className="min-w-0 flex-1">
                                                        <span className="block truncate text-sm font-medium">{p.name}</span>
                                                        <span className="block truncate text-xs text-[hsl(var(--muted-foreground))]">{p.role_label}</span>
                                                    </span>
                                                </label>
                                            </li>
                                        );
                                    })}
                                </ul>
                            </div>
                        )}

                        <p className="mt-3 flex items-center gap-1.5 text-sm text-[hsl(var(--muted-foreground))]" aria-live="polite">
                            <Users size={15} aria-hidden="true" />
                            <strong className="font-semibold tabular-nums text-[hsl(var(--foreground))]">{reach}</strong> {reach === 1 ? "person" : "people"}
                            {itemCount > 0 && <> × <strong className="font-semibold tabular-nums text-[hsl(var(--foreground))]">{itemCount}</strong> {itemCount === 1 ? "item" : "items"}</>}
                        </p>
                    </fieldset>

                    <Input label="Due date (optional)" type="date" min={today} value={due} onChange={e => setDue(e.target.value)}
                        hint="After this date it shows as Overdue." />
                </DialogBody>

                <DialogFooter>
                    <Button variant="outline" className="h-11 w-full sm:h-10 sm:w-auto" onClick={onClose}>Cancel</Button>
                    <Button className="h-11 w-full sm:h-10 sm:w-auto" disabled={!!problem} loading={save.isPending} onClick={() => save.mutate()}>
                        {!problem && <Send size={16} aria-hidden="true" />}
                        {problem ?? `Assign to ${reach}`}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

function Segmented<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: readonly (readonly [T, string])[]; label: string }) {
    return (
        <div className="mt-2 grid gap-1 rounded-lg bg-[hsl(var(--muted))] p-1" style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }} role="radiogroup" aria-label={label}>
            {options.map(([k, text]) => (
                <button key={k} type="button" role="radio" aria-checked={value === k} onClick={() => onChange(k)}
                    className={cn("h-9 rounded-md text-sm font-medium transition-colors duration-150",
                        value === k ? "bg-[hsl(var(--card))] text-[hsl(var(--foreground))] shadow-sm" : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]")}>
                    {text}
                </button>
            ))}
        </div>
    );
}

function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
    return (
        <div className="relative border-b border-[hsl(var(--border))]">
            <Search size={15} aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-[hsl(var(--muted-foreground))]" />
            <input value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} aria-label={placeholder}
                className="h-11 w-full bg-transparent pl-9 pr-3 text-base placeholder:text-[hsl(var(--muted-foreground))] focus-visible:outline-none md:text-sm" />
        </div>
    );
}
