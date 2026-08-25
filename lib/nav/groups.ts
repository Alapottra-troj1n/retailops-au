/**
 * The navigation registry — which modules are grouped behind one sidebar entry,
 * and what the tab strip under the header shows once you are inside a group.
 *
 * The nav used to be one flat list per role: fifteen entries for an owner, each
 * a separate module. That list grew past what anyone can scan, and the collapsed
 * 72px sidebar made it worse — the icon is the only thing left, so every entry
 * needed a distinct one. Grouping related modules cuts an owner to seven.
 *
 * NOTHING here changes routing. Every module keeps the exact path it always had;
 * a group is only a label, an icon, and the set of paths that light it up. That
 * is why consolidating cost no page moves and broke no deep links.
 *
 * Kept free of JSX, like lib/permissions/modules.ts, so the icon names resolve in
 * the components (components/layout/module-icons.tsx) and this file stays cheap
 * to import from anywhere.
 */

import {
    MODULES,
    hasAccess,
    primaryPathFor,
    slugPathFor,
    type ModuleKey,
    type PermissionMap,
} from '@/lib/permissions/modules';

export type NavRole = 'owner' | 'manager' | 'supervisor' | 'employee';

/** One tab within a group — and, for a solo group, the destination itself. */
export interface NavMember {
    /**
     * The module this tab belongs to. Every permission decision keys off this;
     * the label and href are presentation.
     */
    key: ModuleKey;
    label: string;
    href: string;
    /**
     * Belongs to the group — lights its sidebar entry up, appears in search —
     * but renders no tab of its own.
     *
     * This is for a page that is genuinely part of a module rather than a peer
     * of it. /owner/orders is where you place the daily order FROM the order
     * guide; giving it a sibling tab implied two separate things to learn. It
     * still has to highlight Order Management when open, and still has to be
     * findable, which is the whole reason it is listed at all rather than
     * dropped.
     */
    hidden?: boolean;
}

export interface NavEntry {
    /** Stable across roles, so `operations` means the same thing everywhere. */
    id: string;
    label: string;
    /** lucide-react icon name, resolved to a component by the nav components. */
    icon: string;
    /** Where the sidebar entry lands — always the first visible member. */
    href: string;
    /**
     * Always at least one. A single member means a plain link with no tab strip;
     * modelling solo entries the same way as groups keeps search, permission
     * filtering and active-state matching down to one code path.
     */
    members: NavMember[];
}

const m = (key: ModuleKey, label: string, href: string): NavMember => ({ key, label, href });

/** A member that is reachable and searchable but renders no tab. */
const hiddenMember = (key: ModuleKey, label: string, href: string): NavMember => ({
    key,
    label,
    href,
    hidden: true,
});

/** The members that actually render as tabs. */
export function visibleTabs(navEntry: NavEntry): NavMember[] {
    return navEntry.members.filter((member) => !member.hidden);
}

const entry = (id: string, label: string, icon: string, members: NavMember[]): NavEntry => ({
    id,
    label,
    icon,
    href: members[0].href,
    members,
});

/**
 * Icons must stay distinct WITHIN each role's list — collapsed, the icon is the
 * only thing rendered, so two entries sharing one are indistinguishable.
 *
 * Settings is deliberately absent: it lives in the profile dropdown
 * (components/layout/topnav.tsx). Audit Log now sits under Settings too — it is
 * owner-only, read-only and opened rarely, which does not earn a permanent slot.
 *
 * Roster leads Operations rather than sitting inside it alphabetically, because
 * the group entry links to its FIRST member: Roster is the most-opened page in
 * the app, so it has to stay one click away.
 */
export const NAV: Record<NavRole, NavEntry[]> = {
    owner: [
        entry('dashboard', 'Dashboard', 'LayoutDashboard', [
            m('dashboard', 'Dashboard', '/owner/dashboard'),
        ]),
        entry('employees', 'Employees', 'Users', [
            m('employees', 'Employees', '/owner/employees'),
        ]),
        entry('operations', 'Operations', 'CalendarDays', [
            m('roster', 'Roster', '/owner/roster'),
            m('checklists', 'Task Management', '/owner/checklists'),
            m('compliance', 'Compliance', '/owner/compliance'),
            m('visitor_log', 'Visitor Log', '/owner/visitor-log'),
        ]),
        // One entry, no tabs: Order Management IS the renamed order guide, and
        // placing the daily order is something you do from inside it rather
        // than a separate destination.
        entry('ordering', 'Order Management', 'Package', [
            m('order_guide', 'Order Management', '/owner/order-guide'),
            hiddenMember('orders', 'Orders', '/owner/orders'),
        ]),
        entry('time', 'Time & Attendance', 'Clock', [
            m('attendance', 'Attendance', '/owner/attendance'),
            m('timesheets', 'Timesheets', '/owner/timesheets'),
            m('leave', 'Leave', '/owner/leave'),
            m('approvals', 'Approvals', '/owner/approvals'),
        ]),
        entry('payroll', 'Payroll', 'DollarSign', [
            m('payroll', 'Payroll', '/owner/payroll'),
        ]),
        entry('insights', 'Insights', 'BarChart3', [
            m('sales', 'Sales', '/owner/sales'),
            m('analytics', 'Analytics', '/owner/analytics'),
        ]),
    ],

    manager: [
        entry('dashboard', 'Dashboard', 'LayoutDashboard', [
            m('dashboard', 'Dashboard', '/manager/dashboard'),
        ]),
        entry('employees', 'Team', 'Users', [
            m('employees', 'Team', '/manager/team'),
        ]),
        entry('operations', 'Operations', 'CalendarDays', [
            m('roster', 'Roster', '/manager/roster'),
            m('checklists', 'Task Management', '/manager/checklists'),
            m('compliance', 'Compliance', '/manager/compliance'),
            m('visitor_log', 'Visitor Log', '/manager/visitor-log'),
        ]),
        // Previously missing from the manager sidebar entirely, despite
        // app/manager/order-guide/ having six pages and app/manager/orders/
        // existing. Both were reachable only by deep link.
        entry('ordering', 'Order Management', 'Package', [
            m('order_guide', 'Order Management', '/manager/order-guide'),
            hiddenMember('orders', 'Orders', '/manager/orders'),
        ]),
        // Personal scope — kept out of Time & Attendance, which for a manager is
        // their TEAM's hours. Mixing the two makes it unclear whose data is shown.
        entry('my_shifts', 'My Shifts', 'CalendarCheck', [
            m('shifts', 'My Shifts', '/manager/shifts'),
        ]),
        entry('time', 'Time & Attendance', 'Clock', [
            m('attendance', 'Attendance', '/manager/attendance'),
            m('timesheets', 'Timesheets', '/manager/timesheets'),
            m('leave', 'Leave', '/manager/leave'),
            m('approvals', 'Approvals', '/manager/approvals'),
        ]),
    ],

    employee: [
        entry('dashboard', 'Dashboard', 'LayoutDashboard', [
            m('dashboard', 'Dashboard', '/employee/dashboard'),
        ]),
        // Availability is "when I can work" — it belongs beside the shifts it
        // feeds, not as a peer of Leave.
        entry('my_shifts', 'My Shifts', 'CalendarCheck', [
            m('shifts', 'My Shifts', '/employee/shifts'),
            m('availability', 'Availability', '/employee/availability'),
        ]),
        entry('my_time', 'My Time', 'Clock', [
            m('attendance', 'Attendance', '/employee/attendance'),
            m('timesheets', 'Timesheets', '/employee/timesheets'),
            m('leave', 'Leave', '/employee/leave'),
        ]),
        entry('visitor_log', 'Visitor Log', 'UserCheck', [
            m('visitor_log', 'Visitor Log', '/employee/visitor-log'),
        ]),
        // Employees have no order guide — placing the order IS the module here.
        entry('ordering', 'Order Management', 'Package', [
            m('orders', 'Order Management', '/employee/orders'),
        ]),
    ],

    // Three entries is not a problem to solve. Grouping here would produce
    // groups of one, which cost a click and give nothing back.
    supervisor: [
        entry('dashboard', 'Dashboard', 'LayoutDashboard', [
            m('dashboard', 'Dashboard', '/supervisor/dashboard'),
        ]),
        entry('roster', 'Roster', 'CalendarDays', [
            m('roster', 'Roster', '/supervisor/roster'),
        ]),
        entry('attendance', 'Attendance', 'Clock', [
            m('attendance', 'Attendance', '/supervisor/attendance'),
        ]),
    ],
};

/**
 * The group shape for owner-defined custom roles, covering every grantable
 * module rather than any one built-in role's subset.
 *
 * Hrefs are derived (not literal) because a custom role browses under its own
 * slug — /business-developer/leave — which the middleware rewrites back onto the
 * canonical page. See slugPathFor in lib/permissions/modules.ts.
 */
const CUSTOM_GROUPS: {
    id: string;
    label: string;
    icon: string;
    members: { key: ModuleKey; label: string; hidden?: boolean }[];
}[] = [
    { id: 'dashboard', label: 'Dashboard', icon: 'LayoutDashboard', members: [{ key: 'dashboard', label: 'Dashboard' }] },
    { id: 'employees', label: 'Employees', icon: 'Users', members: [{ key: 'employees', label: 'Employees' }] },
    {
        id: 'operations', label: 'Operations', icon: 'CalendarDays', members: [
            { key: 'roster', label: 'Roster' },
            { key: 'checklists', label: 'Task Management' },
            { key: 'compliance', label: 'Compliance' },
            { key: 'visitor_log', label: 'Visitor Log' },
        ],
    },
    {
        id: 'ordering', label: 'Order Management', icon: 'Package', members: [
            { key: 'order_guide', label: 'Order Management' },
            // No tab of its own — see NavMember.hidden. A role granted `orders`
            // but not `order_guide` still gets the entry, landing here.
            { key: 'orders', label: 'Orders', hidden: true },
        ],
    },
    {
        id: 'my_shifts', label: 'My Shifts', icon: 'CalendarCheck', members: [
            { key: 'shifts', label: 'My Shifts' },
            { key: 'availability', label: 'Availability' },
        ],
    },
    {
        id: 'time', label: 'Time & Attendance', icon: 'Clock', members: [
            { key: 'attendance', label: 'Attendance' },
            { key: 'timesheets', label: 'Timesheets' },
            { key: 'leave', label: 'Leave' },
            { key: 'approvals', label: 'Approvals' },
        ],
    },
    { id: 'payroll', label: 'Payroll', icon: 'DollarSign', members: [{ key: 'payroll', label: 'Payroll' }] },
    {
        id: 'insights', label: 'Insights', icon: 'BarChart3', members: [
            { key: 'sales', label: 'Sales' },
            { key: 'analytics', label: 'Analytics' },
        ],
    },
];

/**
 * Build the grouped nav for a custom role from its permission matrix.
 *
 * A group survives if ANY member is granted, and lands on the first member that
 * IS granted — never blindly on the group's default tab. A role with compliance
 * but not roster must not have its Operations entry point at /roster.
 */
export function buildCustomNavEntries(
    permissions: PermissionMap | null | undefined,
    roleSlug?: string | null
): NavEntry[] {
    const out: NavEntry[] = [];

    for (const group of CUSTOM_GROUPS) {
        const members = group.members
            .filter((member) => hasAccess(permissions, member.key, 'read'))
            .map((member) => ({
                key: member.key,
                label: member.label,
                href: roleSlug ? slugPathFor(roleSlug, member.key) : primaryPathFor(member.key),
                hidden: member.hidden,
            }));

        // A group whose only surviving member is a hidden one still gets an
        // entry — it lands there, because the alternative is a granted module
        // the user has no way to reach.
        if (members.length > 0) out.push(entry(group.id, group.label, group.icon, members));
    }

    return out;
}

/** The nav a built-in role sees. Unknown roles fall back to the narrowest list. */
export function navEntriesFor(role: string): NavEntry[] {
    return NAV[role as NavRole] ?? NAV.employee;
}

function matchesPath(href: string, pathname: string | null | undefined): boolean {
    if (!pathname) return false;
    // The trailing-slash guard stops /owner/sales matching /owner/salesforce.
    return pathname === href || pathname.startsWith(href + '/');
}

/** Is this member's page the one currently open? */
export function isMemberActive(member: NavMember, pathname: string | null | undefined): boolean {
    return matchesPath(member.href, pathname);
}

/**
 * Which group owns the current page — the entry that lights up in the sidebar
 * and whose tabs the strip renders.
 *
 * Longest member href wins, so a group whose member path is a prefix of another
 * group's cannot steal it.
 */
export function findEntryForPath(
    entries: NavEntry[],
    pathname: string | null | undefined
): NavEntry | undefined {
    let best: NavEntry | undefined;
    let bestLength = -1;

    for (const candidate of entries) {
        for (const member of candidate.members) {
            if (matchesPath(member.href, pathname) && member.href.length > bestLength) {
                best = candidate;
                bestLength = member.href.length;
            }
        }
    }

    return best;
}

/** Does any page inside this group match the current path? */
export function isEntryActive(navEntry: NavEntry, pathname: string | null | undefined): boolean {
    return navEntry.members.some((member) => matchesPath(member.href, pathname));
}

// ── Search ───────────────────────────────────────────────────────────────────
// Consolidation puts eleven modules one level down: after grouping there is no
// top-level link to Leave, Compliance, Visitor Log, Sales or Analytics. Search
// is what makes that depth safe, so it ships alongside the grouping rather than
// after it — and it also surfaces the sub-pages that were always buried.

export interface SearchItem {
    label: string;
    href: string;
    /** The group this page sits under, shown as context in the result row. */
    group: string;
    /** Lowercased label + aliases + group, matched against the query. */
    terms: string[];
}

/**
 * Pages two and three clicks deep that no nav entry links directly. These were
 * the hardest things in the app to find before search existed.
 *
 * `sub` hangs off whatever href the module's nav member already resolved to, so
 * one entry covers every role AND the slug URLs a custom role browses under —
 * /{slug}/order-guide/suppliers reverses through resolveSlugPath onto the
 * canonical page exactly as the module root does. Nothing here restates a path.
 */
const DEEP_PAGES: { key: ModuleKey; label: string; sub: string }[] = [
    { key: 'order_guide', label: 'Suppliers', sub: 'suppliers' },
    { key: 'order_guide', label: 'Order Categories', sub: 'categories' },
    { key: 'order_guide', label: 'Import Order Guide', sub: 'import' },
    { key: 'order_guide', label: 'Order Reports', sub: 'reports' },
    { key: 'compliance', label: 'Compliance Templates', sub: 'templates/create' },
    { key: 'checklists', label: 'Task Audit', sub: 'audit' },
];

/**
 * Owner-only admin pages. Kept separate from DEEP_PAGES because `settings` and
 * `audit` are ownerOnly modules — they are never grantable, so they must never
 * appear in a custom role's index no matter what its matrix says.
 */
const OWNER_PAGES: { label: string; href: string; group: string }[] = [
    { label: 'Settings', href: '/owner/settings', group: 'Settings' },
    { label: 'Billing', href: '/owner/settings/billing', group: 'Settings' },
    { label: 'Public Holidays', href: '/owner/settings/holidays', group: 'Settings' },
    { label: 'Roles & Permissions', href: '/owner/settings/roles', group: 'Settings' },
    { label: 'Xero Payroll', href: '/owner/settings/xero-payroll', group: 'Settings' },
    { label: 'Audit Log', href: '/owner/audit', group: 'Settings' },
];

function termsFor(label: string, group: string, key?: ModuleKey): string[] {
    const terms = [label.toLowerCase(), group.toLowerCase()];
    if (key) terms.push(...(MODULES[key].aliases ?? []));
    return terms;
}

/**
 * Everything the current user can search, built from the nav they ALREADY have.
 *
 * This is the security-relevant part. The index is derived from the resolved
 * entries — never from the MODULES registry — so a search box can only ever
 * reveal pages the user can already reach. An employee typing "payroll" must get
 * nothing: a result that 403s on click is worse than no result, and the mere
 * presence of the row leaks what the business runs.
 */
export function buildSearchIndex(entries: NavEntry[], role: string): SearchItem[] {
    const items: SearchItem[] = [];
    /** Module -> the href this user actually reaches it at. */
    const reachable = new Map<ModuleKey, { href: string; group: string }>();

    for (const navEntry of entries) {
        for (const member of navEntry.members) {
            reachable.set(member.key, { href: member.href, group: navEntry.label });
            items.push({
                label: member.label,
                href: member.href,
                group: navEntry.label,
                terms: termsFor(member.label, navEntry.label, member.key),
            });
        }
    }

    for (const page of DEEP_PAGES) {
        // Gated on the parent module being in this user's nav — which is what
        // keeps a sub-page from outliving the permission that guards its parent.
        const parent = reachable.get(page.key);
        if (!parent) continue;

        items.push({
            label: page.label,
            href: `${parent.href}/${page.sub}`,
            group: parent.group,
            terms: termsFor(page.label, parent.group, page.key),
        });
    }

    if (role === 'owner') {
        for (const page of OWNER_PAGES) {
            items.push({
                label: page.label,
                href: page.href,
                group: page.group,
                terms: termsFor(page.label, page.group),
            });
        }
    }

    return items;
}

/**
 * Filter the index for a query.
 *
 * Ranked so a label that STARTS with what was typed beats one that merely
 * contains it, which beats an alias-only hit — typing "or" should surface Orders
 * before it surfaces something whose alias happens to contain those letters.
 */
export function searchNav(index: SearchItem[], query: string, limit = 8): SearchItem[] {
    const q = query.trim().toLowerCase();
    if (!q) return [];

    const scored: { item: SearchItem; score: number }[] = [];

    for (const item of index) {
        const label = item.label.toLowerCase();
        let score = -1;

        if (label.startsWith(q)) score = 0;
        else if (label.includes(q)) score = 1;
        else if (item.terms.some((term) => term.startsWith(q))) score = 2;
        else if (item.terms.some((term) => term.includes(q))) score = 3;

        if (score >= 0) scored.push({ item, score });
    }

    return scored
        .sort((a, b) => a.score - b.score || a.item.label.localeCompare(b.item.label))
        .slice(0, limit)
        .map((s) => s.item);
}
