"use client";

import { useQuery } from "@tanstack/react-query";
import { apiGet } from "@/lib/api-client";
import type { PermissionMap } from "@/types/database";

export interface AuthProfile {
    user_id: string;
    email: string;
    role: "owner" | "manager" | "supervisor" | "employee" | "custom";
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
    /** Set only when role is "custom" — the CustomRole this user holds. */
    custom_role_id?: string | null;
    /**
     * The owner-supplied name of that role, e.g. "Head Chef". This is what the
     * UI should show — "custom" is only the internal discriminator.
     */
    role_name?: string | null;
    /**
     * That role's URL segment, e.g. "business-developer". Every in-app link for
     * a custom role is built from this — see slugPathFor in lib/permissions.
     */
    role_slug?: string | null;
    /**
     * Module access matrix for a custom role; null for the four built-in roles.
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

/**
 * Client-side hook to get the currently authenticated user.
 * Uses TanStack Query so data is cached & shared across components.
 */
export function useAuth() {
    const {
        data: user,
        isLoading,
        error,
    } = useQuery<AuthProfile>({
        queryKey: ["auth-me"],
        queryFn: () => apiGet<AuthProfile>("/auth/me"),
        staleTime: 5 * 60 * 1000, // 5 min
        retry: false,
    });

    return {
        user: user ?? null,
        isLoading,
        isAuthenticated: !!user,
        error,
        fullName: user ? `${user.first_name} ${user.last_name}`.trim() : "",
        initials: user
            ? `${user.first_name?.[0] ?? ""}${user.last_name?.[0] ?? ""}`.toUpperCase()
            : "U",
        /**
         * What to call this user's role in the UI. A custom role shows the name
         * the owner gave it ("Head Chef"), never the literal "custom".
         */
        roleLabel: user
            ? user.role === "custom"
                ? user.role_name || "Custom Role"
                : user.role.charAt(0).toUpperCase() + user.role.slice(1)
            : "",
    };
}
