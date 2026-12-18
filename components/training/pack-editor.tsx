"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Search, X } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { apiPatch, apiPost } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useConfirm } from "@/components/ui/use-confirm";
import { DESCRIPTION_MAX, PACK_NAME_MAX, type AudienceRole, type TrainingItem, type TrainingPack } from "@/lib/training-rules";
import { CONTENT_ICON } from "@/components/training/content-icon";
import { RoleChips } from "@/components/training/role-chips";
import { TRAINING_HUB_KEY } from "@/components/training/types";

const groupLabel = "text-[10px] font-black uppercase tracking-wider text-[hsl(var(--muted-foreground))]";

/** Add or edit a training pack — a named, ordered set of items (PDF §5.3, AC7). */
export function PackEditor({
    open, editing, items, customRoles, onClose,
}: {
    open: boolean;
    editing: TrainingPack | null;
    items: TrainingItem[];
    customRoles: { role_id: string; name: string }[];
    onClose: () => void;
}) {
    const queryClient = useQueryClient();
    // Mounted fresh for each open, so the form starts from the pack being edited, or blank.
    const [name, setName] = useState(editing?.name ?? "");
    const [description, setDescription] = useState(editing?.description ?? "");
    const [itemIds, setItemIds] = useState<string[]>(editing?.item_ids ?? []);
    const [roles, setRoles] = useState<AudienceRole[]>(editing?.roles ?? []);
    const [customRoleIds, setCustomRoleIds] = useState<string[]>(editing?.custom_role_ids ?? []);
    const [active, setActive] = useState(editing?.is_active ?? true);
    const [autoAssign, setAutoAssign] = useState(editing?.auto_assign ?? false);
    const [autoDue, setAutoDue] = useState(editing?.auto_due_days ? String(editing.auto_due_days) : "");
    const [search, setSearch] = useState("");
    const [confirm, confirmDialog] = useConfirm();

    const byId = new Map(items.map(i => [i.item_id, i]));
    const q = search.trim().toLowerCase();
    const available = items.filter(i => !itemIds.includes(i.item_id) && (!q || i.title.toLowerCase().includes(q)));

    const move = (idx: number, by: number) => setItemIds(list => {
        const next = [...list];
        const [x] = next.splice(idx, 1);
        next.splice(idx + by, 0, x);
        return next;
    });

    const save = useMutation({
        mutationFn: () => {
            const body = {
                name, description, item_ids: itemIds, roles, custom_role_ids: customRoleIds, is_active: active,
                auto_assign: autoAssign, auto_due_days: autoAssign && autoDue ? Number(autoDue) : null,
            };
            return editing
                ? apiPatch<{ auto_assigned: number }>(`/training/packs/${editing.pack_id}`, body)
                : apiPost<{ auto_assigned: number }>("/training/packs", body);
        },
        onSuccess: (res) => {
            const n = res?.auto_assigned ?? 0;
            toast.success(`${editing ? "Pack saved" : "Pack added"}${n > 0 ? ` — ${n} training item${n === 1 ? "" : "s"} assigned automatically` : ""}`);
            queryClient.invalidateQueries({ queryKey: TRAINING_HUB_KEY });
            onClose();
        },
        onError: (err: Error) => toast.error(err.message),
    });

    const due = autoDue ? Number(autoDue) : null;
    const problem = !name.trim() ? "Name the pack"
        : itemIds.length === 0 ? "Add at least one item"
        : autoAssign && due !== null && (!Number.isInteger(due) || due < 1 || due > 365) ? "Days to finish: 1–365"
        : null;
    const audience = roles.length + customRoleIds.length === 0 ? "everyone" : "everyone in these roles";

    return (
        <Dialog open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
            <DialogContent variant="sheet" className="sm:max-w-xl">
                <DialogHeader>
                    <DialogTitle>{editing ? "Edit pack" : "New training pack"}</DialogTitle>
                    <DialogDescription>A set of training you assign together, like &ldquo;New Cashier Onboarding&rdquo;.</DialogDescription>
                </DialogHeader>

                <DialogBody className="space-y-6">
                    <div className="space-y-4">
                        <Input label="Name" showAsterisk value={name} maxLength={PACK_NAME_MAX} onChange={e => setName(e.target.value)} placeholder="New Cashier Onboarding" />
                        <div>
                            <label htmlFor="pack-description" className="mb-1.5 block text-sm font-medium text-[hsl(var(--foreground))]">Description</label>
                            <textarea
                                id="pack-description"
                                value={description}
                                maxLength={DESCRIPTION_MAX}
                                rows={2}
                                onChange={e => setDescription(e.target.value)}
                                className="w-full resize-y rounded-lg border border-[hsl(var(--input))] bg-[hsl(var(--card))] px-3 py-2 text-base leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] md:text-sm"
                            />
                        </div>
                    </div>

                    <fieldset>
                        <legend className={groupLabel}>Items in this pack, in order <span className="tabular-nums">({itemIds.length})</span></legend>
                        {itemIds.length === 0 ? (
                            <p className="mt-2 rounded-lg border border-dashed border-[hsl(var(--border))] px-3 py-4 text-center text-sm text-[hsl(var(--muted-foreground))]">Add items from the list below.</p>
                        ) : (
                            <ol className="mt-2 overflow-hidden rounded-lg border border-[hsl(var(--border))]">
                                {itemIds.map((id, idx) => {
                                    const item = byId.get(id);
                                    const Icon = item ? CONTENT_ICON[item.content_type] : X;
                                    return (
                                        <li key={id} className="flex min-h-12 items-center gap-2 border-b border-[hsl(var(--border))]/70 px-3 last:border-0">
                                            <span className="w-5 text-xs tabular-nums text-[hsl(var(--muted-foreground))]">{idx + 1}</span>
                                            <Icon size={15} className="shrink-0 text-[hsl(var(--muted-foreground))]" aria-hidden="true" />
                                            <span className={cn("min-w-0 flex-1 truncate text-sm", !item?.is_active && "text-[hsl(var(--muted-foreground))]")}>
                                                {item?.title ?? "Deleted item"}{item && !item.is_active && " (inactive)"}
                                            </span>
                                            <IconBtn label="Move up" disabled={idx === 0} onClick={() => move(idx, -1)}><ArrowUp size={15} /></IconBtn>
                                            <IconBtn label="Move down" disabled={idx === itemIds.length - 1} onClick={() => move(idx, 1)}><ArrowDown size={15} /></IconBtn>
                                            <IconBtn label="Remove" onClick={async () => {
                                                if (!(await confirm({
                                                    title: item ? `Remove "${item.title}" from this pack?` : "Remove this item from the pack?",
                                                    description: "It stays in the training library. Nothing is saved until you save the pack.",
                                                    confirmLabel: "Remove item",
                                                    variant: "danger",
                                                }))) return;
                                                setItemIds(l => l.filter(x => x !== id));
                                            }}><X size={15} /></IconBtn>
                                        </li>
                                    );
                                })}
                            </ol>
                        )}

                        <div className="mt-3 overflow-hidden rounded-lg border border-[hsl(var(--border))]">
                            <div className="relative border-b border-[hsl(var(--border))]">
                                <Search size={15} aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-[hsl(var(--muted-foreground))]" />
                                <input
                                    value={search}
                                    onChange={e => setSearch(e.target.value)}
                                    placeholder="Find an item to add"
                                    aria-label="Find an item to add"
                                    className="h-11 w-full bg-transparent pl-9 pr-3 text-base placeholder:text-[hsl(var(--muted-foreground))] focus-visible:outline-none md:text-sm"
                                />
                            </div>
                            <ul className="max-h-52 overflow-y-auto overscroll-contain">
                                {available.length === 0 && (
                                    <li className="px-3 py-4 text-center text-sm text-[hsl(var(--muted-foreground))]">
                                        {items.length === 0 ? "Add training items to the library first." : q ? "Nothing matches." : "Every item is already in the pack."}
                                    </li>
                                )}
                                {available.map(i => {
                                    const Icon = CONTENT_ICON[i.content_type];
                                    return (
                                        <li key={i.item_id} className="border-b border-[hsl(var(--border))]/60 last:border-0">
                                            <button type="button" onClick={() => setItemIds(l => [...l, i.item_id])}
                                                className="flex min-h-11 w-full items-center gap-2 px-3 text-left text-sm transition-colors hover:bg-[hsl(var(--muted))]/50">
                                                <Icon size={15} className="shrink-0 text-[hsl(var(--muted-foreground))]" aria-hidden="true" />
                                                <span className="min-w-0 flex-1 truncate">{i.title}{!i.is_active && <span className="text-[hsl(var(--muted-foreground))]"> (inactive)</span>}</span>
                                                <span className="text-xs font-medium text-[hsl(var(--brand))]">Add</span>
                                            </button>
                                        </li>
                                    );
                                })}
                            </ul>
                        </div>
                    </fieldset>

                    <fieldset>
                        <legend className={groupLabel}>Meant for</legend>
                        <p className="mt-1 mb-2 text-xs text-[hsl(var(--muted-foreground))]">
                            {autoAssign ? "Who gets it automatically. Choose none for everyone." : "A label to help you pick the right pack. Choose none for everyone."}
                        </p>
                        <RoleChips roles={roles} customRoleIds={customRoleIds} customRoles={customRoles} onRoles={setRoles} onCustomRoles={setCustomRoleIds} />
                    </fieldset>

                    <div className="rounded-lg border border-[hsl(var(--border))] p-3.5">
                        <label className="flex cursor-pointer items-center justify-between gap-4">
                            <span>
                                <span className="block text-sm font-medium text-[hsl(var(--foreground))]">Assign automatically</span>
                                <span className="mt-0.5 block text-xs text-[hsl(var(--muted-foreground))]">
                                    Gives this pack to {audience} now, and to anyone who joins later. Each person gets it once.
                                </span>
                            </span>
                            <Switch checked={autoAssign} onCheckedChange={setAutoAssign} aria-label="Assign automatically" />
                        </label>
                        {autoAssign && (
                            <div className="mt-3 max-w-56">
                                <Input label="Days to finish (optional)" type="number" inputMode="numeric" min={1} max={365} value={autoDue}
                                    onChange={e => setAutoDue(e.target.value)} placeholder="14" hint="Counted from the day it's given." />
                            </div>
                        )}
                    </div>

                    <label className="flex cursor-pointer items-center justify-between gap-4 rounded-lg border border-[hsl(var(--border))] p-3.5">
                        <span>
                            <span className="block text-sm font-medium text-[hsl(var(--foreground))]">Active</span>
                            <span className="mt-0.5 block text-xs text-[hsl(var(--muted-foreground))]">Only active packs can be assigned.</span>
                        </span>
                        <Switch checked={active} onCheckedChange={setActive} aria-label="Active" />
                    </label>
                </DialogBody>

                <DialogFooter>
                    <Button variant="outline" className="h-11 w-full sm:h-10 sm:w-auto" onClick={onClose}>Cancel</Button>
                    <Button className="h-11 w-full sm:h-10 sm:w-auto" disabled={!!problem} loading={save.isPending} onClick={() => save.mutate()}>
                        {problem ?? (editing ? "Save changes" : "Add pack")}
                    </Button>
                </DialogFooter>
                {confirmDialog}
            </DialogContent>
        </Dialog>
    );
}

function IconBtn({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
    return (
        <button
            type="button"
            aria-label={label}
            title={label}
            disabled={disabled}
            onClick={onClick}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--muted))] hover:text-[hsl(var(--foreground))] disabled:opacity-30"
        >
            {children}
        </button>
    );
}
