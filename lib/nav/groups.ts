/**
 * The navigation registry — which modules nest under which sidebar group.
 *
 * The nav used to be one flat list per role: fifteen entries for an owner, each
 * a separate module. That list grew past what anyone can scan, and the collapsed
 * 72px sidebar made it worse — the icon is the only thing left, so every entry
 * needed a distinct one. Grouping related modules collapses that to nine rows,
 * three of which expand.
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
    grantedModules,
    hasAccess,
    primaryPathFor,
    slugPathFor,
    type ModuleKey,
    type PermissionMap,
} from '@/lib/permissions/modules';

export type NavRole = 'owner' | 'manager' | 'supervisor' | 'employee';

/** One child within a group — and, for a solo group, the destination itself. */
export interface NavMember {
    /**
     * The module this child belongs to. Every permission decision keys off this;
     * the label and href are presentation.
     */
    key: ModuleKey;
    label: string;
    href: string;
    /**
     * Belongs to the group — lights its sidebar entry up, appears in search —
     * but renders no row of its own.
     *
     * This is for a page that is genuinely part of a module rather than a peer
     * of it. /owner/orders is where you place the daily order FROM the order
     * guide; giving it a sibling row implied two separate things to learn. It
     * still has to highlight its group when open, and still has to be findable,
     * which is the whole reason it is listed at all rather than dropped.
     */
    hidden?: boolean;
    /**
     * The TEAM view of a module this person also reaches personally — Staff
     * holding a Timesheets add-on have "Timesheets" (their own) and "Team
     * Timesheets". Two members then share a module key, so anything that
     * identifies a member must use memberId(), not `key`.
     */
    team?: boolean;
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
     * Always at least one. A single member means a plain link that never
     * expands; modelling solo entries the same way as groups keeps search,
     * permission filtering and active-state matching down to one code path.
     */
    members: NavMember[];
}

const m = (key: ModuleKey, label: string, href: string): NavMember => ({ key, label, href });

/** A member that is reachable and searchable but renders no row. */
const hiddenChild = (key: ModuleKey, label: string, href: string): NavMember => ({
    key,
    label,
    href,
    hidden: true,
});

/**
 * A member's identity within the nav — its React key and its saved drag order.
 * The module key, except for a team view, which shares that key with the
 * person's own page and so needs one of its own.
 */
export function memberId(member: NavMember): string {
    return member.team ? `${member.key}:team` : member.key;
}

/** The members that actually render as nested rows. */
export function visibleChildren(navEntry: NavEntry): NavMember[] {
    return navEntry.members.filter((member) => !member.hidden);
}

/**
 * The icon for a nested child.
 *
 * A NavMember stores only its module key; the glyph lives in the module
 * registry, so a child and the same module reached any other way always draw
 * the same thing. Exported because the collapsed rail renders children AS icons
 * and would otherwise have to import the registry itself — the one thing the
 * note at the top of this file asks callers not to do.
 */
export function memberIcon(member: NavMember): string {
    return MODULES[member.key].icon;
}

/** Does this entry expand, or is it a plain one-shot link? */
export function isGroup(navEntry: NavEntry): boolean {
    return visibleChildren(navEntry).length > 1;
}

/** A single module with somewhere to go and something to draw. */
export interface FlatNavItem {
    key: ModuleKey;
    label: string;
    href: string;
    /** lucide-react icon name — taken from the module registry, not the group. */
    icon: string;
}

/**
 * Every reachable module as one flat list, groups dissolved.
 *
 * For the mobile nav. Grouping earns its keep on a desktop sidebar, where the
 * rows are always on screen and the list has to stay scannable — but the phone
 * nav is a five-slot bottom bar plus a drawer you have already chosen to open.
 * Nesting there would add a level to something already two taps deep, so mobile
 * gets the modules themselves and skips the grouping entirely.
 *
 * Hidden members stay hidden: dissolving the groups must not surface a page the
 * sidebar deliberately does not list.
 */
export function flattenNavEntries(entries: NavEntry[]): FlatNavItem[] {
    return entries.flatMap((navEntry) =>
        visibleChildren(navEntry).map((member) => ({
            key: member.key,
            label: member.label,
            href: member.href,
            icon: MODULES[member.key].icon,
        }))
    );
}

/**
 * `defaultKey` picks which child the group LANDS on, without moving it in the
 * list. Worklog reads best in workflow order — timesheet,
 * attendance, leaves, approval — but attendance is the page opened all day, so
 * it is where the group should go. Defaults to the first visible child.
 *
 * This is what a collapsed sidebar and the mobile bar link to, and where a click
 * on the group lands anywhere the group is not expandable.
 */
const entry = (
    id: string,
    label: string,
    icon: string,
    members: NavMember[],
    defaultKey?: ModuleKey,
): NavEntry => {
    const landing =
        (defaultKey && members.find((m) => m.key === defaultKey && !m.hidden)) ??
        members.find((m) => !m.hidden) ??
        members[0];

    return { id, label, icon, href: landing.href, members };
};

/**
 * Icons must stay distinct WITHIN each role's list — collapsed, the icon is the
 * only thing rendered, so two entries sharing one are indistinguishable.
 *
 * That now extends DOWN A LEVEL. Opening a group in the collapsed rail stacks
 * its children's icons under its own, so a child must not repeat its parent's
 * glyph either — and every group used to have exactly one child that did, the
 * one sharing the group's name. Those five modules were given their own icons in
 * lib/permissions/modules.ts: the group keeps the family glyph (Package, Clock,
 * CalendarCheck, ClipboardCheck) and each child carries its own.
 *
 * Settings is deliberately absent: it lives in the profile dropdown
 * (components/layout/topnav.tsx). Audit Log now sits under Settings too — it is
 * owner-only, read-only and opened rarely, which does not earn a permanent slot.
 *
 * A group lands on its first visible member unless `entry` is given a
 * `defaultKey` — see the note there.
 */
export const NAV: Record<NavRole, NavEntry[]> = {
    owner: [
        entry('dashboard', 'Dashboard', 'LayoutDashboard', [
            m('dashboard', 'Dashboard', '/owner/dashboard'),
        ]),
        entry('employees', 'Employees', 'Users', [
            m('employees', 'Employees', '/owner/employees'),
        ]),
        entry('roster', 'Roster', 'CalendarDays', [
            m('roster', 'Roster', '/owner/roster'),
        ]),
        entry('ordering', 'Workflow', 'Package', [
            m('checklists', 'Task Management', '/owner/checklists'),
            m('order_guide', 'Order Management', '/owner/order-guide'),
            hiddenChild('orders', 'Orders', '/owner/orders'),
        ]),
        entry('compliance', 'Operations', 'ClipboardCheck', [
            m('compliance', 'Compliance', '/owner/compliance'),
            m('visitor_log', 'Visitor Logs', '/owner/visitor-log'),
            m('training', 'Training', '/owner/training'),
        ]),
        entry('messages', 'Announcements', 'Megaphone', [
            m('messages', 'Announcements', '/owner/announcements'),
        ]),
        entry('time', 'Worklog', 'Clock', [
            m('timesheets', 'Timesheets', '/owner/timesheets'),
            m('attendance', 'Attendance', '/owner/attendance'),
            m('leave', 'Leave', '/owner/leave'),
            m('approvals', 'Approvals', '/owner/approvals'),
        ], 'attendance'),
        entry('payroll', 'Payroll', 'DollarSign', [
            m('payroll', 'Payroll', '/owner/payroll'),
        ]),
        entry('sales', 'Sales', 'Receipt', [
            m('sales', 'Sales', '/owner/sales'),
        ]),
        entry('analytics', 'Analytics', 'BarChart3', [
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
        entry('roster', 'Roster', 'CalendarDays', [
            m('roster', 'Roster', '/manager/roster'),
        ]),
        /*
          No Order Management row for a plain manager.

          It was added on the reasoning that app/manager/order-guide/ has six
          pages and was deep-link only. But the page this row POINTS at — the
          guide's dashboard — sends a non-owner straight back out, as do its
          import and reports pages, and GET /api/order-reports is owner-gated
          too. (categories/ and suppliers/ carry no such guard, so a manager who
          deep-links into them still gets in; that is unchanged here.)

          So the row was a link that bounced you to Orders the moment you
          pressed it — which is the same "I asked for one thing and got the
          other" the ordering link was blamed for. A custom role granted
          `order_guide` still gets the row from CUSTOM_GROUPS below, because for
          them the matrix decides rather than the prefix.

          Orders becomes a VISIBLE row in its place. It was hidden because it is
          "where you place the daily order FROM the order guide", and a sibling
          row implied two things to learn — but with the guide gone from a
          manager's sidebar there is no guide to reach it from, and the page
          they actually use every day was left deep-link only.
        */
        entry('ordering', 'Workflow', 'Package', [
            m('checklists', 'Task Management', '/manager/checklists'),
            m('orders', 'Orders', '/manager/orders'),
        ]),
        entry('compliance', 'Operations', 'ClipboardCheck', [
            m('compliance', 'Compliance', '/manager/compliance'),
            m('visitor_log', 'Visitor Logs', '/manager/visitor-log'),
            m('training', 'Training', '/manager/training'),
        ]),
        entry('messages', 'Announcements', 'Megaphone', [
            m('messages', 'Announcements', '/manager/announcements'),
        ]),
        // Personal scope — kept out of Worklog, which for a
        // manager is their TEAM's hours. Mixing the two makes it unclear whose
        // data is on screen.
        entry('my_shifts', 'My Shifts', 'CalendarCheck', [
            m('shifts', 'My Shifts', '/manager/shifts'),
        ]),
        entry('time', 'Worklog', 'Clock', [
            m('timesheets', 'Timesheets', '/manager/timesheets'),
            m('attendance', 'Attendance', '/manager/attendance'),
            m('leave', 'Leave', '/manager/leave'),
            m('approvals', 'Approvals', '/manager/approvals'),
        ], 'attendance'),
    ],

    /*
      Flat, one row per module, each drawn with the module's OWN icon.

      An employee reaches nine pages. Grouping earns its keep on an owner's
      sidebar, where twenty modules would otherwise be twenty rows; here it
      folded five everyday pages under two invented names ("My Shifts",
      "Worklog") that cost a click and a guess each — clocking in meant
      opening Worklog first. Nine plain rows fit the sidebar with room to
      spare and read as what they are.

      Icons come from lib/permissions/modules.ts so the sidebar, the bottom bar
      and search all draw a module the same way; all nine are distinct, which
      the collapsed rail needs since there the icon is all that is shown.
    */
    employee: [
        entry('dashboard', 'Dashboard', 'LayoutDashboard', [
            m('dashboard', 'Dashboard', '/employee/dashboard'),
        ]),
        entry('shifts', 'My Shifts', 'CalendarClock', [
            m('shifts', 'My Shifts', '/employee/shifts'),
        ]),
        entry('attendance', 'Attendance', 'Fingerprint', [
            m('attendance', 'Attendance', '/employee/attendance'),
        ]),
        entry('availability', 'Availability', 'CalendarRange', [
            m('availability', 'Availability', '/employee/availability'),
        ]),
        entry('timesheets', 'Timesheets', 'FileText', [
            m('timesheets', 'Timesheets', '/employee/timesheets'),
        ]),
        entry('leave', 'Leave', 'Umbrella', [
            m('leave', 'Leave', '/employee/leave'),
        ]),
        entry('visitor_log', 'Visitor Logs', 'UserCheck', [
            m('visitor_log', 'Visitor Logs', '/employee/visitor-log'),
        ]),
        /*
          Their OWN compliance logs, and adding one by hand. Not the Compliance
          module itself — templates, the business-wide History and approvals
          stay on /manager and /owner, which the page gate keeps staff out of.
        */
        entry('compliance', 'Compliance', 'ShieldCheck', [
            m('compliance', 'Compliance', '/employee/compliance'),
        ]),
        /*
          Named "Orders", matching MODULES.orders.label and the "Go to Orders"
          link on a shift's ordering task.

          It used to be labelled "Order Management" — the name of a DIFFERENT
          module (order_guide), which employees cannot open at all. The Orders
          page renders no heading of its own, so this row was the only name on
          screen: following "Go to Orders" landed you somewhere calling itself
          Order Management, and it read as the link going to the wrong place.
          It never did; the destination was wearing the wrong name.
        */
        entry('orders', 'Orders', 'ShoppingCart', [
            m('orders', 'Orders', '/employee/orders'),
        ]),
        /*
          Their OWN training — assigned items and items meant for their role.
          The library and the team's progress are /manager/training, which a
          Staff member reaches only through a custom role granting Training
          (then it appears as "Team Training" — see withAddOnEntries).
        */
        entry('training', 'Knowledge', 'GraduationCap', [
            m('training', 'Knowledge', '/employee/training'),
        ]),
    ],

    // Four entries is not a problem to solve. Nesting here would produce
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
        // Progress, assigning and sign-off, plus their own training. Library
        // editing stays with owners and managers (the API decides).
        entry('training', 'Training', 'GraduationCap', [
            m('training', 'Training', '/supervisor/training'),
        ]),
    ],
};

const CUSTOM_GROUPS: {
    id: string;
    label: string;
    icon: string;
    members: { key: ModuleKey; label: string; hidden?: boolean }[];
    /** Same meaning as `entry`'s — which child the group lands on. */
    defaultKey?: ModuleKey;
}[] = [
    { id: 'dashboard', label: 'Dashboard', icon: 'LayoutDashboard', members: [{ key: 'dashboard', label: 'Dashboard' }] },
    { id: 'employees', label: 'Employees', icon: 'Users', members: [{ key: 'employees', label: 'Employees' }] },
    { id: 'roster', label: 'Roster', icon: 'CalendarDays', members: [{ key: 'roster', label: 'Roster' }] },
    {
        id: 'ordering', label: 'Workflow', icon: 'Package', members: [
            { key: 'checklists', label: 'Task Management' },
            { key: 'order_guide', label: 'Order Management' },
            // No row of its own — see NavMember.hidden. A role granted `orders`
            // but neither sibling still gets the entry, landing here.
            { key: 'orders', label: 'Orders', hidden: true },
        ],
    },
    {
        id: 'compliance', label: 'Operations', icon: 'ClipboardCheck', members: [
            { key: 'compliance', label: 'Compliance' },
            { key: 'visitor_log', label: 'Visitor Logs' },
            { key: 'training', label: 'Training' },
        ],
    },
    {
        id: 'my_shifts', label: 'My Shifts', icon: 'CalendarCheck', members: [
            { key: 'shifts', label: 'My Shifts' },
            { key: 'availability', label: 'Availability' },
        ],
    },
    {
        id: 'time', label: 'Worklog', icon: 'Clock', members: [
            { key: 'timesheets', label: 'Timesheets' },
            { key: 'attendance', label: 'Attendance' },
            { key: 'leave', label: 'Leave' },
            { key: 'approvals', label: 'Approvals' },
        ],
        defaultKey: 'attendance',
    },
    { id: 'payroll', label: 'Payroll', icon: 'DollarSign', members: [{ key: 'payroll', label: 'Payroll' }] },
    { id: 'sales', label: 'Sales', icon: 'Receipt', members: [{ key: 'sales', label: 'Sales' }] },
    { id: 'analytics', label: 'Analytics', icon: 'BarChart3', members: [{ key: 'analytics', label: 'Analytics' }] },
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
        // the user has no way to reach. `defaultKey` is passed through but only
        // honoured when that child survived the permission filter; a role
        // without attendance must not land on /attendance.
        //
        // A group left with a single link is named after that link: "Workflow"
        // over nothing but Order Management read as a different place from
        // the page it opened. A second visible link brings the group name back.
        if (members.length > 0) {
            const visible = members.filter((member) => !member.hidden);
            const solo = visible.length <= 1 ? (visible[0] ?? members[0]) : null;
            out.push(entry(
                group.id,
                solo ? solo.label : group.label,
                solo ? MODULES[solo.key].icon : group.icon,
                members,
                group.defaultKey
            ));
        }
    }

    return out;
}

/**
 * How the page an add-on opens relates to the page a built-in role already has
 * for the same module. Anything not listed is a genuinely DIFFERENT page — the
 * person's own records against everyone's — and gets its own "Team …" entry.
 *
 *   same     The same screen showing the same thing. The add-on gives nothing
 *            new to navigate to, so it adds no entry.
 *   upgrade  The same screen, but the add-on lets them do more on it. One
 *            entry still, which opens the add-on's version once the grant
 *            reaches Add & edit. A view-only grant changes nothing for them:
 *            their own page already shows it, and sending them to the add-on
 *            version would show read-only controls where they had working ones.
 *
 * Each row was checked against the page files, not assumed:
 *   employee.visitor_log  both render VisitorLogView over the whole register
 *   employee.shifts       both are "My Shifts" over /api/shifts/me
 *   employee.orders       /manager/orders re-exports /employee/orders; the API
 *                         scopes Staff to their assigned categories
 *   supervisor.roster     /supervisor/roster re-exports /manager/roster, which
 *                         renders read-only for a supervisor
 *   supervisor.attendance /supervisor/attendance re-exports /manager/attendance;
 *                         the API limits a supervisor's corrections to their own
 *
 * Deliberately different, so NOT here: Staff Timesheets, Attendance and Leave
 * (only their own), Staff and Supervisor Dashboard (personal / two links, not
 * the venue's figures). Managers have no rows at all — their pages ARE the
 * pages an add-on opens.
 */
type PageOverlap = 'same' | 'upgrade';
const PAGE_OVERLAP: Partial<Record<NavRole, Partial<Record<ModuleKey, PageOverlap>>>> = {
    employee: { visitor_log: 'same', shifts: 'same', orders: 'upgrade' },
    // /supervisor/training is the same TrainingHub as /manager/training, and the
    // API grants an add-on's extra rights on either — so one entry.
    supervisor: { roster: 'upgrade', attendance: 'upgrade', training: 'same' },
};

/**
 * Icons for the TEAM row of a module a flat nav already lists personally.
 * Only modules that can produce such a row need one: those not in
 * PAGE_OVERLAP whose personal page is on the Staff or Supervisor nav.
 */
const TEAM_ICONS: Partial<Record<ModuleKey, string>> = {
    dashboard: 'Gauge',
    attendance: 'ClockCheck',
    timesheets: 'Files',
    leave: 'CalendarOff',
    compliance: 'ClipboardCheck',
    training: 'School',
};

/** Exposed for tests: the overlap recorded for a base role and module. */
export function pageOverlap(role: string | null | undefined, key: ModuleKey): PageOverlap | undefined {
    return PAGE_OVERLAP[role as NavRole]?.[key];
}

/**
 * A built-in role's nav with the modules their add-on custom roles open woven
 * in, each where that module normally lives.
 *
 * Nothing is labelled with the role. A sidebar entry called "Bookkeeper" asks
 * people to remember who they are to find Payroll; a Payroll entry lets them
 * find it the way everyone else does. The role is a reason for access, not a
 * place — so Manager + "Bookkeeper" simply gains a Payroll entry, and Staff +
 * "Head Chef" a Roster entry, as if it had always been part of their nav.
 *
 * Where each add-on module goes, first match wins:
 *   1. its page is already in the nav (a manager granted Roster) — nothing;
 *   2. the module is already in the nav at a DIFFERENT page — Staff granted
 *      Timesheets keep /employee/timesheets (their own) — the team page sits
 *      beside it as "Team Timesheets", so the two are told apart by name.
 *      Unless it is the same screen (PAGE_OVERLAP): then it stays ONE entry,
 *      which opens the add-on's version when that lets them do more;
 *   3. the nav has the group it belongs to (Worklog, Operations) — it joins;
 *   4. otherwise it becomes its own entry, in the position the full nav gives
 *      that group.
 *
 * The base nav is never reordered or renamed: people know where their own
 * things are, and an add-on that moved them would be a cost for a gain.
 *
 * A FLAT base nav (Staff, Supervisor: one row per module, no groups) stays
 * flat. Grouping was taken out of the Staff nav on purpose, so an add-on must
 * not fold Approvals into a "Worklog" there: every addition is its own row, and
 * a team page is its own row directly under the personal one.
 */
export function withAddOnEntries(
    base: NavEntry[],
    permissions: PermissionMap | null | undefined,
    /** The built-in role `base` was built for. Decides same-screen overlaps. */
    baseRole?: string | null
): NavEntry[] {
    const present = new Set(base.flatMap((e) => e.members.map((member) => member.href)));
    const additions = grantedModules(permissions).filter((key) => !present.has(primaryPathFor(key)));
    if (additions.length === 0) return base;

    const entries = base.map((navEntry) => ({ ...navEntry, members: [...navEntry.members] }));
    const flat = base.every((navEntry) => navEntry.members.length === 1);
    const groupOrder = CUSTOM_GROUPS.map((g) => g.id);
    // Where an entry sits in the full nav: by its own id when that is a group
    // id, otherwise by the group its module belongs to. The Staff nav's ids
    // are module keys ('shifts', 'orders'), and ranking by id alone gave them
    // no place at all — so every add-on landed at the bottom.
    const rankOf = (navEntry: NavEntry): number => {
        const byId = groupOrder.indexOf(navEntry.id);
        if (byId !== -1) return byId;
        const key = navEntry.members[0]?.key;
        return CUSTOM_GROUPS.findIndex((g) => g.members.some((member) => member.key === key));
    };
    const insertByRank = (created: NavEntry) => {
        const rank = rankOf(created);
        const before = entries.findIndex((e) => {
            const r = rankOf(e);
            return r !== -1 && rank !== -1 && r > rank;
        });
        if (before === -1) entries.push(created);
        else entries.splice(before, 0, created);
    };

    for (const key of additions) {
        const href = primaryPathFor(key);
        const group = CUSTOM_GROUPS.find((g) => g.members.some((member) => member.key === key));
        const def = group?.members.find((member) => member.key === key);

        // 2. Beside the page they already have for this module — unless it is
        // the same screen, which stays one entry (see PAGE_OVERLAP). Staff's
        // Visitor Log is the whole register already; "Team Visitor Log" beside
        // it was one page listed twice.
        const holder = entries.find((e) => e.members.some((member) => member.key === key));
        if (holder) {
            const overlap = pageOverlap(baseRole, key);
            if (overlap === 'upgrade' && hasAccess(permissions, key, 'write')) {
                // Same entry, same name, same place — it now opens the version
                // the add-on lets them edit. Replaced rather than mutated: the
                // base nav objects are shared (NAV) and must stay untouched.
                const at = holder.members.findIndex((member) => member.key === key);
                const previous = holder.members[at].href;
                holder.members[at] = { ...holder.members[at], href };
                // A group that landed on that page lands on its new address.
                if (holder.href === previous) holder.href = href;
            } else if (!overlap) {
                const team: NavMember = { key, label: `Team ${MODULES[key].label}`, href, team: true };
                if (flat) {
                    // Its own row, straight under the personal one — with its
                    // own icon, or the collapsed sidebar shows two identical ones.
                    const teamEntry = entry(`${key}:team`, team.label, TEAM_ICONS[key] ?? MODULES[key].icon, [team]);
                    entries.splice(entries.indexOf(holder) + 1, 0, teamEntry);
                } else {
                    holder.members.push(team);
                }
            }
            continue;
        }

        const member: NavMember = { key, label: def?.label ?? MODULES[key].label, href, hidden: def?.hidden };

        // A flat nav gets a plain row named after the module, in the place the
        // full nav gives it.
        if (flat) {
            insertByRank(entry(key, member.label, MODULES[key].icon, [{ ...member, hidden: false }]));
            continue;
        }

        // 3. Into its usual group.
        const existing = group && entries.find((e) => e.id === group.id);
        if (existing) {
            // A single link that becomes a group takes the group's own name:
            // Staff's "Orders" gaining Task Management is Workflow, not a
            // heading called "Orders" with Task Management inside it.
            if (visibleChildren(existing).length === 1 && !member.hidden) {
                existing.label = group!.label;
                existing.icon = group!.icon;
            }
            existing.members.push(member);
            continue;
        }

        // 4. Its own entry, before the first base entry that comes later in the
        // full nav. It keeps the group's id, so a later sibling joins it (and
        // the rule above then renames it to the group) — but while it holds a
        // single link it is named after that link: a "Worklog" row that opens
        // Approvals reads as the wrong place.
        const visible = !member.hidden;
        const created = group
            ? entry(
                group.id,
                visible ? member.label : group.label,
                visible ? MODULES[key].icon : group.icon,
                [member],
                group.defaultKey
            )
            : entry(key, MODULES[key].label, MODULES[key].icon, [member]);
        insertByRank(created);
    }

    return entries;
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

// ── User ordering ────────────────────────────────────────────────────────────
// The sidebar rows are draggable, and the arrangement is remembered per browser
// (see NAV_ORDER_STORAGE_KEY). Everything about that is presentation, so it
// lives out here rather than in the component.

/**
 * localStorage key holding an array of NavEntry ids in the user's chosen order.
 *
 * Same shape and same approach as the existing `roster_employee_order` key, so
 * there is one way this app remembers a drag order rather than two.
 */
export const NAV_ORDER_STORAGE_KEY = 'sidebar-nav-order';

/**
 * Apply a saved drag order to the entries a user can actually see.
 *
 * Deliberately tolerant in both directions, because the saved list and the live
 * nav drift apart on their own:
 *   - ids in storage that no longer exist (a module was removed, or the user's
 *     permissions changed) are dropped;
 *   - entries missing from storage — anything shipped after the order was saved
 *     — are appended in their registry order rather than vanishing.
 *
 * That second rule is the important one: without it, adding a module to NAV
 * would make it invisible to every existing user, which is a bug nobody would
 * think to look for in a drag handler.
 */
export function applyNavOrder(entries: NavEntry[], savedOrder: string[] | null): NavEntry[] {
    if (!savedOrder?.length) return entries;

    const byId = new Map(entries.map((navEntry) => [navEntry.id, navEntry]));
    const ordered: NavEntry[] = [];

    for (const id of savedOrder) {
        const navEntry = byId.get(id);
        if (navEntry) {
            ordered.push(navEntry);
            byId.delete(id);
        }
    }

    // Whatever storage did not mention, in registry order.
    for (const navEntry of entries) {
        if (byId.has(navEntry.id)) ordered.push(navEntry);
    }

    return ordered;
}

/** Read the saved order, tolerating absent, unparsable or malformed values. */
export function readNavOrder(): string[] | null {
    try {
        const raw = localStorage.getItem(NAV_ORDER_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) && parsed.every((v) => typeof v === 'string') ? parsed : null;
    } catch {
        return null;
    }
}

/** Persist a new order. Storage can throw (private mode, quota) — never fatal. */
export function writeNavOrder(ids: string[]): void {
    try {
        localStorage.setItem(NAV_ORDER_STORAGE_KEY, JSON.stringify(ids));
    } catch {
        // A sidebar that forgets its arrangement is a far smaller problem than
        // one that throws while you are dragging.
    }
}

/** Which groups the user has explicitly opened or closed, by entry id. */
export const NAV_EXPANDED_STORAGE_KEY = 'sidebar-nav-expanded';

/** Read the saved open/closed groups, tolerating absent or corrupt values. */
export function readNavExpanded(): Record<string, boolean> | null {
    try {
        const raw = localStorage.getItem(NAV_EXPANDED_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
        return Object.fromEntries(
            Object.entries(parsed).filter(([, v]) => typeof v === 'boolean')
        ) as Record<string, boolean>;
    } catch {
        return null;
    }
}

/** Persist the open/closed groups. Never fatal — see writeNavOrder. */
export function writeNavExpanded(state: Record<string, boolean>): void {
    try {
        localStorage.setItem(NAV_EXPANDED_STORAGE_KEY, JSON.stringify(state));
    } catch {
        // Not remembering which groups were open is survivable.
    }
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

// ── Sub-menu ordering ────────────────────────────────────────────────────────
// The children inside a group are draggable too. Kept as a SEPARATE key from
// NAV_ORDER_STORAGE_KEY rather than nesting the child lists inside the top-level
// array: the two are edited independently, and one shape per concern means a
// corrupt or stale value in one cannot take the other down with it.

/**
 * localStorage key holding `{ [entryId]: ModuleKey[] }` — the user's chosen
 * order for the children of each group, keyed by the group's stable id.
 *
 * Keyed by entry id, not by role, because ids ARE stable across roles: `time`
 * means Worklog whether an owner or an employee is looking at it,
 * so arranging that group once arranges it everywhere the user sees it.
 */
export const NAV_CHILD_ORDER_STORAGE_KEY = 'sidebar-nav-child-order';

/**
 * Apply a saved child order to the members a user can actually see.
 *
 * Exactly as tolerant as applyNavOrder, and for the same two reasons: keys in
 * storage that no longer resolve (module removed, permission revoked) are
 * dropped, and members storage has never heard of are appended in registry
 * order. Without the second rule, adding a module to an existing group would
 * make it invisible to everyone who had ever dragged that group's children.
 */
export function applyChildOrder(
    children: NavMember[],
    savedOrder: string[] | null | undefined
): NavMember[] {
    if (!savedOrder?.length) return children;

    const byKey = new Map(children.map((member) => [memberId(member), member]));
    const ordered: NavMember[] = [];

    for (const key of savedOrder) {
        const member = byKey.get(key);
        if (member) {
            ordered.push(member);
            byKey.delete(key);
        }
    }

    for (const member of children) {
        if (byKey.has(memberId(member))) ordered.push(member);
    }

    return ordered;
}

/** Read the saved child orders, tolerating absent, unparsable or malformed values. */
export function readNavChildOrder(): Record<string, string[]> | null {
    try {
        const raw = localStorage.getItem(NAV_CHILD_ORDER_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;

        // Each value must be an array of strings; anything else is discarded
        // rather than allowed to reach applyChildOrder as a surprise.
        return Object.fromEntries(
            Object.entries(parsed).filter(
                ([, v]) => Array.isArray(v) && v.every((k) => typeof k === 'string')
            )
        ) as Record<string, string[]>;
    } catch {
        return null;
    }
}

/** Persist the child orders. Never fatal — see writeNavOrder. */
export function writeNavChildOrder(state: Record<string, string[]>): void {
    try {
        localStorage.setItem(NAV_CHILD_ORDER_STORAGE_KEY, JSON.stringify(state));
    } catch {
        // A sub-menu that forgets its arrangement beats one that throws mid-drag.
    }
}

/**
 * Which modules a role's bottom bar shows, in order, when the first four of
 * the flat list are not the right four.
 *
 * The bar has four slots and by default takes the flat list from the top, which
 * follows the sidebar. For a manager that put Task Management in the last slot
 * and left My Shifts — the page a manager opens on the phone to see when they
 * are working — eight rows deep in the drawer. Roles not listed here keep the
 * default, as does a custom role, whose matrix decides what exists at all.
 */
export const MOBILE_BAR_KEYS: Partial<Record<NavRole, ModuleKey[]>> = {
    // Dashboard (home) first, then the four the owner asked for (2026-11-08):
    // the roster, who is on, the day's tasks, and Sales (staff entries wait
    // there for approval, with its badge). Five tabs plus More.
    owner: ['dashboard', 'roster', 'attendance', 'checklists', 'sales'],
    manager: ['dashboard', 'employees', 'roster', 'shifts'],
    // Employee bar (2026-11-13): my shifts, clock in, leave, orders, Knowledge.
    // Dashboard came off the bar (still in More); availability, timesheets,
    // visitor log and compliance sit under More. Five tabs plus More.
    employee: ['shifts', 'attendance', 'leave', 'orders', 'training'],
};

/**
 * The bar for any role without its own entry above (owner, supervisor, custom).
 * Employees is deliberately left off — it lives under More.
 */
export const DEFAULT_MOBILE_BAR_KEYS: ModuleKey[] = ['dashboard', 'roster', 'attendance', 'checklists'];

/**
 * The modules for the bottom bar: the role's pick list where one exists, then
 * the flat list in order to fill whatever slots remain. A picked module the
 * role cannot actually reach is skipped rather than shown as a dead tab.
 *
 * A pick list also caps the bar at its own length, so a role that picks three
 * gets three tabs (plus More) instead of the flat list's next entry sneaking
 * into the fourth slot. Backfill only replaces picks the role cannot reach.
 */
export function mobileBarItems(entries: NavEntry[], role: string, limit: number): FlatNavItem[] {
    const flat = flattenNavEntries(entries);
    const picks = MOBILE_BAR_KEYS[role as NavRole] ?? DEFAULT_MOBILE_BAR_KEYS;
    if (picks.length > 0) limit = Math.min(limit, picks.length);

    const chosen: FlatNavItem[] = [];
    for (const key of picks) {
        const item = flat.find((candidate) => candidate.key === key);
        if (item && !chosen.includes(item)) chosen.push(item);
    }
    for (const item of flat) {
        if (chosen.length >= limit) break;
        if (!chosen.includes(item)) chosen.push(item);
    }
    return chosen.slice(0, limit);
}
