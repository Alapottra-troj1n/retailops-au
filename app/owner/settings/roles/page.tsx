"use client";

import React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DashboardLayout } from "@/components/layout";
import { Button, DataTable, Badge, type Column } from "@/components/ui";
import { ConfirmationModal } from "@/components/ui/confirmation-modal";
import { apiDelete, apiGet } from "@/lib/api-client";
import { toast } from "sonner";
import { Plus, ShieldCheck, Pencil, Trash2, Users } from "lucide-react";
import type { PermissionMap } from "@/lib/permissions/modules";

/** "1 module" / "3 modules" — the list printed "1 modules" on every card. */
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

interface RoleRow {
    role_id: string;
    name: string;
    slug: string | null;
    description: string | null;
    permissions: PermissionMap;
    assigned_count: number;
    module_count: number;
}

export default function OwnerRolesPage() {
    const router = useRouter();
    const queryClient = useQueryClient();

    const { data: roles, isLoading } = useQuery<RoleRow[]>({
        queryKey: ["custom-roles"],
        queryFn: () => apiGet<RoleRow[]>("/roles"),
    });

    /**
     * The role the owner has asked to delete, pending confirmation.
     *
     * A native confirm() used to stand in for this. It blocks the whole tab, is
     * suppressible in a way the page cannot detect, and cannot name the role in
     * the app's own voice — and this is a destructive action on something staff
     * accounts point at, which is exactly what ConfirmationModal exists for.
     */
    const [pendingDelete, setPendingDelete] = React.useState<RoleRow | null>(null);

    const deleteMutation = useMutation({
        mutationFn: (roleId: string) => apiDelete(`/roles/${roleId}`),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["custom-roles"] });
            // The employee screens list these roles in their access dropdowns.
            queryClient.invalidateQueries({ queryKey: ["employees"] });
            toast.success("Role deleted");
            setPendingDelete(null);
        },
        // The API refuses while staff are still assigned and says how many, so
        // surfacing its message verbatim is more useful than a generic failure.
        onError: (err: any) => {
            toast.error(err.message);
            setPendingDelete(null);
        },
    });

    const handleDelete = (role: RoleRow) => {
        if (role.assigned_count > 0) {
            toast.error(
                `"${role.name}" is still assigned to ${plural(role.assigned_count, "staff member")}. Move them to another role first.`
            );
            return;
        }
        setPendingDelete(role);
    };

    const editHref = (role: RoleRow) => `/owner/settings/roles/${role.role_id}`;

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
                <Badge variant="secondary">{plural(row.module_count, "module")} granted</Badge>
            ),
        },
        {
            key: "assigned_count",
            label: "Staff",
            sortable: true,
            render: (row) => (
                <span className="flex items-center gap-1.5 text-sm text-[hsl(var(--muted-foreground))]">
                    <Users size={14} aria-hidden="true" />
                    <span className="tabular-nums">{row.assigned_count}</span>
                </span>
            ),
        },
        {
            key: "actions",
            label: "",
            render: (row) => (
                <div
                    className="flex justify-end gap-2"
                    // The whole row navigates to the editor; without this the
                    // Delete button would open the editor on its way through.
                    onClick={(e) => e.stopPropagation()}
                >
                    <Button variant="outline" size="sm" asChild>
                        <Link href={editHref(row)}>
                            <Pencil size={14} aria-hidden="true" /> Edit
                        </Link>
                    </Button>
                    <Button
                        variant="danger"
                        size="sm"
                        onClick={() => handleDelete(row)}
                        disabled={deleteMutation.isPending}
                        aria-label={`Delete ${row.name}`}
                    >
                        <Trash2 size={14} aria-hidden="true" />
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
                <Button asChild>
                    <Link href="/owner/settings/roles/new">
                        <Plus size={16} aria-hidden="true" /> New role
                    </Link>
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
                onRowClick={(row) => router.push(editHref(row))}
                mobileCardRender={(row) => (
                    <div className="space-y-2 p-4">
                        <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                                <p className="font-medium">{row.name}</p>
                                <p className="truncate font-mono text-xs text-[hsl(var(--muted-foreground))]">
                                    /{row.slug}
                                </p>
                                {row.description && (
                                    <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                        {row.description}
                                    </p>
                                )}
                            </div>
                            <Badge variant="secondary">{plural(row.module_count, "module")}</Badge>
                        </div>
                        <p className="flex items-center gap-1.5 text-xs text-[hsl(var(--muted-foreground))]">
                            <Users size={13} aria-hidden="true" />
                            <span className="tabular-nums">{row.assigned_count}</span>{" "}
                            {row.assigned_count === 1 ? "staff member" : "staff"} assigned
                        </p>
                        <div className="flex gap-2 pt-1" onClick={(e) => e.stopPropagation()}>
                            <Button variant="outline" size="sm" asChild>
                                <Link href={editHref(row)}>
                                    <Pencil size={14} aria-hidden="true" /> Edit
                                </Link>
                            </Button>
                            <Button variant="danger" size="sm" onClick={() => handleDelete(row)}>
                                <Trash2 size={14} aria-hidden="true" /> Delete
                            </Button>
                        </div>
                    </div>
                )}
            />

            <ConfirmationModal
                isOpen={!!pendingDelete}
                onClose={() => !deleteMutation.isPending && setPendingDelete(null)}
                onConfirm={() => pendingDelete && deleteMutation.mutate(pendingDelete.role_id)}
                title={`Delete "${pendingDelete?.name ?? ""}"?`}
                description={
                    <>
                        This role and its module grants are removed for good. Nobody is
                        assigned to it, so no one loses access — but any link under{" "}
                        <code className="rounded bg-[hsl(var(--muted))] px-1 py-0.5 font-mono text-xs">
                            /{pendingDelete?.slug}
                        </code>{" "}
                        stops resolving.
                    </>
                }
                confirmLabel="Delete role"
                variant="danger"
                isLoading={deleteMutation.isPending}
            />
        </DashboardLayout>
    );
}
