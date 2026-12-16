"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, Pencil, Plus, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { apiDelete, apiPatch, apiPost } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useConfirm } from "@/components/ui/use-confirm";
import { CATEGORY_NAME_MAX, type TrainingCategory } from "@/lib/training-rules";
import { TRAINING_HUB_KEY } from "@/components/training/types";

const inputClass = "h-10 w-full min-w-0 rounded-lg border border-[hsl(var(--input))] bg-[hsl(var(--card))] px-3 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] md:text-sm";

/** Add, rename and remove training categories. Removing one leaves its items uncategorised. */
export function CategoriesDialog({
    open, categories, itemCounts, canDelete, onClose,
}: {
    open: boolean;
    categories: TrainingCategory[];
    itemCounts: Record<string, number>;
    canDelete: boolean;
    onClose: () => void;
}) {
    const queryClient = useQueryClient();
    const [newName, setNewName] = useState("");
    const [editingId, setEditingId] = useState<string | null>(null);
    const [editName, setEditName] = useState("");
    const [confirm, confirmDialog] = useConfirm();
    const refresh = () => queryClient.invalidateQueries({ queryKey: TRAINING_HUB_KEY });

    const add = useMutation({
        mutationFn: () => apiPost("/training/categories", { name: newName }),
        onSuccess: () => { toast.success("Category added"); setNewName(""); refresh(); },
        onError: (err: Error) => toast.error(err.message),
    });
    const rename = useMutation({
        mutationFn: (id: string) => apiPatch(`/training/categories/${id}`, { name: editName }),
        onSuccess: () => { toast.success("Category renamed"); setEditingId(null); refresh(); },
        onError: (err: Error) => toast.error(err.message),
    });
    const remove = useMutation({
        mutationFn: (id: string) => apiDelete(`/training/categories/${id}`),
        onSuccess: () => { toast.success("Category removed"); refresh(); },
        onError: (err: Error) => toast.error(err.message),
    });

    return (
        <Dialog open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>Categories</DialogTitle>
                    <DialogDescription>Group the library so staff find things quickly.</DialogDescription>
                </DialogHeader>
                <DialogBody className="space-y-4">
                    <form
                        className="flex gap-2"
                        onSubmit={e => { e.preventDefault(); if (newName.trim()) add.mutate(); }}
                    >
                        <input value={newName} maxLength={CATEGORY_NAME_MAX} onChange={e => setNewName(e.target.value)} placeholder="New category" aria-label="New category name" className={inputClass} />
                        <Button type="submit" disabled={!newName.trim()} loading={add.isPending}><Plus size={16} aria-hidden="true" /> Add</Button>
                    </form>

                    <ul className="overflow-hidden rounded-lg border border-[hsl(var(--border))]">
                        {categories.length === 0 && <li className="px-3 py-4 text-center text-sm text-[hsl(var(--muted-foreground))]">No categories.</li>}
                        {categories.map(c => (
                            <li key={c.category_id} className="flex min-h-12 items-center gap-2 border-b border-[hsl(var(--border))]/70 px-3 py-1.5 last:border-0">
                                {editingId === c.category_id ? (
                                    <form className="flex flex-1 items-center gap-1.5" onSubmit={e => { e.preventDefault(); if (editName.trim()) rename.mutate(c.category_id); }}>
                                        <input autoFocus value={editName} maxLength={CATEGORY_NAME_MAX} onChange={e => setEditName(e.target.value)} aria-label="Category name" className={inputClass} />
                                        <Button type="submit" size="icon" variant="ghost" aria-label="Save" loading={rename.isPending}><Check size={16} /></Button>
                                        <Button type="button" size="icon" variant="ghost" aria-label="Cancel" onClick={() => setEditingId(null)}><X size={16} /></Button>
                                    </form>
                                ) : (
                                    <>
                                        <span className="min-w-0 flex-1 truncate text-sm">{c.name}</span>
                                        <span className="text-xs tabular-nums text-[hsl(var(--muted-foreground))]">{itemCounts[c.category_id] ?? 0}</span>
                                        <Button size="icon" variant="ghost" aria-label={`Rename ${c.name}`} onClick={() => { setEditingId(c.category_id); setEditName(c.name); }}><Pencil size={15} /></Button>
                                        {canDelete && (
                                            <Button size="icon" variant="ghost" aria-label={`Remove ${c.name}`} disabled={remove.isPending} onClick={async () => {
                                                const count = itemCounts[c.category_id] ?? 0;
                                                if (!(await confirm({
                                                    title: `Delete the "${c.name}" category?`,
                                                    description: count > 0
                                                        ? `Its ${count} ${count === 1 ? "item stays" : "items stay"} in the library without a category. This cannot be undone.`
                                                        : "This cannot be undone.",
                                                    confirmLabel: "Delete category",
                                                    variant: "danger",
                                                }))) return;
                                                remove.mutate(c.category_id);
                                            }}>
                                                <Trash2 size={15} />
                                            </Button>
                                        )}
                                    </>
                                )}
                            </li>
                        ))}
                    </ul>
                </DialogBody>
                <DialogFooter>
                    <Button variant="outline" className="h-11 w-full sm:h-10 sm:w-auto" onClick={onClose}>Done</Button>
                </DialogFooter>
                {confirmDialog}
            </DialogContent>
        </Dialog>
    );
}
