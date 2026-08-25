/**
 * The module registry — the single source of truth for what a permissionable
 * "module" is, which page paths it owns, and which API prefixes it covers.
 *
 * Everything else derives from this table: the matrix the owner ticks on
 * /owner/settings/roles, the nav a custom-role user sees, the middleware page
 * gate, and the requirePermission() checks in API routes. Adding a module means
 * adding one entry here — not touching four files.
 *
 * The keys were taken from the four nav arrays in components/layout/sidebar.tsx
 * and the route inventory under app/.
 */

import type { AccessLevel, PermissionMap } from '@/types/database';

export type { AccessLevel, PermissionMap };

export type ModuleKey =
    | 'dashboard'
    | 'employees'
    | 'roster'
    | 'shifts'
    | 'availability'
    | 'attendance'
    | 'timesheets'
    | 'leave'
    | 'approvals'
    | 'payroll'
    | 'sales'
    | 'analytics'
    | 'checklists'
    | 'compliance'
    | 'visitor_log'
    | 'order_guide'
    | 'orders'
    | 'audit'
    | 'settings';

export interface ModuleDef {
    /** Shown in the permission matrix and as the nav label. */
    label: string;
    /** One-line explanation shown under the label in the matrix. */
    description: string;
    /**
     * lucide-react icon name. Resolved to a component in the sidebar rather than
     * imported here, so this file stays free of JSX and can be imported by the
     * edge middleware.
     */
    icon: string;
    /**
     * Page paths this module owns, most-specific first. The first entry is the
     * one a custom-role user is navigated to, so put the /manager variant first
     * where one exists — those pages are written for non-owners.
     */
    paths: string[];
    /** API path prefixes this module covers. Used by moduleForApiPath(). */
    api: string[];
    /**
     * Never grantable to a custom role, at any level. Reserved for surfaces that
     * would let a non-owner see the whole business or escalate their own
     * privileges.
     */
    ownerOnly?: boolean;
}

export const MODULES: Record<ModuleKey, ModuleDef> = {
    dashboard: {
        label: 'Dashboard',
        description: 'Landing page with headline figures for the business.',
        icon: 'LayoutDashboard',
        paths: ['/manager/dashboard', '/owner/dashboard'],
        api: ['/api/dashboard'],
    },
    employees: {
        label: 'Employees',
        description: 'Staff records, contact details and employment terms.',
        icon: 'Users',
        paths: ['/manager/team', '/owner/employees'],
        api: ['/api/employees', '/api/managers'],
    },
    roster: {
        label: 'Roster',
        description: 'Build and publish the schedule.',
        icon: 'CalendarDays',
        paths: ['/manager/roster', '/owner/roster'],
        api: ['/api/rosters', '/api/shift-type-templates'],
    },
    shifts: {
        label: 'My Shifts',
        description: 'Their own upcoming shifts and swap requests.',
        icon: 'CalendarCheck',
        paths: ['/manager/shifts', '/employee/shifts'],
        api: ['/api/shifts', '/api/shift'],
    },
    availability: {
        label: 'Availability',
        description: 'Their own availability for rostering.',
        icon: 'CalendarRange',
        paths: ['/employee/availability'],
        api: ['/api/availability'],
    },
    attendance: {
        label: 'Attendance',
        description: 'Clock-in and clock-out records.',
        icon: 'Clock',
        paths: ['/manager/attendance', '/owner/attendance'],
        api: ['/api/attendance'],
    },
    timesheets: {
        label: 'Timesheets',
        description: 'Worked hours awaiting review and approval.',
        icon: 'FileText',
        paths: ['/manager/timesheets', '/owner/timesheets'],
        api: ['/api/timesheets'],
    },
    leave: {
        label: 'Leave',
        description: 'Leave requests, balances and leave types.',
        icon: 'Palmtree',
        paths: ['/manager/leave', '/owner/leave'],
        api: ['/api/leave'],
    },
    approvals: {
        label: 'Approvals',
        description: 'Queue of items waiting on a decision.',
        icon: 'ShieldCheck',
        paths: ['/manager/approvals', '/owner/approvals'],
        api: ['/api/checklist-review', '/api/compliance-submissions'],
    },
    payroll: {
        label: 'Payroll',
        description: 'Pay runs, pay rates and the Xero export. Includes pay figures.',
        icon: 'DollarSign',
        paths: ['/owner/payroll'],
        api: ['/api/payroll', '/api/payroller', '/api/xero'],
    },
    sales: {
        label: 'Sales',
        description: 'Takings by shift, dockets and sales summaries.',
        icon: 'Receipt',
        paths: ['/owner/sales'],
        api: ['/api/sales'],
    },
    analytics: {
        label: 'Analytics',
        description: 'Labour cost and performance reporting across the business.',
        icon: 'BarChart3',
        paths: ['/owner/analytics'],
        api: ['/api/analytics'],
    },
    checklists: {
        label: 'Checklists',
        description: 'Opening and closing checklists and their audit trail.',
        icon: 'ClipboardList',
        paths: ['/manager/checklists', '/owner/checklists'],
        api: ['/api/checklist-items', '/api/checklist-templates'],
    },
    compliance: {
        label: 'Compliance',
        description: 'Compliance log templates, submissions and reports.',
        icon: 'ClipboardCheck',
        paths: ['/manager/compliance', '/owner/compliance'],
        api: ['/api/compliance-templates', '/api/compliance-reports'],
    },
    visitor_log: {
        label: 'Visitor Log',
        description: 'Sign-in register for contractors and visitors.',
        icon: 'UserCheck',
        paths: ['/manager/visitor-log', '/owner/visitor-log'],
        api: ['/api/visitor-logs'],
    },
    order_guide: {
        label: 'Order Guide',
        description: 'Suppliers, product catalogue and order categories.',
        icon: 'Package',
        paths: ['/manager/order-guide', '/owner/order-guide'],
        api: ['/api/order-guide-items', '/api/order-categories', '/api/order-suppliers', '/api/order-reports'],
    },
    orders: {
        label: 'Orders',
        description: 'Placing the daily stock order.',
        icon: 'ShoppingCart',
        paths: ['/manager/orders', '/owner/orders'],
        api: ['/api/daily-orders'],
    },

    // ── Never grantable ──────────────────────────────────────────────────────
    audit: {
        label: 'Audit Log',
        description: 'Every privileged change made in the business.',
        icon: 'ScrollText',
        paths: ['/owner/audit'],
        api: ['/api/audit-log'],
        ownerOnly: true,
    },
    settings: {
        label: 'Settings',
        description: 'Business settings, billing, integrations and roles.',
        icon: 'Settings',
        paths: ['/owner/settings', '/manager/settings'],
        api: ['/api/business', '/api/roles', '/api/holidays', '/api/stripe'],
        ownerOnly: true,
    },
};

export const MODULE_KEYS = Object.keys(MODULES) as ModuleKey[];

/** The modules an owner may actually put on a custom role's matrix. */
export const GRANTABLE_MODULES = MODULE_KEYS.filter((k) => !MODULES[k].ownerOnly);

export const ACCESS_LEVELS: AccessLevel[] = ['none', 'read', 'write'];

export function isModuleKey(value: unknown): value is ModuleKey {
    return typeof value === 'string' && Object.prototype.hasOwnProperty.call(MODULES, value);
}

export function isAccessLevel(value: unknown): value is AccessLevel {
    return value === 'none' || value === 'read' || value === 'write';
}

/**
 * The path a custom-role user should be sent to for a module — the first entry,
 * which is the /manager variant wherever one exists.
 *
 * This is the CANONICAL path: the page that actually gets rendered. A custom
 * role sees a prettier URL built from its own slug (see slugPathFor), which the
 * middleware rewrites back onto this one.
 */
export function primaryPathFor(mod: ModuleKey): string {
    return MODULES[mod].paths[0];
}

// ── Role-slug URLs ───────────────────────────────────────────────────────────
// A custom role browses under its own name — /business-developer/sales rather
// than /owner/sales, which reads as a lie to anyone who is not an owner. The
// pages themselves are NOT duplicated: lib/supabase/middleware.ts rewrites the
// slug URL onto the canonical path above, so the browser shows one thing and
// Next renders the other.

/**
 * Every top-level segment under app/, plus the words a role must not be able to
 * impersonate. A role slug that collided with one of these would either be
 * shadowed by the real route (Next matches static segments first) or, worse,
 * make a custom role's URLs indistinguishable from an owner's.
 */
export const RESERVED_SLUGS = new Set([
    'api', 'employee', 'forgot-password', 'kiosk', 'login', 'manager',
    'onboarding', 'owner', 'pricing', 'profile', 'register', 'reset-password',
    'supervisor', 'admin', 'auth', 'settings', 'static', 'public', 'assets',
    '_next', 'favicon.ico', 'sw.js', 'manifest.json', 'icons',
]);

/**
 * "Business Developer" -> "business-developer".
 *
 * Deliberately strips to ASCII alphanumerics and single hyphens: the result goes
 * in a URL path segment, so anything that would need percent-encoding makes the
 * address bar uglier than the /owner/ path this exists to replace.
 */
export function slugify(name: string): string {
    return name
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '') // strip accents rather than encode them
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40);
}

/** Is this slug usable as the first path segment of a role's URLs? */
export function isValidSlug(slug: string): boolean {
    if (!slug) return false;
    if (RESERVED_SLUGS.has(slug)) return false;
    // A purely numeric slug would be ambiguous with an id segment.
    if (/^\d+$/.test(slug)) return false;
    return /^[a-z0-9][a-z0-9-]*$/.test(slug);
}

/**
 * The last segments of a module's canonical path — 'sales' from '/owner/sales',
 * 'visitor-log' from '/manager/visitor-log'. This is what follows the role slug.
 */
export function moduleSuffix(mod: ModuleKey): string {
    return primaryPathFor(mod).split('/').slice(2).join('/');
}

/** '/business-developer/sales' for a role slugged 'business-developer'. */
export function slugPathFor(roleSlug: string, mod: ModuleKey): string {
    return `/${roleSlug}/${moduleSuffix(mod)}`;
}

/** Built once: module suffix -> canonical path. Used to reverse a slug URL. */
const SUFFIX_TO_CANONICAL: Record<string, string> = (() => {
    const map: Record<string, string> = {};
    for (const key of MODULE_KEYS) map[moduleSuffix(key)] = primaryPathFor(key);
    return map;
})();

/**
 * Reverse a slug URL onto the page that should actually render.
 *
 *   ('business-developer', '/business-developer/orders/abc-123')
 *     -> { module: 'orders', canonicalPath: '/manager/orders/abc-123' }
 *
 * Returns null when the path is not under this slug or names no known module —
 * and the caller must treat null as a denial, never as a pass-through.
 */
export function resolveSlugPath(
    roleSlug: string,
    pathname: string
): { module: ModuleKey; canonicalPath: string } | null {
    const prefix = `/${roleSlug}`;
    if (pathname !== prefix && !pathname.startsWith(prefix + '/')) return null;

    const rest = pathname.slice(prefix.length).replace(/^\//, '');
    if (!rest) return null;

    // Longest suffix first, so a two-segment module beats a one-segment prefix
    // of it. Nothing in the registry needs this today; it stops the next added
    // module from silently resolving to the wrong page.
    const suffixes = Object.keys(SUFFIX_TO_CANONICAL).sort((a, b) => b.length - a.length);

    for (const suffix of suffixes) {
        if (rest === suffix || rest.startsWith(suffix + '/')) {
            const tail = rest.slice(suffix.length);
            const mod = MODULE_KEYS.find((k) => moduleSuffix(k) === suffix)!;
            return { module: mod, canonicalPath: SUFFIX_TO_CANONICAL[suffix] + tail };
        }
    }

    return null;
}

/**
 * Longest-prefix match, so /manager/roster/2026-01-05 resolves to `roster` and a
 * more specific registered path always beats a shorter one that also matches.
 *
 * Returns undefined for an unregistered path. Callers MUST treat undefined as a
 * denial rather than a pass — an unmapped page is one nobody has decided the
 * permissions for yet, and defaulting it open is how a payroll screen leaks.
 */
function longestPrefixMatch(pathname: string, pick: (d: ModuleDef) => string[]): ModuleKey | undefined {
    let best: ModuleKey | undefined;
    let bestLength = -1;

    for (const key of MODULE_KEYS) {
        for (const prefix of pick(MODULES[key])) {
            // Guard against /owner/salesforce matching the /owner/sales prefix.
            const matches = pathname === prefix || pathname.startsWith(prefix + '/');
            if (matches && prefix.length > bestLength) {
                best = key;
                bestLength = prefix.length;
            }
        }
    }

    return best;
}

/** Which module owns a page path, e.g. '/manager/roster/week/3' -> 'roster'. */
export function moduleForPath(pathname: string): ModuleKey | undefined {
    return longestPrefixMatch(pathname, (d) => d.paths);
}

/** Which module owns an API path, e.g. '/api/rosters/abc' -> 'roster'. */
export function moduleForApiPath(pathname: string): ModuleKey | undefined {
    return longestPrefixMatch(pathname, (d) => d.api);
}

// ── Matrix evaluation ────────────────────────────────────────────────────────
// These live here rather than in ./index because the edge middleware and client
// components both need them, and ./index pulls in lib/auth (and through it
// next/cache and the service-role client). This file has no runtime deps.

/**
 * Does this matrix grant `need` on `mod`?
 *
 * 'write' satisfies a 'read' requirement — someone who can edit the roster can
 * obviously view it. 'none', an absent key, and a malformed map all fail.
 */
export function hasAccess(
    perms: PermissionMap | undefined | null,
    mod: ModuleKey,
    need: 'read' | 'write'
): boolean {
    if (!perms || typeof perms !== 'object') return false;

    // An ownerOnly module is never grantable, so even a matrix that somehow
    // carries a level for it (hand-edited row, older data) is ignored. This is
    // the last line of defence behind the API's write-time validation.
    if (MODULES[mod]?.ownerOnly) return false;

    const level = perms[mod];
    if (level === 'write') return true;
    if (level === 'read') return need === 'read';
    return false;
}

/** The modules a matrix grants at all, in registry order — used to build the nav. */
export function grantedModules(perms: PermissionMap | undefined | null): ModuleKey[] {
    return GRANTABLE_MODULES.filter((key) => hasAccess(perms, key, 'read'));
}

/**
 * Normalise an owner-submitted matrix: drop unknown keys, drop ownerOnly keys,
 * drop illegal levels, and drop explicit 'none' entries so the stored blob only
 * ever contains real grants.
 *
 * Returns the clean map plus what was rejected, so the API can 400 with a
 * specific message rather than silently storing something different from what
 * the owner ticked. Hand-rolled rather than schema-based because this repo has
 * no zod (see the same note at lib/utils/docket.ts:4).
 */
export function normalisePermissions(input: unknown): {
    permissions: PermissionMap;
    unknownModules: string[];
    forbiddenModules: string[];
    invalidLevels: string[];
} {
    const permissions: PermissionMap = {};
    const unknownModules: string[] = [];
    const forbiddenModules: string[] = [];
    const invalidLevels: string[] = [];

    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        return { permissions, unknownModules, forbiddenModules, invalidLevels };
    }

    for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
        if (!isModuleKey(key)) {
            unknownModules.push(key);
            continue;
        }
        if (MODULES[key].ownerOnly) {
            forbiddenModules.push(key);
            continue;
        }
        if (!isAccessLevel(value)) {
            invalidLevels.push(`${key}: ${String(value)}`);
            continue;
        }
        if (value === 'none') continue; // absent == none; don't store noise
        permissions[key] = value;
    }

    return { permissions, unknownModules, forbiddenModules, invalidLevels };
}
