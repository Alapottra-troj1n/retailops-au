/**
 * Where a notification link actually lands, per recipient (ROSTER_AUDIT 9.21).
 *
 * A notification is written once and read by people with different roles, and
 * links used to be rewritten by swapping the first path segment for the
 * reader's role: `/manager/shifts` became `/owner/shifts` for an owner and
 * `/supervisor/shifts` for a supervisor — neither page exists, so the link
 * 404'd or bounced. A custom role got `/custom/...`, which is not a route at
 * all.
 *
 * This resolves a link against the pages that really exist under each role's
 * prefix (the `app/<role>/` directories), with a few same-purpose aliases, and
 * falls back to the role's dashboard. Pure, shared by the push sender (server)
 * and the notification bell (browser).
 *
 * Keep ROLE_PAGES in step with `app/<role>/*` when a page is added or removed.
 */

export const ROLE_PAGES: Record<'owner' | 'manager' | 'supervisor' | 'employee', readonly string[]> = {
    owner: [
        'analytics', 'approvals', 'attendance', 'audit', 'checklists', 'compliance', 'dashboard',
        'employees', 'leave', 'announcements', 'order-guide', 'orders', 'payroll', 'roster', 'sales', 'settings',
        'timesheets', 'visitor-log',
    ],
    manager: [
        'approvals', 'attendance', 'checklists', 'compliance', 'dashboard', 'leave', 'announcements', 'order-guide',
        'orders', 'roster', 'settings', 'shifts', 'team', 'timesheets', 'visitor-log',
    ],
    supervisor: ['attendance', 'dashboard', 'roster'],
    employee: [
        'attendance', 'availability', 'dashboard', 'leave', 'orders', 'shifts', 'timesheets',
        'visitor-log',
    ],
};

type Prefix = keyof typeof ROLE_PAGES;

/** Same-purpose pages under a different name, per role. */
const ALIASES: Record<Prefix, Record<string, string>> = {
    owner: { shifts: 'roster', team: 'employees' },
    manager: { employees: 'team' },
    supervisor: { shifts: 'roster', team: 'roster', approvals: 'roster' },
    employee: { roster: 'shifts', approvals: 'shifts', team: 'dashboard' },
};

const PREFIXES = Object.keys(ROLE_PAGES) as Prefix[];

/** The URL prefix a role's pages live under. Custom roles reuse /manager (and /owner). */
export function rolePrefix(role: string | null | undefined): Prefix {
    if (role === 'owner' || role === 'manager' || role === 'supervisor' || role === 'employee') return role;
    if (role === 'custom') return 'manager';
    return 'employee';
}

/** The role's dashboard, the fallback for any link that has no page for them. */
export function dashboardPathFor(role: string | null | undefined): string {
    return `/${rolePrefix(role)}/dashboard`;
}

/**
 * Resolve `link` (e.g. `/manager/shifts?shiftId=1`, `/employee/shifts`,
 * `/dashboard`) to a page `role` can actually open.
 */
export function resolveNotificationLink(link: string | null | undefined, role: string | null | undefined): string {
    const prefix = rolePrefix(role);
    if (!link || !link.startsWith('/')) return dashboardPathFor(role);

    const queryAt = link.search(/[?#]/);
    const path = queryAt >= 0 ? link.slice(0, queryAt) : link;
    const query = queryAt >= 0 ? link.slice(queryAt) : '';

    const segments = path.split('/').filter(Boolean);
    const rest = segments.length > 0 && (PREFIXES as string[]).includes(segments[0]) ? segments.slice(1) : segments;
    if (rest.length === 0) return dashboardPathFor(role);

    const [page, ...sub] = rest;
    const tail = sub.length > 0 ? `/${sub.join('/')}` : '';

    if (ROLE_PAGES[prefix].includes(page)) return `/${prefix}/${page}${tail}${query}`;

    // A same-purpose page under the reader's own prefix beats leaving their
    // area: an owner's 'shifts' is the roster, their 'team' is Employees.
    const alias = ALIASES[prefix][page];
    if (alias && ROLE_PAGES[prefix].includes(alias)) return `/${prefix}/${alias}${query}`;

    // Owners may open /manager pages; a custom role reaches /manager and
    // /owner pages through the middleware's module gate.
    if (role === 'owner' && ROLE_PAGES.manager.includes(page)) return `/manager/${page}${tail}${query}`;
    if (role === 'custom' && ROLE_PAGES.owner.includes(page)) return `/owner/${page}${tail}${query}`;

    return dashboardPathFor(role);
}
