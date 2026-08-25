"use client";

import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DashboardLayout } from "@/components/layout";
import {
    Button,
    DataTable,
    Dialog,
    DialogContent,
    DialogBody,
    DialogHeader,
    DialogFooter,
    DialogTitle,
    DialogDescription,
    Input,
    Label,
    Badge,
    RequiredMark,
    type Column,
} from "@/components/ui";
import { RolePermissionMatrix } from "@/components/settings/role-permission-matrix";
import { apiDelete, apiGet, apiPost, apiPut } from "@/lib/api-client";
import { toast } from "sonner";
import { Plus, ShieldCheck, Pencil, Trash2, Users } from "lucide-react";
import { slugify, type PermissionMap } from "@/lib/permissions/modules";

interface RoleRow {
    role_id: string;
    name: string;
    slug: string | null;
    description: string | null;
    permissions: PermissionMap;
    assigned_count: number;
    module_count: number;
}

const EMPTY_FORM = { name: "", description: "", permissions: {} as PermissionMap };

export default function OwnerRolesPage() {
    const queryClient = useQueryClient();

    const [dialogOpen, setDialogOpen] = useState(false);
    const [editing, setEditing] = useState<RoleRow | null>(null);
    const [form, setForm] = useState(EMPTY_FORM);

    const { data: roles, isLoading } = useQuery<RoleRow[]>({
        queryKey: ["custom-roles"],
        queryFn: () => apiGet<RoleRow[]>("/roles"),
    });

    const invalidate = () => {
        queryClient.invalidateQueries({ queryKey: ["custom-roles"] });
        // The employee screens list these roles in their access dropdowns.
        queryClient.invalidateQueries({ queryKey: ["employees"] });
    };

    const saveMutation = useMutation({
        mutationFn: (payload: typeof EMPTY_FORM & { role_id?: string }) =>
            payload.role_id
                ? apiPut(`/roles/${payload.role_id}`, payload)
                : apiPost("/roles", payload),
        onSuccess: (_data, variables) => {
            invalidate();
            setDialogOpen(false);
            toast.success(variables.role_id ? "Role updated" : `Role "${variables.name}" created`);
        },
        onError: (err: any) => toast.error(err.message),
    });

    const deleteMutation = useMutation({
        mutationFn: (roleId: string) => apiDelete(`/roles/${roleId}`),
        onSuccess: () => {
            invalidate();
            toast.success("Role deleted");
        },
        // The API refuses while staff are still assigned and says how many, so
        // surfacing its message verbatim is more useful than a generic failure.
        onError: (err: any) => toast.error(err.message),
    });

    const openCreate = () => {
        setEditing(null);
        setForm(EMPTY_FORM);
        setDialogOpen(true);
    };

    const openEdit = (role: RoleRow) => {
        setEditing(role);
        setForm({
            name: role.name,
            description: role.description ?? "",
            permissions: role.permissions ?? {},
        });
        setDialogOpen(true);
    };

    const handleSave = () => {
        const name = form.name.trim();
        if (!name) {
            toast.error("Give the role a name");
            return;
        }
        if (Object.keys(form.permissions).length === 0) {
            toast.error("Grant at least one module, or the role can't do anything");
            return;
        }
        saveMutation.mutate({ ...form, name, role_id: editing?.role_id });
    };

    const handleDelete = (role: RoleRow) => {
        if (role.assigned_count > 0) {
            toast.error(
                `"${role.name}" is still assigned to ${role.assigned_count} staff member(s). Move them to another role first.`
            );
            return;
        }
        if (!confirm(`Delete the role "${role.name}"? This cannot be undone.`)) return;
        deleteMutation.mutate(role.role_id);
    };

    const columns: Column<RoleRow>[] = [
        {
            key: "name",
            label: "Role",
            sortable: true,
            render: (row) => (
                <div className="min-w-0">
                    <p className="font-medium text-[hsl(var(--foreground))]">{row.name}</p>
                    <p className="truncate font-mono text-xs text-[hsl(var(--muted-foreground))]">
                        /{row.slug}
                    </p>
                    {row.description && (
                        <p className="truncate text-xs text-[hsl(var(--muted-foreground))]">
                            {row.description}
                        </p>
                    )}
                </div>
            ),
        },
        {
            key: "module_count",
            label: "Modules",
            sortable: true,
            render: (row) => (
                <Badge variant="secondary">
                    {row.module_count} granted
                </Badge>
            ),
        },
        {
            key: "assigned_count",
            label: "Staff",
            sortable: true,
            render: (row) => (
                <span className="flex items-center gap-1.5 text-sm text-[hsl(var(--muted-foreground))]">
                    <Users size={14} />
                    {row.assigned_count}
                </span>
            ),
        },
        {
            key: "actions",
            label: "",
            render: (row) => (
                <div className="flex justify-end gap-2">
                    <Button variant="outline" size="sm" onClick={() => openEdit(row)}>
                        <Pencil size={14} /> Edit
                    </Button>
                    <Button
                        variant="danger"
                        size="sm"
                        onClick={() => handleDelete(row)}
                        disabled={deleteMutation.isPending}
                    >
                        <Trash2 size={14} />
                    </Button>
                </div>
            ),
        },
    ];

    return (
        <DashboardLayout
            role="owner"
            pageTitle="Roles & Permissions"
            pageDescription="Create your own roles and choose exactly which modules each one can see or change"
            actions={
                <Button onClick={openCreate}>
                    <Plus size={16} /> New role
                </Button>
            }
        >
            <DataTable<RoleRow>
                columns={columns}
                data={roles ?? []}
                loading={isLoading}
                searchable
                searchKeys={["name", "description"]}
                searchPlaceholder="Search roles..."
                emptyIcon={<ShieldCheck size={32} />}
                emptyMessage="No custom roles yet. Create one to give staff access to just the modules they need."
                mobileCardRender={(row) => (
                    <div className="space-y-2 p-4">
                        <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                                <p className="font-medium">{row.name}</p>
                                {row.description && (
                                    <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                        {row.description}
                                    </p>
                                )}
                            </div>
                            <Badge variant="secondary">{row.module_count} modules</Badge>
                        </div>
                        <p className="flex items-center gap-1.5 text-xs text-[hsl(var(--muted-foreground))]">
                            <Users size={13} /> {row.assigned_count} staff assigned
                        </p>
                        <div className="flex gap-2 pt-1">
                            <Button variant="outline" size="sm" onClick={() => openEdit(row)}>
                                <Pencil size={14} /> Edit
                            </Button>
                            <Button variant="danger" size="sm" onClick={() => handleDelete(row)}>
                                <Trash2 size={14} /> Delete
                            </Button>
                        </div>
                    </div>
                )}
            />

            <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
                <DialogContent className="sm:max-w-2xl">
                    <DialogHeader>
                        <DialogTitle>{editing ? `Edit "${editing.name}"` : "New role"}</DialogTitle>
                        <DialogDescription>
                            {editing
                                ? "Changes apply to everyone holding this role the next time they load a page."
                                : "Name the role however you like — staff will see this name, not a generic label."}
                        </DialogDescription>
                    </DialogHeader>

                    <DialogBody className="space-y-5">
                        <div className="space-y-2">
                            <Label htmlFor="role-name">
                                Role name <RequiredMark filled={!!form.name.trim()} />
                            </Label>
                            <Input
                                id="role-name"
                                value={form.name}
                                maxLength={60}
                                placeholder="e.g. Head Chef, Shift Lead, Bookkeeper"
                                onChange={(e) => setForm({ ...form, name: e.target.value })}
                            />
                            {/*
                              The name becomes the first segment of this role's
                              URLs, so showing it live is the only way an owner
                              finds out before saving. Renaming later moves the
                              address with it.
                            */}
                            {form.name.trim() && (
                                <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                    Staff on this role will browse at{" "}
                                    <span className="font-mono text-[hsl(var(--foreground))]">
                                        /{slugify(form.name) || "…"}/roster
                                    </span>
                                    {editing && editing.slug && slugify(form.name) !== editing.slug && (
                                        <span className="text-[hsl(var(--warning-fg))]">
                                            {" "}— changed from /{editing.slug}, so old links will stop working.
                                        </span>
                                    )}
                                </p>
                            )}
                        </div>

                        <div className="space-y-2">
                            <Label htmlFor="role-description">Description</Label>
                            <Input
                                id="role-description"
                                value={form.description}
                                maxLength={200}
                                placeholder="What is this role for?"
                                onChange={(e) => setForm({ ...form, description: e.target.value })}
                            />
                        </div>

                        <RolePermissionMatrix
                            value={form.permissions}
                            onChange={(permissions) => setForm({ ...form, permissions })}
                            disabled={saveMutation.isPending}
                        />

                        {editing && editing.assigned_count > 0 && (
                            <p className="rounded-lg bg-[hsl(var(--muted))] p-3 text-xs text-[hsl(var(--muted-foreground))]">
                                {editing.assigned_count} staff member(s) hold this role. Saving changes
                                what they can reach immediately.
                            </p>
                        )}
                    </DialogBody>

                    <DialogFooter>
                        <Button
                            variant="outline"
                            onClick={() => setDialogOpen(false)}
                            disabled={saveMutation.isPending}
                        >
                            Cancel
                        </Button>
                        <Button onClick={handleSave} disabled={saveMutation.isPending}>
                            {saveMutation.isPending ? "Saving..." : editing ? "Save changes" : "Create role"}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </DashboardLayout>
    );
}
