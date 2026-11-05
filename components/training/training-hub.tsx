"use client";

import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Eye, EyeOff, FolderCog, GraduationCap, Lock, MoreHorizontal, Package, Pencil, Plus, Search, Send, ShieldCheck, Trash2, Zap } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { apiDelete, apiGet, apiPatch } from "@/lib/api-client";
import { DashboardLayout } from "@/components/layout/dashboard-layout";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { ConfirmationModal } from "@/components/ui/confirmation-modal";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { CONTENT_TYPE_LABEL, RETRAIN_LABEL, type TrainingItem, type TrainingPack } from "@/lib/training-rules";
import { CONTENT_ICON } from "@/components/training/content-icon";
import { describeRoles } from "@/components/training/role-chips";
import { ProgressTab } from "@/components/training/progress-tab";
import { MyTraining } from "@/components/training/my-training";
import { ItemEditor } from "@/components/training/item-editor";
import { PackEditor } from "@/components/training/pack-editor";
import { AssignDialog, type AssignPreset } from "@/components/training/assign-dialog";
import { CategoriesDialog } from "@/components/training/categories-dialog";
import { TrainingViewer } from "@/components/training/training-viewer";
import { TRAINING_HUB_KEY, type TrainingHubData } from "@/components/training/types";

type Tab = "progress" | "library" | "packs" | "mine";

/**
 * Training & SOP Hub for owners, managers, supervisors and custom roles holding
 * "Training" (igatraing.pdf). One page, four tabs:
 *
 *   Progress  who has done what; sign off, due dates, un-assign (AC8)
 *   Library   training items — add, edit, preview, assign, make inactive (AC1, AC9)
 *   Packs     named sets of items assigned together (AC7)
 *   My training  the viewer's own, when they can be given training (not owners)
 *
 * What each control does is decided by the flags GET /api/training returns, which
 * ask the same questions as the write routes: a supervisor assigns and signs off
 * but does not edit the library.
 */
export function TrainingHub({ role }: { role: "owner" | "manager" | "supervisor" }) {
    const queryClient = useQueryClient();
    const [tab, setTab] = useState<Tab>("progress");
    const [itemEditor, setItemEditor] = useState<{ open: boolean; editing: TrainingItem | null }>({ open: false, editing: null });
    const [packEditor, setPackEditor] = useState<{ open: boolean; editing: TrainingPack | null }>({ open: false, editing: null });
    const [assign, setAssign] = useState<AssignPreset | null>(null);
    const [categoriesOpen, setCategoriesOpen] = useState(false);
    const [preview, setPreview] = useState<TrainingItem | null>(null);
    const [confirm, setConfirm] = useState<{ kind: "item"; item: TrainingItem } | { kind: "pack"; pack: TrainingPack } | null>(null);

    const { data, isLoading, error } = useQuery<TrainingHubData>({
        queryKey: TRAINING_HUB_KEY,
        queryFn: () => apiGet<TrainingHubData>("/training"),
    });

    const refresh = () => queryClient.invalidateQueries({ queryKey: TRAINING_HUB_KEY });

    const setActive = useMutation({
        mutationFn: (item: TrainingItem) => apiPatch(`/training/items/${item.item_id}`, { ...item, is_active: !item.is_active }),
        onSuccess: (_r, item) => { toast.success(item.is_active ? "Hidden from staff" : "Visible to staff again"); refresh(); },
        onError: (err: Error) => toast.error(err.message),
    });
    const remove = useMutation({
        mutationFn: (c: NonNullable<typeof confirm>) => c.kind === "item" ? apiDelete(`/training/items/${c.item.item_id}`) : apiDelete(`/training/packs/${c.pack.pack_id}`),
        onSuccess: (_r, c) => { toast.success(c.kind === "item" ? "Training item deleted" : "Pack deleted"); setConfirm(null); refresh(); },
        onError: (err: Error) => { toast.error(err.message); setConfirm(null); },
    });

    const showMine = role !== "owner" && !!data?.my_employee_id;
    const tabs: [Tab, string][] = [
        ["progress", "Progress"],
        ["library", "Library"],
        ["packs", "Packs"],
        ...(showMine ? [["mine", "My training"] as [Tab, string]] : []),
    ];

    const actions = data && (tab === "library" && data.can_manage ? (
        <Button onClick={() => setItemEditor({ open: true, editing: null })}><Plus size={16} aria-hidden="true" /> Add training</Button>
    ) : tab === "packs" && data.can_manage ? (
        <Button onClick={() => setPackEditor({ open: true, editing: null })}><Plus size={16} aria-hidden="true" /> New pack</Button>
    ) : tab !== "mine" && data.can_assign ? (
        <Button onClick={() => setAssign({})}><Send size={16} aria-hidden="true" /> Assign training</Button>
    ) : undefined);

    return (
        <DashboardLayout
            role={role}
            pageTitle="Training"
            pageDescription="Short videos, documents and checklists for your team — and who has done them"
            actions={actions || undefined}
        >
            <div className="space-y-4">
                <div className="grid gap-1 rounded-lg bg-[hsl(var(--muted))] p-1 sm:inline-grid sm:w-auto" style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }} role="tablist" aria-label="Training sections">
                    {tabs.map(([k, label]) => (
                        <button
                            key={k}
                            role="tab"
                            aria-selected={tab === k}
                            onClick={() => setTab(k)}
                            className={cn(
                                "flex h-9 items-center justify-center rounded-md px-3 text-sm font-medium transition-colors duration-150",
                                tab === k ? "bg-[hsl(var(--card))] text-[hsl(var(--foreground))] shadow-sm" : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                            )}
                        >
                            {label}
                        </button>
                    ))}
                </div>

                {tab === "mine" ? (
                    <MyTraining />
                ) : isLoading ? (
                    <div className="space-y-2">
                        {[0, 1, 2, 3].map(i => <div key={i} className="h-16 animate-pulse rounded-xl bg-[hsl(var(--muted))]" />)}
                    </div>
                ) : error || !data ? (
                    <p className="rounded-xl bg-[hsl(var(--danger-light))] p-4 text-sm text-[hsl(var(--danger-fg))]">{(error as Error)?.message ?? "Could not load training."}</p>
                ) : tab === "progress" ? (
                    data.items.length === 0 ? (
                        <GettingStarted canManage={data.can_manage} onAdd={() => { setTab("library"); setItemEditor({ open: true, editing: null }); }} />
                    ) : (
                        <ProgressTab data={data} onAssign={(ids) => setAssign({ employeeIds: ids })} />
                    )
                ) : tab === "library" ? (
                    <LibraryTab
                        data={data}
                        onPreview={setPreview}
                        onEdit={(item) => setItemEditor({ open: true, editing: item })}
                        onAssign={(item) => setAssign({ itemIds: [item.item_id] })}
                        onToggleActive={(item) => setActive.mutate(item)}
                        onDelete={(item) => setConfirm({ kind: "item", item })}
                        onCategories={() => setCategoriesOpen(true)}
                        onAdd={() => setItemEditor({ open: true, editing: null })}
                    />
                ) : (
                    <PacksTab
                        data={data}
                        onEdit={(pack) => setPackEditor({ open: true, editing: pack })}
                        onAssign={(pack) => setAssign({ packId: pack.pack_id })}
                        onDelete={(pack) => setConfirm({ kind: "pack", pack })}
                        onAdd={() => setPackEditor({ open: true, editing: null })}
                    />
                )}
            </div>

            {data && (
                <>
                    {itemEditor.open && <ItemEditor open editing={itemEditor.editing} categories={data.categories} customRoles={data.custom_roles}
                        onClose={() => setItemEditor({ open: false, editing: null })} />}
                    {packEditor.open && <PackEditor open editing={packEditor.editing} items={data.items} customRoles={data.custom_roles}
                        onClose={() => setPackEditor({ open: false, editing: null })} />}
                    {assign && <AssignDialog open preset={assign} items={data.items} packs={data.packs} staff={data.staff}
                        customRoles={data.custom_roles} today={data.today} onClose={() => setAssign(null)} />}
                    <CategoriesDialog open={categoriesOpen} categories={data.categories} canDelete={data.can_delete}
                        itemCounts={countBy(data.items, i => i.category_id)} onClose={() => setCategoriesOpen(false)} />
                    <TrainingViewer key={preview?.item_id ?? "closed"} preview={preview} categoryName={data.categories.find(c => c.category_id === preview?.category_id)?.name}
                        onClose={() => setPreview(null)} />
                </>
            )}
            <ConfirmationModal
                isOpen={!!confirm}
                onClose={() => setConfirm(null)}
                onConfirm={() => confirm && remove.mutate(confirm)}
                title={confirm?.kind === "pack" ? "Delete this pack?" : "Delete this training item?"}
                description={confirm?.kind === "pack"
                    ? <>&ldquo;{confirm.pack.name}&rdquo; will be deleted. Training already assigned from it stays assigned.</>
                    : <>&ldquo;{confirm?.kind === "item" ? confirm.item.title : ""}&rdquo; and anyone&apos;s unfinished assignment of it will be deleted. If someone has completed it, make it inactive instead.</>}
                confirmLabel="Delete"
                variant="danger"
                isLoading={remove.isPending}
            />
        </DashboardLayout>
    );
}

function countBy<T>(list: T[], key: (t: T) => string | null): Record<string, number> {
    const out: Record<string, number> = {};
    for (const x of list) {
        const k = key(x);
        if (k) out[k] = (out[k] ?? 0) + 1;
    }
    return out;
}

// ── Library ──────────────────────────────────────────────────────────────────

function LibraryTab({ data, onPreview, onEdit, onAssign, onToggleActive, onDelete, onCategories, onAdd }: {
    data: TrainingHubData;
    onPreview: (i: TrainingItem) => void;
    onEdit: (i: TrainingItem) => void;
    onAssign: (i: TrainingItem) => void;
    onToggleActive: (i: TrainingItem) => void;
    onDelete: (i: TrainingItem) => void;
    onCategories: () => void;
    onAdd: () => void;
}) {
    const [search, setSearch] = useState("");
    const [categoryId, setCategoryId] = useState("");
    const [showInactive, setShowInactive] = useState(false);

    const categoryName = useMemo(() => new Map(data.categories.map(c => [c.category_id, c.name])), [data.categories]);
    const current = useMemo(() => new Set(data.staff.map(s => s.employee_id)), [data.staff]);
    const stats = useMemo(() => {
        const out: Record<string, { assigned: number; completed: number }> = {};
        for (const a of data.assignments) {
            if (!current.has(a.employee_id)) continue;
            const s = (out[a.item_id] ??= { assigned: 0, completed: 0 });
            s.assigned++;
            if (a.status === "completed") s.completed++;
        }
        return out;
    }, [data.assignments, current]);

    const inactiveCount = data.items.filter(i => !i.is_active).length;
    const q = search.trim().toLowerCase();
    const visible = data.items.filter(i =>
        (showInactive || i.is_active) &&
        (!categoryId || (categoryId === "none" ? !i.category_id : i.category_id === categoryId)) &&
        (!q || `${i.title} ${i.description ?? ""}`.toLowerCase().includes(q)));

    if (data.items.length === 0) {
        return <GettingStarted canManage={data.can_manage} onAdd={onAdd} />;
    }

    return (
        <div className="space-y-3">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto_auto_auto] sm:items-center">
                <div className="relative">
                    <Search size={15} aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-[hsl(var(--muted-foreground))]" />
                    <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search training" aria-label="Search training"
                        className="h-11 w-full rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] pl-9 pr-3 text-base placeholder:text-[hsl(var(--muted-foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] sm:h-9 sm:text-sm" />
                </div>
                <NativeSelect value={categoryId} onChange={e => setCategoryId(e.target.value)} aria-label="Category" className="sm:w-44">
                    <option value="">All categories</option>
                    {data.categories.map(c => <option key={c.category_id} value={c.category_id}>{c.name}</option>)}
                    <option value="none">No category</option>
                </NativeSelect>
                {inactiveCount > 0 && (
                    <Button variant={showInactive ? "secondary" : "outline"} className="h-11 sm:h-9" onClick={() => setShowInactive(v => !v)}>
                        {showInactive ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
                        {showInactive ? "Hide inactive" : `Show inactive (${inactiveCount})`}
                    </Button>
                )}
                {data.can_manage && (
                    <Button variant="outline" className="h-11 sm:h-9" onClick={onCategories}><FolderCog size={15} aria-hidden="true" /> Categories</Button>
                )}
            </div>

            {visible.length === 0 ? (
                <p className="rounded-xl border border-dashed border-[hsl(var(--border))] px-6 py-10 text-center text-sm text-[hsl(var(--muted-foreground))]">Nothing matches.</p>
            ) : (
                <ul className="overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]">
                    {visible.map(item => {
                        const Icon = CONTENT_ICON[item.content_type];
                        const s = stats[item.item_id];
                        const meta = [
                            item.category_id ? categoryName.get(item.category_id) : null,
                            CONTENT_TYPE_LABEL[item.content_type],
                            item.estimated_minutes ? `${item.estimated_minutes} min` : null,
                            item.is_sensitive && item.roles.length + item.custom_role_ids.length === 0 ? "Assigned people only" : describeRoles(item, data.custom_roles),
                            item.quiz?.length ? `Quiz (${item.quiz.length})` : null,
                            item.retrain_months ? RETRAIN_LABEL[item.retrain_months] : null,
                        ].filter(Boolean).join(" · ");
                        return (
                            <li key={item.item_id} className={cn("flex items-center gap-3 border-b border-[hsl(var(--border))] px-3 py-3 last:border-0 sm:px-4", !item.is_active && "opacity-60")}>
                                <button type="button" onClick={() => onPreview(item)}
                                    className="flex min-w-0 flex-1 items-center gap-3 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]">
                                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[hsl(var(--brand))]/10 text-[hsl(var(--brand))]" aria-hidden="true"><Icon size={18} /></span>
                                    <span className="min-w-0 flex-1">
                                        <span className="flex items-center gap-2">
                                            <span className="truncate text-sm font-semibold text-[hsl(var(--foreground))] sm:text-base">{item.title}</span>
                                            {!item.is_active && <span className="shrink-0 rounded-full bg-[hsl(var(--muted))] px-1.5 py-px text-xs font-medium text-[hsl(var(--muted-foreground))]">Inactive</span>}
                                            {item.requires_signoff && <ShieldCheck size={14} className="shrink-0 text-[hsl(var(--warning-fg))]" aria-label="Needs sign-off" />}
                                            {item.is_sensitive && <Lock size={14} className="shrink-0 text-[hsl(var(--danger-fg))]" aria-label="Sensitive" />}
                                        </span>
                                        <span className="block truncate text-xs text-[hsl(var(--muted-foreground))]">{meta}</span>
                                    </span>
                                    {s && <span className="hidden shrink-0 text-xs tabular-nums text-[hsl(var(--muted-foreground))] sm:block">{s.completed}/{s.assigned} done</span>}
                                </button>
                                <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                        <button aria-label={`Actions for ${item.title}`} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--muted))] data-[state=open]:bg-[hsl(var(--muted))]">
                                            <MoreHorizontal size={18} aria-hidden="true" />
                                        </button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent align="end" className="min-w-52">
                                        <DropdownMenuItem className="min-h-10" onSelect={() => onPreview(item)}><Eye size={15} aria-hidden="true" /> Preview</DropdownMenuItem>
                                        {data.can_assign && item.is_active && (
                                            <DropdownMenuItem className="min-h-10" onSelect={() => onAssign(item)}><Send size={15} aria-hidden="true" /> Assign</DropdownMenuItem>
                                        )}
                                        {data.can_manage && (
                                            <>
                                                <DropdownMenuItem className="min-h-10" onSelect={() => onEdit(item)}><Pencil size={15} aria-hidden="true" /> Edit</DropdownMenuItem>
                                                <DropdownMenuItem className="min-h-10" onSelect={() => onToggleActive(item)}>
                                                    {item.is_active ? <><EyeOff size={15} aria-hidden="true" /> Make inactive</> : <><Eye size={15} aria-hidden="true" /> Make active</>}
                                                </DropdownMenuItem>
                                            </>
                                        )}
                                        {data.can_delete && (
                                            <>
                                                <DropdownMenuSeparator />
                                                <DropdownMenuItem className="min-h-10 text-[hsl(var(--danger-fg))] focus:bg-[hsl(var(--danger-light))] focus:text-[hsl(var(--danger-fg))]" onSelect={() => onDelete(item)}>
                                                    <Trash2 size={15} aria-hidden="true" /> Delete
                                                </DropdownMenuItem>
                                            </>
                                        )}
                                    </DropdownMenuContent>
                                </DropdownMenu>
                            </li>
                        );
                    })}
                </ul>
            )}
        </div>
    );
}

// ── Packs ────────────────────────────────────────────────────────────────────

function PacksTab({ data, onEdit, onAssign, onDelete, onAdd }: {
    data: TrainingHubData;
    onEdit: (p: TrainingPack) => void;
    onAssign: (p: TrainingPack) => void;
    onDelete: (p: TrainingPack) => void;
    onAdd: () => void;
}) {
    const titles = useMemo(() => new Map(data.items.map(i => [i.item_id, i.title])), [data.items]);

    if (data.packs.length === 0) {
        return (
            <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-6 sm:p-8">
                <Package size={32} className="mb-3 text-[hsl(var(--muted-foreground))]" aria-hidden="true" />
                <h2 className="text-lg font-semibold tracking-tight">Assign a set of training in one go</h2>
                <p className="mt-1.5 max-w-prose text-sm leading-relaxed text-[hsl(var(--muted-foreground))]">
                    A pack groups training items for a role or for onboarding — for example &ldquo;New Cashier Onboarding&rdquo; with the POS, shelf tickets and closing checklist.
                </p>
                {data.can_manage && (
                    <Button className="mt-5 h-11 w-full sm:h-10 sm:w-auto" onClick={onAdd} disabled={data.items.length === 0}>
                        <Plus size={16} aria-hidden="true" /> {data.items.length === 0 ? "Add training items first" : "Create a pack"}
                    </Button>
                )}
            </div>
        );
    }

    return (
        <ul className="overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]">
            {data.packs.map(p => {
                const names = p.item_ids.map(id => titles.get(id)).filter(Boolean);
                const canAct = data.can_manage || data.can_delete || (data.can_assign && p.is_active);
                return (
                    <li key={p.pack_id} className={cn("flex items-center gap-3 border-b border-[hsl(var(--border))] px-3 py-3 last:border-0 sm:px-4", !p.is_active && "opacity-60")}>
                        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[hsl(var(--brand))]/10 text-[hsl(var(--brand))]" aria-hidden="true"><Package size={18} /></span>
                        <span className="min-w-0 flex-1">
                            <span className="flex items-center gap-2">
                                <span className="truncate text-sm font-semibold sm:text-base">{p.name}</span>
                                {!p.is_active && <span className="shrink-0 rounded-full bg-[hsl(var(--muted))] px-1.5 py-px text-xs font-medium text-[hsl(var(--muted-foreground))]">Inactive</span>}
                                {p.auto_assign && p.is_active && (
                                    <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-[hsl(var(--brand))]/10 px-1.5 py-px text-xs font-medium text-[hsl(var(--brand))]">
                                        <Zap size={11} aria-hidden="true" /> Auto
                                    </span>
                                )}
                            </span>
                            <span className="block truncate text-xs text-[hsl(var(--muted-foreground))]">
                                {p.item_ids.length} {p.item_ids.length === 1 ? "item" : "items"} · {describeRoles(p, data.custom_roles)}
                                {p.auto_assign && ` · given automatically${p.auto_due_days ? `, ${p.auto_due_days} days to finish` : ""}`}
                            </span>
                            {names.length > 0 && <span className="mt-0.5 block truncate text-xs text-[hsl(var(--muted-foreground))]">{names.join(", ")}</span>}
                        </span>
                        {data.can_assign && p.is_active && (
                            <Button size="sm" variant="outline" className="hidden h-9 sm:inline-flex" onClick={() => onAssign(p)}><Send size={14} aria-hidden="true" /> Assign</Button>
                        )}
                        {canAct && (
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <button aria-label={`Actions for ${p.name}`} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--muted))] data-[state=open]:bg-[hsl(var(--muted))]">
                                        <MoreHorizontal size={18} aria-hidden="true" />
                                    </button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end" className="min-w-48">
                                    {data.can_assign && p.is_active && <DropdownMenuItem className="min-h-10" onSelect={() => onAssign(p)}><Send size={15} aria-hidden="true" /> Assign</DropdownMenuItem>}
                                    {data.can_manage && <DropdownMenuItem className="min-h-10" onSelect={() => onEdit(p)}><Pencil size={15} aria-hidden="true" /> Edit</DropdownMenuItem>}
                                    {data.can_delete && (
                                        <>
                                            <DropdownMenuSeparator />
                                            <DropdownMenuItem className="min-h-10 text-[hsl(var(--danger-fg))] focus:bg-[hsl(var(--danger-light))] focus:text-[hsl(var(--danger-fg))]" onSelect={() => onDelete(p)}>
                                                <Trash2 size={15} aria-hidden="true" /> Delete
                                            </DropdownMenuItem>
                                        </>
                                    )}
                                </DropdownMenuContent>
                            </DropdownMenu>
                        )}
                    </li>
                );
            })}
        </ul>
    );
}

function GettingStarted({ canManage, onAdd }: { canManage: boolean; onAdd: () => void }) {
    const examples = [
        "How to print shelf tickets — a 3-minute YouTube video",
        "Uber Eats order process — a Google Doc",
        "Closing shift checklist — tick boxes right in the app",
    ];
    return (
        <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-6 sm:p-8">
            <GraduationCap size={32} className="mb-3 text-[hsl(var(--brand))]" aria-hidden="true" />
            <h2 className="text-lg font-semibold tracking-tight">Teach every process once</h2>
            <p className="mt-1.5 max-w-prose text-sm leading-relaxed text-[hsl(var(--muted-foreground))]">
                Link your training videos and documents, assign them to staff, and see who has finished. Videos stay on YouTube or Google Drive — nothing is uploaded here.
            </p>
            <ul className="mt-5 space-y-2">
                {examples.map(e => (
                    <li key={e} className="rounded-lg bg-[hsl(var(--muted))]/60 px-3 py-2.5 text-sm">{e}</li>
                ))}
            </ul>
            {canManage ? (
                <Button className="mt-6 h-11 w-full sm:h-10 sm:w-auto" onClick={onAdd}><Plus size={16} aria-hidden="true" /> Add your first training</Button>
            ) : (
                <p className="mt-6 text-sm text-[hsl(var(--muted-foreground))]">A manager or owner adds training to the library.</p>
            )}
        </div>
    );
}
