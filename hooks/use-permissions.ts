"use client";

import { useAuth } from "@/hooks/use-auth";
import {
    grantedModules,
    hasAccess,
    MODULES,
    primaryPathFor,
    slugPathFor,
    type AccessNeed,
    type ModuleKey,
} from "@/lib/permissions/modules";

/**
 * Client-side permission gating for owner-defined custom roles.
 *
 * THIS IS FOR DISPLAY ONLY. Hiding a button is a courtesy so people are not
 * shown controls that will fail; the actual boundary is requirePermission() on
 * the API routes plus the page gate in lib/supabase/middleware.ts. Never rely on
 * a hook to keep anyone out of anything.
 *
 * Built-in roles are deliberately unaffected — they always return true here and
 * keep being decided by requireRole()'s allow-lists server-side, so dropping
 * these hooks into an existing page cannot hide anything from a manager who can
 * see it today.
 */

/**
 * Can the current user use `mod` at `need` level?
 *
 * Pass "delete" to gate a delete control: the 'edit' level clears "write" but
 * not "delete", so a Save button and a Delete button on the same screen need
 * different needs or the Delete will show for someone the API will refuse.
 */
export function usePermission(mod: ModuleKey, need: AccessNeed = "read"): boolean {
    const { user, isLoading } = useAuth();

    // Unknown-yet: report false so nothing flashes into view and then vanishes.
    if (isLoading || !user) return false;
    if (user.role !== "custom") return true;

    return hasAccess(user.permissions ?? undefined, mod, need);
}

/**
 * The modules the current user may open, in registry order.
 * Returns every grantable module for a built-in role.
 */
export function useGrantedModules(): ModuleKey[] {
    const { user } = useAuth();

    if (!user) return [];
    if (user.role !== "custom") {
        return (Object.keys(MODULES) as ModuleKey[]).filter((k) => !MODULES[k].ownerOnly);
    }

    return grantedModules(user.permissions ?? undefined);
}

/**
 * Where to send a custom-role user who has nowhere specific to go — their first
 * granted module. Mirrors dashboardFor() in lib/supabase/middleware.ts.
 */
export function useLandingPath(): string {
    const { user } = useAuth();
    const granted = useGrantedModules();

    if (!user) return "/login";
    if (user.role === "owner") return "/owner/dashboard";
    if (user.role === "manager") return "/manager/dashboard";
    if (user.role === "supervisor") return "/supervisor/dashboard";
    if (user.role === "employee") return "/employee/dashboard";

    const [first] = granted;
    if (!first) return "/login";
    return user.role_slug ? slugPathFor(user.role_slug, first) : primaryPathFor(first);
}
