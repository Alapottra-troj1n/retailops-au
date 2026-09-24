"use client";

import { useMemo } from "react";
import { usePathname } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { apiGet } from "@/lib/api-client";
import { hasAnyGrant, isAddOnPage } from "@/lib/permissions/modules";
import type { PermissionMap } from "@/types/database";

type Role = "owner" | "manager" | "supervisor" | "employee" | "custom";

export interface AuthProfile {
    user_id: string;
    email: string;
    /**
     * The role this page should treat the user as. Normally their own. On a page
     * a manager, supervisor or Staff member can only open through an add-on role
     * it reads "custom" — see useAuth below. Use `base_role` for "who is this".
     */
    role: Role;
    /** The user's real role, whatever page they are on. */
    base_role: Role;
    first_name: string;
    last_name: string;
    business_id: string;
    business?: {
        business_id: string;
        business_name: string;
        timezone: string | null;
        state: string | null;
        [key: string]: unknown;
    };
    employee_id?: string;
    status?: string;
    can_order_liquor?: boolean;
    /** The PRIMARY custom role this user holds, if any. */
    custom_role_id?: string | null;
    /** Every custom role held, primary first. */
    custom_role_ids?: string[] | null;
    /**
     * The primary custom role's name, e.g. "Head Chef". This is what the UI
     * should show — "custom" is only the internal discriminator.
     */
    role_name?: string | null;
    role_names?: string[] | null;
    /**
     * That role's URL segment, e.g. "business-developer" — set only for a
     * custom-only user. Every in-app link for them is built from this; see
     * slugPathFor in lib/permissions.
     */
    role_slug?: string | null;
    /**
     * Module access merged across every custom role held. For a custom-only
     * user it is all they may do; for a manager, supervisor or Staff member it
     * is what their add-on roles grant on top. Null when there is none.
     * For display gating only — the API enforces the same matrix server-side via
     * requirePermission(), so hiding a button here is convenience, not security.
     */
    permissions?: PermissionMap | null;
    /** True when the owner is currently viewing as another user */
    is_impersonating?: boolean;
    /** The real owner's identity — populated when is_impersonating is true */
    real_owner?: {
        user_id: string;
        first_name: string;
        last_name: string;
    };
}

type AuthMeResponse = Omit<AuthProfile, "base_role">;

/**
 * Client-side hook to get the currently authenticated user.
 * Uses TanStack Query so data is cached & shared across components.
 *
 * ADD-ON PAGES
 *   A manager, supervisor or Staff member holding custom roles opens some pages
 *   only through those roles — Staff + "Head Chef" on /manager/roster. On such a
 *   page the server serves them exactly as it serves a custom-role user (see
 *   requirePermission), so this hook presents them the same way: `role` reads
 *   "custom" and every existing permission hook and page branch that already
 *   handles custom roles handles them too, with no page changes. On their own
 *   pages nothing is different. `base_role` always holds the truth.
 */
export function useAuth() {
    const pathname = usePathname();
    const {
        data,
        isLoading,
        error,
    } = useQuery<AuthMeResponse>({
        queryKey: ["auth-me"],
        queryFn: () => apiGet<AuthMeResponse>("/auth/me"),
        staleTime: 5 * 60 * 1000, // 5 min
        retry: false,
    });

    const user = useMemo<AuthProfile | null>(() => {
        if (!data) return null;
        const base_role = data.role;
        const onAddOnPage = hasAnyGrant(data.permissions) && isAddOnPage(base_role, pathname);
        return onAddOnPage
            ? { ...data, base_role, role: "custom", role_slug: null }
            : { ...data, base_role };
    }, [data, pathname]);

    const roleNames = (data?.role_names ?? []).filter(Boolean);
    const builtInLabel = data ? data.role.charAt(0).toUpperCase() + data.role.slice(1) : "";

    return {
        user,
        isLoading,
        isAuthenticated: !!user,
        error,
        fullName: user ? `${user.first_name} ${user.last_name}`.trim() : "",
        initials: user
            ? `${user.first_name?.[0] ?? ""}${user.last_name?.[0] ?? ""}`.toUpperCase()
            : "U",
        /**
         * What to call this user's role in the UI. A custom role shows the name
         * the owner gave it ("Head Chef"), never the literal "custom"; a built-in
         * role with add-ons shows both ("Manager + Bookkeeper"). Always the REAL
         * role, whatever page they are on.
         */
        roleLabel: data
            ? data.role === "custom"
                ? roleNames.length > 1
                    ? `${roleNames[0]} +${roleNames.length - 1}`
                    : data.role_name || "Custom Role"
                : roleNames.length > 0
                    ? `${data.role === "employee" ? "Staff" : builtInLabel} + ${roleNames[0]}${roleNames.length > 1 ? ` +${roleNames.length - 1}` : ""}`
                    : builtInLabel
            : "",
    };
}
