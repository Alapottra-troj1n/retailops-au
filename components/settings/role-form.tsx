"use client";

import React, { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Button, Card, CardContent, Input, Label, RequiredMark } from "@/components/ui";
import { ConfirmationModal } from "@/components/ui/confirmation-modal";
import { RolePermissionMatrix } from "@/components/settings/role-permission-matrix";
import { apiPost, apiPut } from "@/lib/api-client";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { ArrowLeft, Link as LinkIcon, AlertTriangle, Users } from "lucide-react";
import { slugify, GRANTABLE_MODULES, type PermissionMap } from "@/lib/permissions/modules";

export interface RoleFormValues {
    role_id?: string;
    name: string;
    slug?: string | null;
    description: string | null;
    permissions: PermissionMap;
    assigned_count?: number;
}

/** What the create/update endpoints return. */
interface SavedRole {
    role_id: string;
    name: string;
    /**
     * Set by PUT when re-syncing the cached matrix of the role's holders was
     * only partly successful. Those users keep their previous access until
     * their next sign-in, so it has to reach the owner who made the change.
     */
    privilegeSyncFailed?: boolean;
}

const ROLES_INDEX = "/owner/settings/roles";

/**
 * Create/edit form for an owner-defined role, shared by
 * app/owner/settings/roles/new and app/owner/settings/roles/[id].
 *
 * WHY THIS IS A PAGE AND NOT A DIALOG
 *   The matrix is seventeen modules across five groups plus two identity
 *   fields. In a modal that meant a cramped, inner-scrolling panel where the
 *   group headers and the save button competed for the same vertical space, and
 *   a stray click on the overlay could discard the lot. A page gives it the full
 *   viewport, a real URL to link people to, and browser back as the escape
 *   route.
 */
export function RoleForm({ initial }: { initial?: RoleFormValues }) {
    const router = useRouter();
    const queryClient = useQueryClient();

    const isEdit = !!initial?.role_id;

    const [name, setName] = useState(initial?.name ?? "");
    const [description, setDescription] = useState(initial?.description ?? "");
    const [permissions, setPermissions] = useState<PermissionMap>(initial?.permissions ?? {});
    /**
     * Confirming a discard. Was a native confirm(), which blocks the tab, can be
     * permanently silenced by the browser without the page knowing, and cannot
     * say which role is about to lose its edits.
     */
    const [discardOpen, setDiscardOpen] = useState(false);

    const previewSlug = slugify(name);
    const slugChanged = !!initial?.slug && !!previewSlug && previewSlug !== initial.slug;
    const grantedCount = GRANTABLE_MODULES.filter((m) => (permissions[m] ?? "none") !== "none").length;

    /**
     * A matrix reduced to a comparable string.
     *
     * Key ORDER, not content, is what a bare JSON.stringify compares: the matrix
     * rebuilds the object on every change, so re-granting a module that was
     * cleared moves its key to the end and the form declares itself dirty over a
     * matrix identical to the one it loaded — which is a confirm dialog on
     * Cancel for changes the owner has already undone.
     */
    const matrixKey = (map: PermissionMap) =>
        GRANTABLE_MODULES.map((m) => `${m}:${map[m] ?? "none"}`).join("|");

    const isDirty = isEdit
        ? name !== (initial?.name ?? "") ||
          description !== (initial?.description ?? "") ||
          matrixKey(permissions) !== matrixKey(initial?.permissions ?? {})
        : !!name.trim() || !!description.trim() || grantedCount > 0;

    const saveMutation = useMutation({
        mutationFn: (payload: { name: string; description: string; permissions: PermissionMap }) =>
            isEdit
                ? apiPut<SavedRole>(`/roles/${initial!.role_id}`, payload)
                : apiPost<SavedRole>("/roles", payload),
        onSuccess: (saved) => {
            queryClient.invalidateQueries({ queryKey: ["custom-roles"] });
            // The edit page reads this one. Without it, re-opening the role
            // straight after a save renders the values it was loaded with.
            if (isEdit) {
                queryClient.invalidateQueries({ queryKey: ["custom-role", initial!.role_id] });
            }
            // The employee screens list these roles in their access dropdowns.
            queryClient.invalidateQueries({ queryKey: ["employees"] });

            /*
              A PUT re-syncs the cached permission matrix of everyone holding the
              role, and reports when some of them could not be refreshed — they
              keep their OLD access until they next sign in. That is the one
              outcome an owner editing permissions has to hear about, and a
              blanket "saved" toast was swallowing it.
            */
            if (saved?.privilegeSyncFailed) {
                toast.warning(
                    `"${saved.name ?? name.trim()}" saved, but some staff holding it could not be refreshed — they keep their previous access until they sign in again.`,
                    { duration: 10000 }
                );
            } else {
                toast.success(isEdit ? `"${name.trim()}" saved` : `Role "${name.trim()}" created`);
            }
            router.push(ROLES_INDEX);
        },
        onError: (err: any) => toast.error(err.message),
    });

    /**
     * Guards a full page unload — reload, tab close, typing a new address. The
     * App Router has no in-app navigation interception, so the Cancel button
     * below confirms separately; browser Back is deliberately left alone, since
     * a back button that argues with you is worse than a lost draft.
     */
    React.useEffect(() => {
        if (!isDirty || saveMutation.isPending) return;
        const onBeforeUnload = (e: BeforeUnloadEvent) => {
            e.preventDefault();
            e.returnValue = "";
        };
        window.addEventListener("beforeunload", onBeforeUnload);
        return () => window.removeEventListener("beforeunload", onBeforeUnload);
    }, [isDirty, saveMutation.isPending]);

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();

        const trimmed = name.trim();
        if (!trimmed) {
            toast.error("Give the role a name");
            return;
        }
        if (grantedCount === 0) {
            toast.error("Grant at least one module, or the role can't do anything");
            return;
        }
        saveMutation.mutate({ name: trimmed, description, permissions });
    };

    const handleCancel = () => {
        if (isDirty) {
            setDiscardOpen(true);
            return;
        }
        router.push(ROLES_INDEX);
    };

    return (
        <form onSubmit={handleSubmit} className="pb-6">
            <div className="mx-auto max-w-3xl space-y-6">
                {/* ── Identity ─────────────────────────────────────────── */}
                <Card>
                    <CardContent className="space-y-4 p-5 sm:p-6">
                        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
                            <div className="space-y-1.5">
                                <Label htmlFor="role-name">
                                    Role name <RequiredMark filled={!!name.trim()} />
                                </Label>
                                <Input
                                    id="role-name"
                                    value={name}
                                    maxLength={60}
                                    autoFocus={!isEdit}
                                    placeholder="Head Chef"
                                    aria-describedby="role-name-hint"
                                    onChange={(e) => setName(e.target.value)}
                                />
                            </div>

                            <div className="space-y-1.5">
                                <Label htmlFor="role-description">
                                    Description{" "}
                                    <span className="font-normal text-[hsl(var(--muted-foreground))]">
                                        (optional)
                                    </span>
                                </Label>
                                <Input
                                    id="role-description"
                                    value={description}
                                    maxLength={200}
                                    placeholder="Runs the kitchen and orders stock"
                                    onChange={(e) => setDescription(e.target.value)}
                                />
                            </div>
                        </div>

                        {/*
                          The name becomes the first segment of this role's URLs,
                          so showing it live is the only way an owner finds out
                          before saving rather than after.
                        */}
                        <p
                            id="role-name-hint"
                            className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-[hsl(var(--muted-foreground))]"
                        >
                            <LinkIcon size={12} aria-hidden="true" className="shrink-0" />
                            {previewSlug ? (
                                <>
                                    Staff on this role browse at
                                    <code className="rounded bg-[hsl(var(--muted))] px-1.5 py-0.5 font-mono text-[11px] text-[hsl(var(--foreground))]">
                                        /{previewSlug}/…
                                    </code>
                                </>
                            ) : (
                                <>The role name becomes part of their web address.</>
                            )}
                            {slugChanged && (
                                <span className="flex items-center gap-1 text-[hsl(var(--warning-fg))]">
                                    <AlertTriangle size={12} aria-hidden="true" />
                                    Changed from /{initial?.slug} — existing links will stop working.
                                </span>
                            )}
                        </p>
                    </CardContent>
                </Card>

                {/* ── Access ───────────────────────────────────────────── */}
                <Card>
                    <CardContent className="p-5 sm:p-6">
                        <RolePermissionMatrix
                            value={permissions}
                            onChange={setPermissions}
                            disabled={saveMutation.isPending}
                        />
                    </CardContent>
                </Card>

                {isEdit && (initial?.assigned_count ?? 0) > 0 && (
                    <p
                        role="status"
                        className="flex items-start gap-2 rounded-xl border border-[hsl(var(--warning))]/30 bg-[hsl(var(--warning-light))] px-3.5 py-3 text-xs leading-relaxed text-[hsl(var(--warning-fg))]"
                    >
                        <Users size={14} className="mt-px shrink-0" aria-hidden="true" />
                        <span>
                            <strong className="font-semibold">
                                {initial!.assigned_count} staff member
                                {initial!.assigned_count === 1 ? "" : "s"}
                            </strong>{" "}
                            hold this role. Saving changes what they can reach immediately.
                        </span>
                    </p>
                )}
            </div>

            {/*
              Docked action bar. The matrix scrolls well past a footer placed in
              normal flow, which would mean scrolling back up to save.
              `sticky`, not `fixed`: the sidebar is 72px or 260px depending on a
              collapse state this component cannot see, and a viewport-fixed bar
              would sit underneath it. Sticky stays inside the content box and
              inherits that offset for free.
              On phones it rides 4rem up so it clears the docked MobileNav.
            */}
            <div className="sticky bottom-16 z-30 mx-auto mt-6 max-w-3xl lg:bottom-0">
                <div
                    className="flex items-center justify-between gap-3 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]/95 px-4 py-3 shadow-lg backdrop-blur-lg lg:rounded-b-none"
                    style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" }}
                >
                    <p className="text-xs text-[hsl(var(--muted-foreground))]">
                        <span
                            className={cn(
                                "tabular-nums font-semibold",
                                grantedCount === 0
                                    ? "text-[hsl(var(--muted-foreground))]"
                                    : "text-[hsl(var(--foreground))]"
                            )}
                        >
                            {grantedCount}
                        </span>{" "}
                        module{grantedCount === 1 ? "" : "s"} granted
                        {grantedCount === 0 && (
                            <span className="ml-1 hidden sm:inline">— grant at least one to save</span>
                        )}
                    </p>

                    <div className="flex gap-2">
                        <Button
                            type="button"
                            variant="outline"
                            onClick={handleCancel}
                            disabled={saveMutation.isPending}
                        >
                            Cancel
                        </Button>
                        <Button
                            type="submit"
                            disabled={saveMutation.isPending || grantedCount === 0 || !name.trim()}
                        >
                            {saveMutation.isPending
                                ? "Saving…"
                                : isEdit
                                    ? "Save changes"
                                    : "Create role"}
                        </Button>
                    </div>
                </div>
            </div>

            <ConfirmationModal
                isOpen={discardOpen}
                onClose={() => setDiscardOpen(false)}
                onConfirm={() => {
                    setDiscardOpen(false);
                    router.push(ROLES_INDEX);
                }}
                title="Discard your changes?"
                description={
                    isEdit
                        ? `"${initial?.name}" keeps the access it has now. Anything you changed here is lost.`
                        : "This role has not been created yet, so nothing is kept."
                }
                confirmLabel="Discard"
                cancelLabel="Keep editing"
                variant="warning"
            />
        </form>
    );
}

/** Back link shown above the form on both pages. */
export function RoleFormBackLink() {
    return (
        <Link
            href={ROLES_INDEX}
            className="mb-4 inline-flex items-center gap-1.5 text-sm text-[hsl(var(--muted-foreground))] transition-colors hover:text-[hsl(var(--foreground))]"
        >
            <ArrowLeft size={15} aria-hidden="true" />
            All roles
        </Link>
    );
}
