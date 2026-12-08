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

import type { AccessLevel, AccessNeed, PermissionMap } from '@/types/database';

export type { AccessLevel, AccessNeed, PermissionMap };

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
    | 'training'
    | 'audit'
    | 'settings'
    | 'messages';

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
     * Extra terms the sidebar search matches on, beyond the label.
     *
     * Two jobs. First, the former names survive the rename — staff will type
     * "checklist" and "order guide" for years after the labels changed, and a
     * search that answers "no results" to the name they have always used reads
     * as the feature being gone. Second, the words people actually say for a
     * thing rarely match the label we chose: "clock in" for Attendance,
     * "holiday" for Leave, "staff" for Employees.
     */
    aliases?: string[];
    /**
     * Other modules this one's PAGE reads from, and therefore cannot function
     * without. Granting this module implies READ on each of them — see
     * impliedReadModules().
     *
     * These are not a wish-list: each entry is an endpoint the page actually
     * fetches on load. Granting "Roster: Full access" and nothing else used to
     * produce a roster with no shifts and no staff on it, because /api/shift
     * and /api/employees belong to other modules and returned 401.
     */
    requires?: ModuleKey[];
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
        description: 'Headline figures for the whole venue.',
        icon: 'LayoutDashboard',
        paths: ['/manager/dashboard', '/owner/dashboard'],
        api: ['/api/dashboard'],
        // 'shifts' read is the caller's OWN published shifts only (see
        // authoriseShiftRead in lib/roster-guards.ts) — it no longer opens
        // the whole roster, drafts included.
        requires: ['shifts'],
    },
    employees: {
        label: 'Employees',
        description: 'Staff records and contact details. Full access can also change who is a manager.',
        icon: 'Users',
        paths: ['/manager/team', '/owner/employees'],
        api: ['/api/employees', '/api/managers'],
        aliases: ['staff', 'people', 'team', 'workers', 'crew'],
    },
    roster: {
        label: 'Roster',
        description: 'The schedule. Add & edit can create, edit, copy and publish shifts; Full access can also delete them.',
        icon: 'CalendarDays',
        paths: ['/manager/roster', '/owner/roster'],
        // /api/shift is the roster's shift surface: every create, edit, copy,
        // publish and delete there needs 'roster' (ROSTER_AUDIT.md 1.2).
        api: ['/api/rosters', '/api/shift-type-templates', '/api/shift'],
        aliases: ['schedule', 'rota', 'shifts', 'rostering'],
        // Rostering IS assigning shifts to people on given days, so the staff
        // list, the shifts and their availability are the roster itself, not
        // extras — a roster with no names and no shifts on it is not a roster.
        //
        // Task Management and Approvals are deliberately NOT here. Attaching
        // tasks to a shift is a different job from rostering it, and it needs
        // its own grant; likewise the approvals queue. The roster page hides
        // both when they are not held. What the implied `employees` read buys
        // is a NAME on a row, and nothing more: it is served redacted, and it
        // does not open the Employees module or its profile pages.
        //
        // `shifts` is deliberately NOT here. /api/shift accepts 'roster'
        // directly (requireAnyPermission), so implying it bought nothing — and
        // it leaked: a shift's TASK list also accepts 'shifts', so implying it
        // handed a roster-only role read of the very thing Task Management is
        // supposed to gate.
        requires: ['employees', 'availability'],
    },
    shifts: {
        label: 'My Shifts',
        description: 'Their own shifts, their tasks and swap requests. Does not manage the roster.',
        icon: 'CalendarClock',
        paths: ['/manager/shifts', '/employee/shifts'],
        // Their OWN shifts only. /api/shift answers a 'shifts'-only caller
        // with the caller's own published shifts, and refuses every write:
        // this grant used to create, reassign and publish anyone's shift.
        api: ['/api/shifts'],
        requires: ['attendance', 'orders'],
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
        description: 'Clock-in and clock-out records for all staff.',
        icon: 'Fingerprint',
        paths: ['/manager/attendance', '/owner/attendance'],
        api: ['/api/attendance'],
        aliases: ['clock in', 'clock out', 'timeclock', 'time clock', 'sign in'],
        // Not 'shifts': the page compares clock-ins with the PUBLISHED
        // roster, which /api/shift serves to a direct Attendance grant itself.
        // Implying 'shifts' used to hand it every shift, drafts included.
        requires: ['employees', 'checklists'],
    },
    timesheets: {
        label: 'Timesheets',
        description: 'Worked hours. Full access can edit and approve them.',
        icon: 'FileText',
        paths: ['/manager/timesheets', '/owner/timesheets'],
        api: ['/api/timesheets'],
        requires: ['employees'],
    },
    leave: {
        label: 'Leave',
        description: 'Leave requests and balances. Full access can approve them.',
        icon: 'Umbrella',
        paths: ['/manager/leave', '/owner/leave'],
        api: ['/api/leave'],
        aliases: ['holiday', 'annual leave', 'sick', 'time off', 'absence'],
    },
    approvals: {
        label: 'Approvals',
        description: 'The queue of items waiting on a decision.',
        icon: 'CheckCheck',
        paths: ['/manager/approvals', '/owner/approvals'],
        api: ['/api/checklist-review', '/api/compliance-submissions'],
    },
    payroll: {
        label: 'Payroll',
        description: 'Pay runs, pay rates and the Xero export — including what everyone earns.',
        icon: 'DollarSign',
        paths: ['/owner/payroll'],
        api: ['/api/payroll', '/api/payroller', '/api/xero'],
        aliases: ['pay run', 'pay', 'wages', 'xero', 'stp', 'payslip'],
    },
    sales: {
        label: 'Sales',
        description: 'Takings by shift, dockets and sales summaries.',
        icon: 'Receipt',
        paths: ['/owner/sales'],
        api: ['/api/sales'],
        aliases: ['takings', 'revenue', 'docket', 'dockets', 'till'],
    },
    analytics: {
        label: 'Analytics',
        description: 'Labour cost and performance reporting across the venue.',
        icon: 'BarChart3',
        paths: ['/owner/analytics'],
        api: ['/api/analytics'],
        aliases: ['report', 'reports', 'insights', 'labour cost', 'reporting'],
        requires: ['sales'],
    },
    checklists: {
        label: 'Task Management',
        description: 'Opening and closing task lists, and their audit trail.',
        icon: 'ClipboardList',
        paths: ['/manager/checklists', '/owner/checklists'],
        api: ['/api/checklist-items', '/api/checklist-templates'],
        aliases: ['checklist', 'checklists', 'task', 'tasks', 'todo', 'prep', 'opening', 'closing'],
        requires: ['roster', 'compliance', 'order_guide'],
    },
    compliance: {
        label: 'Compliance',
        description: 'Compliance logs, submissions and reports.',
        icon: 'ShieldCheck',
        paths: ['/manager/compliance', '/owner/compliance'],
        api: ['/api/compliance-templates', '/api/compliance-reports', '/api/compliance-analytics'],
    },
    visitor_log: {
        label: 'Visitor Log',
        description: 'Sign-in register for contractors and visitors.',
        icon: 'UserCheck',
        paths: ['/manager/visitor-log', '/owner/visitor-log'],
        // The photo upload for a visitor record (migration 068) lives under
        // /api/upload like the other uploads; mapped here so a custom role with
        // Visitor Log access may attach photos.
        api: ['/api/visitor-logs', '/api/upload/visitor-attachment'],
        aliases: ['visitor', 'contractor', 'sign in book', 'guest'],
    },
    order_guide: {
        label: 'Order Management',
        description: 'Suppliers, product catalogue and order categories.',
        icon: 'BookOpen',
        paths: ['/manager/order-guide', '/owner/order-guide'],
        // /api/order-reports is listed here for its GET, the report archive.
        // Its POST — confirming the daily order — is gated on `orders` instead;
        // see the note on that handler. One URL, two jobs, and the registry can
        // only name one owner.
        api: ['/api/order-guide-items', '/api/order-categories', '/api/order-suppliers', '/api/order-reports'],
        aliases: ['order guide', 'guide', 'catalogue', 'catalog', 'stock', 'supplier', 'suppliers', 'produce', 'products'],
        requires: ['orders'],
    },
    orders: {
        label: 'Orders',
        description: 'The daily stock order. Full access can place it.',
        icon: 'ShoppingCart',
        paths: ['/manager/orders', '/owner/orders'],
        api: ['/api/daily-orders'],
        aliases: ['daily order', 'place order', 'purchase', 'ordering'],
    },
    training: {
        label: 'Training',
        description: 'Training & SOP Hub: the training library, packs, assigning training and the completion dashboard. Everyone sees their own training without this.',
        icon: 'GraduationCap',
        paths: ['/manager/training', '/owner/training'],
        // /api/training/me is a person's OWN training and is open to every
        // signed-in staff member; the routes under it call getAuthUser().
        api: ['/api/training'],
        aliases: ['sop', 'sops', 'lms', 'course', 'courses', 'induction', 'onboarding', 'learning', 'how to'],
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
    messages: {
        label: 'Announcements',
        description: 'Send announcements — reminders, instructions and warnings — to staff, and see who has read them.',
        icon: 'Megaphone',
        paths: ['/owner/announcements', '/manager/announcements'],
        api: ['/api/messages'],
        // Owners and managers only (built-in prefix access); never granted to a custom role.
        ownerOnly: true,
    },
};

export const MODULE_KEYS = Object.keys(MODULES) as ModuleKey[];

/** The modules an owner may actually put on a custom role's matrix. */
export const GRANTABLE_MODULES = MODULE_KEYS.filter((k) => !MODULES[k].ownerOnly);

/** Ascending. The order the matrix renders them in. */
export const ACCESS_LEVELS: AccessLevel[] = ['none', 'read', 'edit', 'write'];

/**
 * Where each level sits on the scale. Higher contains lower.
 *
 * The single source of truth for "does X satisfy Y" — hasAccess compares this
 * against NEED_RANK rather than enumerating cases, so adding a level is one
 * entry here instead of a new branch in every comparison.
 */
const LEVEL_RANK: Record<AccessLevel, number> = {
    none: 0,
    read: 1,
    edit: 2,
    write: 3,
};

/**
 * What each operation demands, in the same units.
 *
 * 'write' is the need every mutating route raises, and 'edit' clears it. Only an
 * HTTP DELETE raises 'delete', which is what separates the two top levels.
 */
const NEED_RANK: Record<AccessNeed, number> = {
    read: 1,
    write: 2,
    delete: 3,
};

/**
 * What each level is CALLED in the UI.
 *
 * 'write' is labelled "Full access" because that is what it actually grants —
 * hasAccess() treats each level as satisfying the ones below it, so a "write"
 * role can view and change the module as well as delete from it. Calling it
 * "Write" implied a narrower thing than it grants.
 *
 * The STORED values are load-bearing. 'write' is written in every CustomRole
 * row and in every requirePermission() call across ~77 API routes; renaming it
 * would be a migration and a breaking change to buy a different string in the
 * database. 'edit' was added ABOVE 'read' and BELOW 'write' precisely so no
 * existing row changes meaning.
 */
export const ACCESS_LEVEL_LABELS: Record<AccessLevel, string> = {
    none: 'No access',
    read: 'View only',
    edit: 'Add & edit',
    write: 'Full access',
};

/** One-line explanation of each level, shown under the control. */
export const ACCESS_LEVEL_HINTS: Record<AccessLevel, string> = {
    none: 'Hidden from this person entirely',
    read: 'Can open and read, cannot change anything',
    edit: 'Can open, add and change records — but cannot delete them',
    write: 'Can open, add, change and delete',
};

// ── Grouping ─────────────────────────────────────────────────────────────────
// Seventeen grantable modules in one flat list is the thing that makes the
// matrix hard to read: nothing tells the owner where "Payroll" sits relative to
// "Timesheets", so every row has to be read individually. Grouping them by what
// they are ABOUT lets an owner scan to the right section and skip the rest.

export type ModuleGroupKey = 'overview' | 'people' | 'time' | 'finance' | 'operations';

export const MODULE_GROUPS: { key: ModuleGroupKey; label: string; description: string }[] = [
    { key: 'overview',   label: 'Overview',            description: 'The landing page' },
    { key: 'people',     label: 'People & scheduling', description: 'Who works, and when' },
    { key: 'time',       label: 'Time & attendance',   description: 'Hours worked and time off' },
    { key: 'finance',    label: 'Finance',             description: 'Pay, takings and reporting' },
    { key: 'operations', label: 'Operations',          description: 'Day-to-day running of the venue' },
];

/**
 * Which group each module belongs to, in the order it should appear.
 *
 * `roster` sits in operations rather than people so this matrix matches the
 * sidebar, where Roster is the first tab of Operations — an owner ticking
 * boxes here and an employee reading the nav should see the same shape.
 */
export const MODULES_BY_GROUP: Record<ModuleGroupKey, ModuleKey[]> = {
    overview:   ['dashboard'],
    people:     ['employees', 'shifts', 'availability'],
    time:       ['attendance', 'timesheets', 'leave', 'approvals'],
    finance:    ['payroll', 'sales', 'analytics'],
    operations: ['roster', 'checklists', 'compliance', 'visitor_log', 'training', 'order_guide', 'orders'],
};

export function isModuleKey(value: unknown): value is ModuleKey {
    return typeof value === 'string' && Object.prototype.hasOwnProperty.call(MODULES, value);
}

export function isAccessLevel(value: unknown): value is AccessLevel {
    return typeof value === 'string' && Object.prototype.hasOwnProperty.call(LEVEL_RANK, value);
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
    'api', 'app', 'employee', 'forgot-password', 'kiosk', 'login', 'manager',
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

/**
 * WHICH of a module's paths `pathname` actually sits under.
 *
 * Most modules own two — `/manager/orders` and `/owner/orders` — and callers
 * that need to strip the prefix off a deep link must strip the one the visitor
 * actually used. `primaryPathFor` returns `paths[0]` and is the wrong tool for
 * that: an owner arriving at `/owner/orders/abc-123` does not match
 * `/manager/orders`, so slicing by the primary path silently produced an empty
 * remainder and dropped the id.
 *
 * Same boundary rule as `longestPrefixMatch`, so `/owner/salesforce` can never
 * be read as sitting under `/owner/sales`.
 */
export function matchedPathFor(mod: ModuleKey, pathname: string): string | undefined {
    let best: string | undefined;

    for (const prefix of MODULES[mod].paths) {
        const matches = pathname === prefix || pathname.startsWith(prefix + '/');
        if (matches && (best === undefined || prefix.length > best.length)) {
            best = prefix;
        }
    }

    return best;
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
 * Levels are a scale and each contains the one below it: someone who can edit
 * the roster can obviously view it. The one distinction that is easy to get
 * backwards — 'edit' satisfies a 'write' need (adding and changing records) but
 * NOT a 'delete' need, which is the whole point of the level existing.
 *
 * 'none', an absent key, an unrecognised level and a malformed map all fail.
 */
export function hasAccess(
    perms: PermissionMap | undefined | null,
    mod: ModuleKey,
    need: AccessNeed
): boolean {
    if (!perms || typeof perms !== 'object') return false;

    // An ownerOnly module is never grantable, so even a matrix that somehow
    // carries a level for it (hand-edited row, older data) is ignored. This is
    // the last line of defence behind the API's write-time validation.
    if (MODULES[mod]?.ownerOnly) return false;

    const level = perms[mod];
    // Fails closed on anything not on the scale, including a level written by a
    // newer version of this file than the one evaluating it.
    if (!isAccessLevel(level)) return false;

    const required = NEED_RANK[need];
    if (required === undefined) return false;

    return LEVEL_RANK[level] >= required;
}

/** What one user may do in one module. See resolveModulePermissions. */
export interface ResolvedModuleAccess {
    canRead: boolean;
    /** Add and change records — the 'edit' level and above. */
    canWrite: boolean;
    /** Destroy records — the 'write' level only. */
    canDelete: boolean;
    /** The answers came from a matrix rather than being blanket-true. */
    isCustomRole: boolean;
}

/**
 * The three answers a screen needs about one module, for one user.
 *
 * WHY BUILT-IN ROLES ARE BLANKET-TRUE
 *   They have no matrix — an owner or manager is decided by requireRole()'s
 *   allow-lists on the route, and always has been. Returning true for them is
 *   what lets this be dropped into an existing page without hiding a control
 *   someone can use today. Screens that ALREADY restrict a control among the
 *   built-in roles (an owner-only Delete on a page managers can otherwise use)
 *   must keep that rule themselves and branch on `isCustomRole`; combining
 *   these flags with such a rule directly would hand managers a new button.
 *
 * Lives here rather than in the hook so it can be tested: the hook is a thin
 * wrapper that supplies role and permissions from auth context, and this is the
 * part with the branching worth pinning.
 */
export function resolveModuleAccess(
    role: string | null | undefined,
    permissions: PermissionMap | null | undefined,
    mod: ModuleKey
): ResolvedModuleAccess {
    if (role !== 'custom') {
        return { canRead: true, canWrite: true, canDelete: true, isCustomRole: false };
    }
    const perms = permissions ?? undefined;
    return {
        canRead: hasAccess(perms, mod, 'read'),
        canWrite: hasAccess(perms, mod, 'write'),
        canDelete: hasAccess(perms, mod, 'delete'),
        isCustomRole: true,
    };
}

/**
 * Modules a matrix can READ only because a granted module declares it needs
 * them — see ModuleDef.requires.
 *
 * WHY THIS EXISTS
 *   A module's page is not self-contained. The roster reads staff, shifts,
 *   availability, checklist templates and the approvals queue; nine of the
 *   seventeen grantable modules are like this. Before implication, granting
 *   "Roster: Full access" alone produced a roster page whose own endpoint
 *   worked and whose five supporting endpoints all returned 401 — a roster
 *   with no shifts and no staff on it, which reads as the feature being broken
 *   rather than as a permission that was never granted.
 *
 * DELIBERATELY NOT TRANSITIVE. Only DIRECT grants imply their own requirements;
 * an implied module does not go on to imply its own. Two reasons: `checklists`
 * requires `roster` and `roster` requires `checklists`, so a transitive walk
 * needs cycle handling for no benefit — and one hop is the whole need, since a
 * page only fetches its own supporting endpoints, not its dependencies'.
 *
 * READ ONLY, AND API ONLY. This never grants write or delete, and it is
 * deliberately absent from grantedModules() below: an implied module must not
 * appear in the sidebar or open its own page. Granting Roster lets someone see
 * the staff they are rostering; it does not hand them the Employees screen.
 */
export function impliedReadModules(perms: PermissionMap | undefined | null): Set<ModuleKey> {
    const implied = new Set<ModuleKey>();
    if (!perms || typeof perms !== 'object') return implied;

    for (const mod of GRANTABLE_MODULES) {
        // Only a real grant implies anything. An absent key, 'none', and a
        // level this build does not recognise all imply nothing.
        if (!hasAccess(perms, mod, 'read')) continue;
        for (const dep of MODULES[mod].requires ?? []) {
            // An ownerOnly module is never reachable, implied or otherwise.
            if (MODULES[dep]?.ownerOnly) continue;
            implied.add(dep);
        }
    }
    return implied;
}

/**
 * Authorisation for an API route: a direct grant, or a READ that a granted
 * module implies.
 *
 * requirePermission() calls this rather than hasAccess() so that a module's
 * supporting endpoints work when the module is granted. hasAccess() stays the
 * strict, direct-grant-only question, and remains what the nav and the
 * middleware page gate ask.
 */
export function hasApiAccess(
    perms: PermissionMap | undefined | null,
    mod: ModuleKey,
    need: AccessNeed
): boolean {
    if (hasAccess(perms, mod, need)) return true;
    // Implication never satisfies a mutation.
    if (need !== 'read') return false;
    if (MODULES[mod]?.ownerOnly) return false;
    return impliedReadModules(perms).has(mod);
}

// ── Multiple roles ───────────────────────────────────────────────────────────
// A person keeps a BASE role in User.role — owner, manager, supervisor, employee
// or 'custom' — and may also hold up to MAX_CUSTOM_ROLES owner-defined roles
// (UserCustomRole, migration 038). Their matrices are merged into the single
// `permissions` claim every guard reads, so nothing downstream needs to know how
// many roles produced it.
//
//   base 'custom'                    the matrix is everything, as before
//   base manager/supervisor/employee the matrix is an ADD-ON: the base role keeps
//                                    exactly what it had, and the matrix only
//                                    adds modules on top of it
//   base 'owner'                     never holds add-ons; it already has it all

/** Most custom roles one person may hold. Also enforced by set_user_custom_roles(). */
export const MAX_CUSTOM_ROLES = 5;

/** The built-in roles a custom role can be layered on top of. */
export const ADD_ON_BASE_ROLES = ['manager', 'supervisor', 'employee'] as const;
export type AddOnBaseRole = (typeof ADD_ON_BASE_ROLES)[number];

export function isAddOnBaseRole(role: unknown): role is AddOnBaseRole {
    return typeof role === 'string' && (ADD_ON_BASE_ROLES as readonly string[]).includes(role);
}

/** Can a person on this base role hold custom roles at all? Everyone but the owner. */
export function canHoldCustomRoles(role: unknown): boolean {
    return role === 'custom' || isAddOnBaseRole(role);
}

/**
 * Merge several roles' matrices: for each module, the MOST permissive level any
 * of them grants. Adding a role can therefore only ever add access — never take
 * it away — which is the only rule an owner can predict without a table.
 *
 * Every input is normalised first, so an ownerOnly module, an unknown key or an
 * unrecognised level in one stored role cannot leak into the result. An empty
 * list merges to {} — no access — never to undefined.
 */
export function mergePermissions(maps: Array<PermissionMap | null | undefined>): PermissionMap {
    const merged: PermissionMap = {};

    for (const map of maps) {
        const { permissions } = normalisePermissions(map);
        for (const [key, level] of Object.entries(permissions) as [ModuleKey, AccessLevel][]) {
            const current = merged[key];
            if (!current || LEVEL_RANK[level] > LEVEL_RANK[current]) merged[key] = level;
        }
    }

    return merged;
}

/** One module in a merged matrix, and which roles put it there. */
export interface EffectiveModuleAccess {
    module: ModuleKey;
    level: AccessLevel;
    /** Names of the roles granting exactly `level` — the ones that decide it. */
    grantedBy: string[];
}

/**
 * The merged matrix, explained: for each granted module, its level and the
 * role(s) responsible. Registry order. This is what the owner sees before
 * saving an assignment, so "why can Sam see payroll?" is answered on screen.
 *
 * Same merge as mergePermissions — asserted by the custom-roles suite.
 */
export function effectiveAccessBreakdown(
    roles: Array<{ name: string; permissions: PermissionMap | null | undefined }>
): EffectiveModuleAccess[] {
    const merged = mergePermissions(roles.map((r) => r.permissions));
    return GRANTABLE_MODULES.filter((key) => merged[key]).map((key) => {
        const level = merged[key]!;
        const grantedBy = roles
            .filter((r) => normalisePermissions(r.permissions).permissions[key] === level)
            .map((r) => r.name);
        return { module: key, level, grantedBy };
    });
}

/** Does this matrix grant anything at all? A built-in role with none has no add-ons. */
export function hasAnyGrant(perms: PermissionMap | null | undefined): boolean {
    return grantedModules(perms).length > 0;
}

/** The URL prefix a built-in role's own pages live under. */
export function homePrefixFor(role: string | null | undefined): string | undefined {
    if (role === 'manager') return '/manager';
    if (role === 'supervisor') return '/supervisor';
    if (role === 'employee') return '/employee';
    if (role === 'owner') return '/owner';
    return undefined;
}

/**
 * Is `pathname` a module page this person can only have reached through an
 * add-on role — a page outside their base role's own prefix?
 *
 * WHY THE PAGE MATTERS
 *   A Staff member holding "Timesheets" as an add-on opens two different pages
 *   that call the SAME endpoint: /employee/timesheets (their own hours) and
 *   /manager/timesheets (everyone's). The route cannot tell those apart by
 *   itself, and answering both the same way either leaks everyone's hours onto
 *   the personal page or leaves the team page showing only their own. The page
 *   the request came from is what decides — see requirePermission().
 *
 * Only ever chooses BETWEEN two authorisations the person already holds, so a
 * forged page path buys nothing it could not get by opening that page.
 */
export function isAddOnPage(role: string | null | undefined, pathname: string | null | undefined): boolean {
    if (!pathname || !isAddOnBaseRole(role)) return false;
    const home = homePrefixFor(role)!;
    if (pathname === home || pathname.startsWith(home + '/')) return false;
    return moduleForPath(pathname) !== undefined;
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
