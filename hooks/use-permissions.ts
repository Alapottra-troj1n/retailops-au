"use client";

import { useAuth } from "@/hooks/use-auth";
import {
    grantedModules,
    hasAccess,
    MODULES,
    resolveModuleAccess,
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

/** What the current user may do in one module. */
export interface ModulePermissions {
    /** Can open the module at all. */
    canRead: boolean;
    /** Can add and change records — the 'edit' level and above. */
    canWrite: boolean;
    /** Can destroy records — the 'write' level only. */
    canDelete: boolean;
    /**
     * Auth has not resolved yet, so the three flags above are all false and mean
     * "not known", not "denied". Gate a whole toolbar on this when a screen
     * would otherwise pop its buttons in a moment after the rows appear.
     */
    isLoading: boolean;
    /**
     * This user is on an owner-defined role, so the three flags above came from
     * their matrix rather than being blanket-true.
     *
     * Needed where a screen ALREADY restricts a control among the built-in roles
     * -- an owner-only Delete on a page managers can otherwise use. The flags
     * above are true for every built-in role by design, so combining them with
     * such a rule directly would hand managers a button this page has never
     * shown them. Branch on this instead:
     *
     *     const canRemove = isCustomRole ? canDelete : isOwner;
     *
     * which keeps the built-in rule exactly as it was and asks the matrix only
     * for the role that has one.
     */
    isCustomRole: boolean;
}

/**
 * The three answers a screen actually needs, in one call.
 *
 * WHY THIS AND NOT THREE usePermission() CALLS
 *   A page with a New button, a row Edit and a row Delete needs canWrite twice
 *   and canDelete once, and getting one of those needs wrong is invisible until
 *   someone hits an API that refuses them. Asking once per MODULE rather than
 *   once per BUTTON makes the three levels line up by construction, and makes
 *   the distinction that is easy to fumble — canWrite is not canDelete — a
 *   thing you have to type out rather than something you can forget.
 *
 * DISPLAY ONLY. Every flag here is a courtesy: it stops people being shown
 * controls that would fail. requirePermission() on the route is the boundary.
 */
export function useModulePermissions(mod: ModuleKey): ModulePermissions {
    const { user, isLoading } = useAuth();

    // Unknown-yet. Every flag false so nothing flashes into view and vanishes;
    // isLoading is how a caller tells that apart from a denial.
    if (isLoading || !user) {
        return {
            canRead: false, canWrite: false, canDelete: false,
            isLoading: true, isCustomRole: false,
        };
    }

    // The decision itself is pure and lives in lib/permissions, where it is
    // covered by the custom-roles suite. This only supplies the inputs.
    return { ...resolveModuleAccess(user.role, user.permissions, mod), isLoading: false };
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
