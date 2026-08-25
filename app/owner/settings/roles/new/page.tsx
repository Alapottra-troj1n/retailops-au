"use client";

import { DashboardLayout } from "@/components/layout";
import { RoleForm, RoleFormBackLink } from "@/components/settings/role-form";

/**
 * Create a custom role.
 *
 * A static segment, so it takes precedence over the sibling [id] route and
 * "new" can never be mistaken for a role id.
 */
export default function NewRolePage() {
    return (
        <DashboardLayout
            role="owner"
            pageTitle="New role"
            pageDescription="Name the role and choose which modules it can see or change"
        >
            <RoleFormBackLink />
            <RoleForm />
        </DashboardLayout>
    );
}
