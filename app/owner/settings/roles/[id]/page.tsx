"use client";

import { useParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { DashboardLayout } from "@/components/layout";
import { Button } from "@/components/ui";
import { RoleForm, RoleFormBackLink, type RoleFormValues } from "@/components/settings/role-form";
import { apiGet } from "@/lib/api-client";
import { ShieldAlert } from "lucide-react";

/** Edit a custom role. */
export default function EditRolePage() {
    const params = useParams();
    const roleId = params.id as string;

    const { data: role, isLoading, error } = useQuery<
        RoleFormValues & { holders?: { user_id: string; name: string }[] }
    >({
        queryKey: ["custom-role", roleId],
        queryFn: () => apiGet(`/roles/${roleId}`),
        retry: false,
    });
    const holders = role?.holders ?? [];

    return (
        <DashboardLayout
            role="owner"
            pageTitle={role?.name ?? "Edit role"}
            pageDescription="Change the name, description, or what this role can reach"
        >
            <RoleFormBackLink />

            {isLoading && (
                // Skeleton rather than a spinner: the shape of what is loading is
                // known, so reserving it avoids the layout jumping on arrival.
                <div className="mx-auto max-w-3xl space-y-6" aria-busy="true" aria-live="polite">
                    <span className="sr-only">Loading role…</span>
                    <div className="h-32 animate-pulse rounded-2xl bg-[hsl(var(--muted))]" />
                    <div className="h-96 animate-pulse rounded-2xl bg-[hsl(var(--muted))]" />
                </div>
            )}

            {error && (
                <div className="mx-auto max-w-3xl rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-10 text-center">
                    <ShieldAlert
                        size={32}
                        aria-hidden="true"
                        className="mx-auto mb-3 text-[hsl(var(--muted-foreground))] opacity-40"
                    />
                    <p className="font-medium text-[hsl(var(--foreground))]">Role not found</p>
                    <p className="mt-1 text-sm text-[hsl(var(--muted-foreground))]">
                        It may have been deleted, or it belongs to another business.
                    </p>
                    <Button variant="outline" className="mt-5" asChild>
                        <Link href="/owner/settings/roles">Back to roles</Link>
                    </Button>
                </div>
            )}

            {/*
              Keyed on role_id so the form's useState initialisers actually re-run
              if the query resolves to a different role — mounting it with stale
              initial values is the classic way an edit form saves the wrong row.
            */}
            {/*
              Who a save here changes. A role can now be someone's second role or
              an add-on on top of Manager or Staff, so "the people with this job
              title" is no longer a safe guess — name them.
            */}
            {role && !isLoading && holders.length > 0 && (
                <div className="mx-auto mb-6 max-w-3xl rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-4 py-3 text-sm">
                    <p className="font-semibold text-[hsl(var(--foreground))]">
                        Saving changes what {holders.length === 1 ? "1 person" : `${holders.length} people`} can open
                    </p>
                    <p className="mt-1 text-[hsl(var(--muted-foreground))]">
                        {holders.map((h) => h.name || "Unnamed").join(", ")}
                    </p>
                </div>
            )}

            {role && !isLoading && <RoleForm key={role.role_id} initial={role} />}
        </DashboardLayout>
    );
}
