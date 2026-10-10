import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

/**
 * Several custom roles per person, on top of any base role (migration 038).
 *
 * What has to hold:
 *   - roles merge most-permissive-wins, and never leak an ownerOnly module;
 *   - a manager/supervisor/Staff member keeps EXACTLY their base access, and an
 *     add-on only ever adds to it;
 *   - on a personal page, Staff are served as Staff, so an add-on cannot turn
 *     "my timesheets" into everyone's;
 *   - only the owner can change anyone's access — which used to be checked only
 *     for custom roles, and only after the Employee row had been written.
 */

type Result = { data: unknown; error: unknown; count?: number };
type AuthUser = Record<string, any>;

let ops: Array<{ table: string; op: string; payload?: any; filters: Array<[string, unknown]> }> = [];
let tables: Record<string, Result> = {};
let tablesByOp: Record<string, Partial<Record<string, Result>>> = {};
let rpcCalls: Array<{ fn: string; args: any }> = [];
let authUser: AuthUser | null = null;
let pagePath: string | null = null;
let syncedUsers: string[] = [];

function makeQuery(table: string, result: Result) {
    const filters: Array<[string, unknown]> = [];
    let op = 'select';
    let payload: any;
    const record = () => { ops.push({ table, op, payload, filters }); };
    const resultFor = () => tablesByOp[table]?.[op] ?? result;

    const q: Record<string, unknown> = {
        select: () => q,
        insert: (p: any) => { op = 'insert'; payload = p; return q; },
        update: (p: any) => { op = 'update'; payload = p; return q; },
        delete: () => { op = 'delete'; return q; },
        eq: (c: string, v: unknown) => { filters.push([c, v]); return q; },
        neq: () => q,
        not: () => q,
        in: (c: string, v: unknown[]) => { filters.push([`in:${c}`, v]); return q; },
        order: () => q,
        limit: () => q,
        single: () => { record(); return Promise.resolve(resultFor()); },
        maybeSingle: () => { record(); return Promise.resolve(resultFor()); },
        then: (res: (v: Result) => unknown, rej: (e: unknown) => unknown) => {
            record();
            return Promise.resolve(resultFor()).then(res, rej);
        },
    };
    return q;
}

const fromTable = (t: string) => makeQuery(t, tables[t] ?? { data: null, error: null });

const client = () => ({
    from: fromTable,
    rpc: async (fn: string, args: any) => { rpcCalls.push({ fn, args }); return { data: null, error: null }; },
    auth: {
        getUser: async () => ({ data: { user: null }, error: null }),
        admin: {
            updateUserById: async () => ({ data: null, error: null }),
            getUserById: async () => ({ data: { user: null }, error: null }),
        },
    },
});

vi.mock('@/lib/supabase/server', () => ({ createClient: async () => client() }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => client() }));
vi.mock('next/headers', () => ({
    headers: async () => new Headers(pagePath ? { 'x-page-path': pagePath } : {}),
}));
vi.mock('@/lib/auth', () => ({
    getAuthUser: async () => authUser,
    requireRole: async (...roles: string[]) => (authUser && roles.includes(authUser.role) ? authUser : null),
    syncUserMetadata: async (id: string) => { syncedUsers.push(id); return true; },
}));
vi.mock('@/lib/audit', () => ({ logAudit: async () => {} }));

import {
    mergePermissions,
    effectiveAccessBreakdown,
    isAddOnPage,
    canHoldCustomRoles,
    requirePermission,
    getScopedAuthUser,
    MAX_CUSTOM_ROLES,
} from '@/lib/permissions';
import { roleClaimsFor, type HeldCustomRole } from '@/lib/permissions/resolve-roles';
import { parseRoleAssignment, finalRoleSet, sameRoleSet } from '@/lib/permissions/assign-roles';
import { withAddOnEntries, navEntriesFor, memberId, buildCustomNavEntries } from '@/lib/nav/groups';
import { PUT as UPDATE_EMPLOYEE } from '@/app/api/employees/[id]/route';
import { GET as LIST_LEAVE } from '@/app/api/leave/route';
import { DELETE as DELETE_LEAVE } from '@/app/api/leave/[id]/route';
import { PUT as DECIDE_ATTENDANCE_EDIT } from '@/app/api/attendance/requests/[id]/route';

const held = (id: string, name: string, permissions: Record<string, string>, slug: string | null = null): HeldCustomRole => ({
    role_id: id, name, slug, permissions: permissions as any, is_primary: false,
});

async function call(handler: any, body: unknown, id?: string) {
    const req = { json: async () => body, url: 'http://localhost/api', headers: new Headers() } as unknown as NextRequest;
    const res = await handler(req, id ? { params: Promise.resolve({ id }) } : undefined);
    return { status: res.status, body: (await res.json()) as any };
}

beforeEach(() => {
    ops = [];
    tables = {};
    tablesByOp = {};
    rpcCalls = [];
    authUser = null;
    pagePath = null;
    syncedUsers = [];
});

// ───────────────────────── merging ─────────────────────────

describe('mergePermissions — the most permissive level wins, per module', () => {
    it('takes the higher level where two roles overlap, and keeps each role\'s own modules', () => {
        const merged = mergePermissions([
            { roster: 'read', timesheets: 'edit' },
            { roster: 'write', payroll: 'read' },
        ] as any);
        expect(merged).toEqual({ roster: 'write', timesheets: 'edit', payroll: 'read' });
    });

    it('can only ever add: a role granting less does not lower another\'s grant', () => {
        expect(mergePermissions([{ leave: 'write' }, { leave: 'read' }] as any)).toEqual({ leave: 'write' });
    });

    it('never carries an ownerOnly module, an unknown key or a junk level through', () => {
        const merged = mergePermissions([
            { settings: 'write', audit: 'read', not_a_module: 'write', roster: 'superuser' },
            { roster: 'read' },
        ] as any);
        expect(merged).toEqual({ roster: 'read' });
    });

    it('merges nothing to {} — no access — never undefined', () => {
        expect(mergePermissions([])).toEqual({});
        expect(mergePermissions([null, undefined])).toEqual({});
    });
});

describe('effectiveAccessBreakdown — why someone can open a module', () => {
    it('names the role(s) responsible for each level', () => {
        const rows = effectiveAccessBreakdown([
            { name: 'Head Chef', permissions: { roster: 'write', leave: 'read' } as any },
            { name: 'Bookkeeper', permissions: { payroll: 'read', leave: 'read' } as any },
        ]);
        const byModule = Object.fromEntries(rows.map((r) => [r.module, r]));
        expect(byModule.roster).toMatchObject({ level: 'write', grantedBy: ['Head Chef'] });
        expect(byModule.payroll).toMatchObject({ level: 'read', grantedBy: ['Bookkeeper'] });
        expect(byModule.leave.grantedBy).toEqual(['Head Chef', 'Bookkeeper']);
    });

    it('agrees with mergePermissions', () => {
        const roles = [
            { name: 'A', permissions: { roster: 'read', orders: 'edit' } as any },
            { name: 'B', permissions: { roster: 'write' } as any },
        ];
        const merged = mergePermissions(roles.map((r) => r.permissions));
        for (const row of effectiveAccessBreakdown(roles)) expect(merged[row.module]).toBe(row.level);
    });
});

// ───────────────────────── claims ─────────────────────────

describe('roleClaimsFor — what gets cached for a person', () => {
    const chef = held('r-chef', 'Head Chef', { roster: 'write' }, 'head-chef');
    const books = held('r-books', 'Bookkeeper', { payroll: 'read' }, 'bookkeeper');

    it('a custom-only person: merged matrix, primary name and slug', () => {
        const claims = roleClaimsFor('custom', [chef, books]);
        expect(claims.permissions).toEqual({ roster: 'write', payroll: 'read' });
        expect(claims.custom_role_ids).toEqual(['r-chef', 'r-books']);
        expect(claims.role_name).toBe('Head Chef');
        expect(claims.role_slug).toBe('head-chef');
    });

    it('a custom-only person whose roles all went away gets {}, not null', () => {
        expect(roleClaimsFor('custom', []).permissions).toEqual({});
    });

    it('a manager with add-ons: merged matrix, but NO slug — they keep their own /manager URLs', () => {
        const claims = roleClaimsFor('manager', [books]);
        expect(claims.permissions).toEqual({ payroll: 'read' });
        expect(claims.role_slug).toBeNull();
        expect(claims.role_name).toBe('Bookkeeper');
    });

    it('a built-in person with no add-ons: permissions null — exactly the pre-038 path', () => {
        for (const role of ['manager', 'supervisor', 'employee']) {
            expect(roleClaimsFor(role, []).permissions).toBeNull();
        }
    });

    it('the owner never holds custom roles, even if rows exist', () => {
        expect(canHoldCustomRoles('owner')).toBe(false);
        expect(roleClaimsFor('owner', [chef]).permissions).toBeNull();
        expect(roleClaimsFor('owner', [chef]).custom_role_ids).toEqual([]);
    });
});

// ───────────────────────── page scope ─────────────────────────

describe('isAddOnPage — pages a built-in person reaches only through an add-on', () => {
    it('is false on their own prefix', () => {
        expect(isAddOnPage('employee', '/employee/timesheets')).toBe(false);
        expect(isAddOnPage('manager', '/manager/roster/2026-01-05')).toBe(false);
    });

    it('is true on another prefix\'s module page', () => {
        expect(isAddOnPage('employee', '/manager/timesheets')).toBe(true);
        expect(isAddOnPage('manager', '/owner/payroll')).toBe(true);
    });

    it('is false for a non-module page, a custom or owner base, and an unknown page', () => {
        expect(isAddOnPage('employee', '/profile')).toBe(false);
        expect(isAddOnPage('custom', '/manager/roster')).toBe(false);
        expect(isAddOnPage('owner', '/manager/roster')).toBe(false);
        expect(isAddOnPage('employee', undefined)).toBe(false);
    });
});

// ───────────────────────── requirePermission ─────────────────────────

const staffWith = (permissions: Record<string, string>): AuthUser => ({
    user_id: 'u-staff', role: 'employee', business_id: 'biz-1', employee_id: 'E1', permissions,
});
const managerWith = (permissions: Record<string, string>): AuthUser => ({
    user_id: 'u-mgr', role: 'manager', business_id: 'biz-1', permissions,
});

describe('requirePermission — a built-in role plus add-ons', () => {
    it('Staff + Roster reaches a manager-only roster route, served as a custom user', async () => {
        authUser = staffWith({ roster: 'write' });
        const user = await requirePermission('roster', 'write', 'owner', 'manager');
        expect(user?.role).toBe('custom');
        expect(user?.base_role).toBe('employee');
    });

    it('Staff + Timesheets on THEIR OWN page is served as Staff — their hours stay theirs', async () => {
        authUser = staffWith({ timesheets: 'read' });
        pagePath = '/employee/timesheets';
        const user = await requirePermission('timesheets', 'read', 'owner', 'manager', 'employee');
        expect(user?.role).toBe('employee');
    });

    it('Staff + Timesheets on the TEAM page is served through the add-on', async () => {
        authUser = staffWith({ timesheets: 'read' });
        pagePath = '/manager/timesheets';
        const user = await requirePermission('timesheets', 'read', 'owner', 'manager', 'employee');
        expect(user?.role).toBe('custom');
    });

    it('a read-only add-on does not grant a write the base role lacks', async () => {
        authUser = staffWith({ roster: 'read' });
        expect(await requirePermission('roster', 'write', 'owner', 'manager')).toBeNull();
    });

    it('a manager stays a manager wherever the manager already had access', async () => {
        authUser = managerWith({ roster: 'read', payroll: 'read' });
        pagePath = '/owner/payroll';
        const user = await requirePermission('roster', 'write', 'owner', 'manager');
        expect(user?.role).toBe('manager');
    });

    it('Manager + Bookkeeper reaches owner-only payroll', async () => {
        authUser = managerWith({ payroll: 'read' });
        expect((await requirePermission('payroll', 'read', 'owner'))?.role).toBe('custom');
        expect(await requirePermission('payroll', 'write', 'owner')).toBeNull();
    });

    it('a built-in role with no add-ons is decided by the fallback list alone, as before', async () => {
        authUser = { user_id: 'u', role: 'employee', business_id: 'biz-1' };
        expect(await requirePermission('roster', 'read', 'owner', 'manager')).toBeNull();
        expect((await requirePermission('shifts', 'read', 'employee'))?.role).toBe('employee');
    });

    it('an add-on never opens an ownerOnly module', async () => {
        authUser = managerWith({ settings: 'write', audit: 'read' } as any);
        expect(await requirePermission('settings', 'read', 'owner')).toBeNull();
        expect(await requirePermission('audit', 'read', 'owner')).toBeNull();
    });
});

describe('getScopedAuthUser — routes that admit everyone and scope by role', () => {
    it('Staff + Roster on the roster page are served through the add-on (availability was 403)', async () => {
        authUser = staffWith({ roster: 'write' });
        pagePath = '/manager/roster';
        // Roster implies an availability read — the roster page needs it.
        expect((await getScopedAuthUser('availability', 'read'))?.role).toBe('custom');
    });

    it('the same person on their own page is still plain Staff', async () => {
        authUser = staffWith({ roster: 'write' });
        pagePath = '/employee/availability';
        expect((await getScopedAuthUser('availability', 'read'))?.role).toBe('employee');
    });

    it('an add-on that does not cover the module changes nothing, on any page', async () => {
        authUser = staffWith({ sales: 'edit' });
        pagePath = '/manager/timesheets';
        expect((await getScopedAuthUser('timesheets', 'read'))?.role).toBe('employee');
    });

    it('a person without add-ons comes back exactly as they are', async () => {
        authUser = { user_id: 'u', role: 'employee', business_id: 'biz-1' };
        pagePath = '/manager/roster';
        expect(await getScopedAuthUser('availability', 'read')).toBe(authUser);
    });
});

// ───────────────────────── assignment rules ─────────────────────────

describe('parseRoleAssignment / finalRoleSet', () => {
    it('puts the primary first and de-duplicates', () => {
        const parsed = parseRoleAssignment({ custom_role_ids: ['a', 'b', 'a'], primary_custom_role_id: 'b' });
        expect(parsed).toEqual({ roleIds: ['b', 'a'], primaryId: 'b' });
    });

    it('still accepts the single-role field older clients send', () => {
        expect(parseRoleAssignment({ custom_role_id: 'a' })).toEqual({ roleIds: ['a'], primaryId: 'a' });
    });

    it('refuses more than the cap, a primary not in the set, and junk', () => {
        const tooMany = Array.from({ length: MAX_CUSTOM_ROLES + 1 }, (_, i) => `r${i}`);
        expect(parseRoleAssignment({ custom_role_ids: tooMany })).toHaveProperty('error');
        expect(parseRoleAssignment({ custom_role_ids: ['a'], primary_custom_role_id: 'z' })).toHaveProperty('error');
        expect(parseRoleAssignment({ custom_role_ids: 'a' })).toHaveProperty('error');
    });

    it('says nothing when the body says nothing about roles', () => {
        expect(parseRoleAssignment({ phone: '0400' })).toBeUndefined();
    });

    it('a demotion that names no roles CLEARS them — Head Chef to Staff must not keep Head Chef', () => {
        expect(finalRoleSet({ currentBase: 'custom', nextBase: 'employee', currentRoleIds: ['chef'], requested: undefined }))
            .toEqual({ roleIds: [], primaryId: null });
    });

    it('an unchanged base that names no roles keeps them', () => {
        expect(finalRoleSet({ currentBase: 'manager', nextBase: 'manager', currentRoleIds: ['books'], requested: undefined }))
            .toEqual({ roleIds: ['books'], primaryId: 'books' });
    });

    it('custom-only needs at least one role; the owner can hold none', () => {
        expect(finalRoleSet({ currentBase: 'employee', nextBase: 'custom', currentRoleIds: [], requested: { roleIds: [], primaryId: null } }))
            .toHaveProperty('error');
        expect(finalRoleSet({ currentBase: 'owner', nextBase: 'owner', currentRoleIds: [], requested: { roleIds: ['a'], primaryId: 'a' } }))
            .toHaveProperty('error');
    });

    it('sameRoleSet ignores order past the primary, but not a change of primary', () => {
        expect(sameRoleSet(['a', 'b', 'c'], ['a', 'c', 'b'])).toBe(true);
        expect(sameRoleSet(['a', 'b'], ['b', 'a'])).toBe(false);
    });
});

// ───────────────────────── nav ─────────────────────────

describe('withAddOnEntries — add-on modules land where they normally live', () => {
    const labels = (entries: ReturnType<typeof navEntriesFor>) => entries.map((e) => e.label);
    const hrefs = (entries: ReturnType<typeof navEntriesFor>) =>
        entries.flatMap((e) => e.members.map((m) => m.href));

    it('never labels anything with the role — Manager + Bookkeeper just gains a Payroll entry', () => {
        const base = navEntriesFor('manager');
        const entries = withAddOnEntries(base, { payroll: 'read', roster: 'write' } as any);
        const payroll = entries.find((e) => e.id === 'payroll');
        expect(payroll?.label).toBe('Payroll');
        expect(payroll?.members.map((m) => m.href)).toEqual(['/owner/payroll']);
        // Roster is already on a manager's nav at the same page — not repeated.
        expect(hrefs(entries).filter((h) => h.endsWith('/roster'))).toEqual(['/manager/roster']);
        expect(labels(entries)).not.toContain('Extra access');
    });

    it('never reorders or renames what the person already had', () => {
        const base = navEntriesFor('employee');
        const entries = withAddOnEntries(base, { roster: 'write', sales: 'edit' } as any);
        const kept = entries.filter((e) => base.some((b) => b.id === e.id));
        expect(kept.map((e) => e.id)).toEqual(base.map((b) => b.id));
        expect(kept.map((e) => e.label)).toEqual(base.map((b) => b.label));
    });

    it('places a new entry where the full nav puts it — Roster right after Dashboard', () => {
        const entries = withAddOnEntries(navEntriesFor('employee'), { roster: 'write' } as any);
        expect(entries.map((e) => e.id).slice(0, 2)).toEqual(['dashboard', 'roster']);
    });

    it('puts a team page BESIDE the personal one, named so the two are told apart', () => {
        // The Staff nav is flat, so the team page is its own row, directly
        // under the personal one — not folded into a group.
        const entries = withAddOnEntries(navEntriesFor('employee'), { timesheets: 'read' } as any);
        const at = entries.findIndex((e) => e.id === 'timesheets');
        expect(entries[at + 1].label).toBe('Team Timesheets');
        expect(entries.every((e) => e.members.length === 1)).toBe(true);
        const timesheets = entries.flatMap((e) => e.members).filter((m) => m.key === 'timesheets');
        expect(timesheets.map((m) => [m.label, m.href])).toEqual([
            ['Timesheets', '/employee/timesheets'],
            ['Team Timesheets', '/manager/timesheets'],
        ]);
        // Two members, one module: their identities must still differ.
        expect(new Set(timesheets.map(memberId)).size).toBe(2);
    });

    it('adds no second entry when both pages are the same view — Staff + Visitor Log', () => {
        // The Business Developer case: Staff already have the whole visitor
        // register, so "Visitor Logs" + "Team Visitor Log" was one page twice.
        const base = navEntriesFor('employee');
        const entries = withAddOnEntries(base, { visitor_log: 'read', sales: 'edit' } as any, 'employee');
        const visitorEntries = entries.flatMap((e) => e.members).filter((m) => m.key === 'visitor_log');
        expect(visitorEntries.map((m) => m.href)).toEqual(['/employee/visitor-log']);
        // The rest of the grant still lands.
        expect(entries.flatMap((e) => e.members).some((m) => m.key === 'sales')).toBe(true);
    });

    const hrefsFor = (entries: ReturnType<typeof navEntriesFor>, key: string) =>
        entries.flatMap((e) => e.members).filter((m) => m.key === key).map((m) => m.href);

    it('Staff + Shifts: both pages are "My Shifts", so still one entry', () => {
        const entries = withAddOnEntries(navEntriesFor('employee'), { shifts: 'write' } as any, 'employee');
        expect(hrefsFor(entries, 'shifts')).toEqual(['/employee/shifts']);
    });

    it('Staff + Orders: one entry, opening the wider version only once they can edit there', () => {
        const edit = withAddOnEntries(navEntriesFor('employee'), { orders: 'edit' } as any, 'employee');
        expect(hrefsFor(edit, 'orders')).toEqual(['/manager/orders']);
        // The entry kept its name and its place.
        expect(edit.find((e) => e.members.some((m) => m.key === 'orders'))?.label).toBe('Orders');

        // View-only adds nothing to the page they can already order from.
        const read = withAddOnEntries(navEntriesFor('employee'), { orders: 'read' } as any, 'employee');
        expect(hrefsFor(read, 'orders')).toEqual(['/employee/orders']);
    });

    it('Supervisor + Roster/Attendance: one entry each, upgraded to the editable page', () => {
        const entries = withAddOnEntries(
            navEntriesFor('supervisor'),
            { roster: 'write', attendance: 'edit' } as any,
            'supervisor'
        );
        expect(hrefsFor(entries, 'roster')).toEqual(['/manager/roster']);
        expect(hrefsFor(entries, 'attendance')).toEqual(['/manager/attendance']);
        // A solo entry lands where its only member now points.
        expect(entries.find((e) => e.id === 'roster')?.href).toBe('/manager/roster');
    });

    it('never lists a module twice unless the second is a genuinely different Team page', () => {
        const everything = Object.fromEntries(
            ['dashboard', 'employees', 'roster', 'shifts', 'availability', 'attendance', 'timesheets', 'leave',
                'approvals', 'payroll', 'sales', 'analytics', 'checklists', 'compliance', 'visitor_log',
                'order_guide', 'orders'].map((k) => [k, 'write'])
        );
        for (const role of ['employee', 'supervisor', 'manager']) {
            const members = withAddOnEntries(navEntriesFor(role), everything as any, role).flatMap((e) => e.members);
            const byKey = new Map<string, typeof members>();
            for (const m of members) byKey.set(m.key, [...(byKey.get(m.key) ?? []), m]);
            for (const [key, list] of byKey) {
                // At most two, and when two: different pages, the second marked Team.
                expect(list.length, `${role}.${key}`).toBeLessThanOrEqual(2);
                if (list.length === 2) {
                    expect(list[0].href, `${role}.${key}`).not.toBe(list[1].href);
                    expect(list[1].team, `${role}.${key}`).toBe(true);
                }
            }
            // And no two entries anywhere open the same page.
            const hrefs = members.map((m) => m.href);
            expect(new Set(hrefs).size, role).toBe(hrefs.length);
        }
    });

    it('joins the group the module belongs to — on a grouped nav', () => {
        const entries = withAddOnEntries(navEntriesFor('manager'), { order_guide: 'read' } as any, 'manager');
        const workflow = entries.filter((e) => e.id === 'ordering');
        expect(workflow).toHaveLength(1);
        expect(workflow[0].members.map((m) => m.label)).toContain('Order Management');
    });

    it('keeps a flat Staff nav flat — each add-on is its own row, named after the module', () => {
        const entries = withAddOnEntries(
            navEntriesFor('employee'),
            { leave: 'write', approvals: 'read', checklists: 'read' } as any,
            'employee'
        );
        expect(entries.every((e) => e.members.length === 1)).toBe(true);
        expect(entries.map((e) => e.label)).toEqual(expect.arrayContaining(['Approvals', 'Task Management', 'Team Leave']));
        expect(entries.map((e) => e.label)).not.toContain('Worklog');
        expect(entries.map((e) => e.label)).not.toContain('Workflow');
        // Their own Orders row is untouched.
        expect(entries.find((e) => e.id === 'orders')?.label).toBe('Orders');
    });

    it('a new single-link entry is named after its link, and takes the group name once a sibling joins', () => {
        // A grouped nav whose Operations group is down to one link.
        const base = [
            ...navEntriesFor('manager').filter((e) => e.id !== 'compliance'),
            { id: 'compliance', label: 'Compliance', icon: 'ShieldCheck', href: '/manager/compliance',
              members: [{ key: 'compliance' as const, label: 'Compliance', href: '/manager/compliance' }] },
        ];
        const joined = withAddOnEntries(base, { visitor_log: 'read' } as any, 'manager');
        const ops = joined.find((e) => e.id === 'compliance')!;
        expect(ops.label).toBe('Operations');
        expect(ops.members.map((m) => m.label)).toEqual(['Compliance', 'Visitor Logs']);

        // A lone Approvals link is called "Approvals", not "Worklog".
        const solo = withAddOnEntries(navEntriesFor('manager').filter((e) => e.id !== 'time'), { approvals: 'read' } as any, 'manager');
        expect(solo.find((e) => e.id === 'time')?.label).toBe('Approvals');
    });

    it('gives each Staff team row its own icon, so the collapsed sidebar can tell them apart', () => {
        const entries = withAddOnEntries(
            navEntriesFor('employee'),
            { attendance: 'read', timesheets: 'read', leave: 'read', dashboard: 'read' } as any,
            'employee'
        );
        const icons = entries.map((e) => e.icon);
        expect(new Set(icons).size).toBe(icons.length);
    });

    it('adds nothing when nothing is granted', () => {
        const base = navEntriesFor('supervisor');
        expect(withAddOnEntries(base, null)).toBe(base);
    });

    it('never mutates the shared base nav', () => {
        const before = JSON.stringify(navEntriesFor('employee'));
        withAddOnEntries(navEntriesFor('employee'), { checklists: 'read', timesheets: 'read', roster: 'write' } as any);
        expect(JSON.stringify(navEntriesFor('employee'))).toBe(before);
    });
});

// ───────────────────────── PUT /api/employees/[id] ─────────────────────────

const STAFF_ROW = { employee_id: 'E1', user_id: 'u-staff', business_id: 'biz-1', status: 'active', first_name: 'Sam', last_name: 'Lee' };

describe('PUT /api/employees/[id] — only the owner changes anyone\'s access', () => {
    it('refuses a Staff member promoting THEMSELVES to manager, and writes nothing', async () => {
        authUser = { user_id: 'u-staff', role: 'employee', business_id: 'biz-1', employee_id: 'E1' };
        tables.Employee = { data: STAFF_ROW, error: null };

        const res = await call(UPDATE_EMPLOYEE, { role: 'manager' }, 'E1');

        expect(res.status).toBe(403);
        expect(ops.find((o) => o.table === 'Employee' && o.op === 'update')).toBeUndefined();
        expect(ops.find((o) => o.table === 'User' && (o.op === 'insert' || o.op === 'update'))).toBeUndefined();
    });

    it('refuses a manager promoting someone to supervisor', async () => {
        authUser = { user_id: 'u-mgr', role: 'manager', business_id: 'biz-1' };
        tables.Employee = { data: STAFF_ROW, error: null };

        const res = await call(UPDATE_EMPLOYEE, { role: 'supervisor' }, 'E1');
        expect(res.status).toBe(403);
    });

    it('refuses a manager handing out a custom role', async () => {
        authUser = { user_id: 'u-mgr', role: 'manager', business_id: 'biz-1' };
        tables.Employee = { data: STAFF_ROW, error: null };

        const res = await call(UPDATE_EMPLOYEE, { custom_role_ids: ['r-chef'] }, 'E1');
        expect(res.status).toBe(403);
        expect(rpcCalls).toHaveLength(0);
    });

    it('lets an ordinary edit through when the unchanged role is echoed back', async () => {
        authUser = { user_id: 'u-mgr', role: 'manager', business_id: 'biz-1' };
        tables.Employee = { data: STAFF_ROW, error: null };

        const res = await call(UPDATE_EMPLOYEE, { role: 'employee', phone: '0400000000' }, 'E1');
        expect(res.status).toBe(200);
    });

    it('lets the owner give Staff two add-on roles: a User row, then one atomic assignment', async () => {
        authUser = { user_id: 'u-owner', role: 'owner', business_id: 'biz-1' };
        tables.Employee = { data: STAFF_ROW, error: null };
        tablesByOp.CustomRole = { select: { data: [{ role_id: 'r-chef' }, { role_id: 'r-stock' }], error: null } };

        const res = await call(
            UPDATE_EMPLOYEE,
            { custom_role_ids: ['r-chef', 'r-stock'], primary_custom_role_id: 'r-stock' },
            'E1'
        );

        expect(res.status).toBe(200);
        // Staff had no User row; one is created as 'employee' — they stay Staff.
        expect(ops.find((o) => o.table === 'User' && o.op === 'insert')?.payload.role).toBe('employee');
        expect(rpcCalls).toEqual([{
            fn: 'set_user_custom_roles',
            args: expect.objectContaining({ p_user_id: 'u-staff', p_role_ids: ['r-stock', 'r-chef'], p_primary: 'r-stock' }),
        }]);
        // The cached claims are refreshed, or the new access would not apply.
        expect(syncedUsers).toContain('u-staff');
    });

    it('refuses a role from outside the business before writing anything', async () => {
        authUser = { user_id: 'u-owner', role: 'owner', business_id: 'biz-1' };
        tables.Employee = { data: STAFF_ROW, error: null };
        tablesByOp.CustomRole = { select: { data: [], error: null } };

        const res = await call(UPDATE_EMPLOYEE, { custom_role_ids: ['r-elsewhere'] }, 'E1');
        expect(res.status).toBe(400);
        expect(rpcCalls).toHaveLength(0);
    });
});

// ───────────────── the level decides: view, add & edit, full access ─────────────────

describe('Leave and attendance follow the role level — view sees, edit decides, full access deletes', () => {
    const colleagueLeave = {
        request_id: 'L1', employee_id: 'E-other', business_id: 'biz-1', status: 'pending', paid_in_payroll_id: null,
    };

    it('GET /api/leave: Staff + Leave (view) see the team on /manager/leave, only their own on /employee/leave', async () => {
        tables.LeaveRequest = { data: [], error: null };
        authUser = staffWith({ leave: 'read' });

        pagePath = '/manager/leave';
        await call(LIST_LEAVE, undefined);
        expect(ops.find((o) => o.table === 'LeaveRequest')!.filters).not.toContainEqual(['employee_id', 'E1']);

        ops = [];
        pagePath = '/employee/leave';
        await call(LIST_LEAVE, undefined);
        expect(ops.find((o) => o.table === 'LeaveRequest')!.filters).toContainEqual(['employee_id', 'E1']);
    });

    it('DELETE /api/leave/[id]: Add & edit cannot delete a colleague\'s leave', async () => {
        tables.LeaveRequest = { data: colleagueLeave, error: null };
        authUser = staffWith({ leave: 'edit' });
        const res = await call(DELETE_LEAVE, undefined, 'L1');
        expect(res.status).toBe(403);
        expect(ops.some((o) => o.table === 'LeaveRequest' && o.op === 'delete')).toBe(false);
    });

    it('DELETE /api/leave/[id]: Full access deletes a colleague\'s leave', async () => {
        tables.LeaveRequest = { data: colleagueLeave, error: null };
        tablesByOp.LeaveRequest = { delete: { data: [{ request_id: 'L1' }], error: null } };
        tables.Employee = { data: { user_id: 'u-other' }, error: null };
        tables.User = { data: { role: 'employee' }, error: null };
        authUser = staffWith({ leave: 'write' });
        const res = await call(DELETE_LEAVE, undefined, 'L1');
        expect(res.status).toBe(200);
        expect(ops.some((o) => o.table === 'LeaveRequest' && o.op === 'delete')).toBe(true);
    });

    it('DELETE /api/leave/[id]: Full access still cannot delete a manager\'s leave', async () => {
        tables.LeaveRequest = { data: colleagueLeave, error: null };
        tables.Employee = { data: { user_id: 'u-mgr' }, error: null };
        tables.User = { data: { role: 'manager' }, error: null };
        authUser = staffWith({ leave: 'write' });
        const res = await call(DELETE_LEAVE, undefined, 'L1');
        expect(res.status).toBe(403);
    });

    it('PUT /api/attendance/requests/[id]: View only cannot decide; Add & edit can, but never their own', async () => {
        tables.AttendanceEditRequest = {
            data: { request_id: 'A1', employee_id: 'E1', business_id: 'biz-1', status: 'pending' }, error: null,
        };

        authUser = staffWith({ attendance: 'read' });
        expect((await call(DECIDE_ATTENDANCE_EDIT, { status: 'approved' }, 'A1')).status).toBe(401);

        authUser = staffWith({ attendance: 'edit' });
        const own = await call(DECIDE_ATTENDANCE_EDIT, { status: 'approved' }, 'A1');
        expect(own.status).toBe(403);
        expect(ops.some((o) => o.op === 'update')).toBe(false);
    });
});

describe('buildCustomNavEntries — a custom role\'s sidebar', () => {
    it('names a group with one link after that link — Order Management, not "Workflow"', () => {
        const entries = buildCustomNavEntries({ order_guide: 'edit', visitor_log: 'read', leave: 'read', approvals: 'read' } as any);
        const label = (id: string) => entries.find((e) => e.id === id)?.label;
        expect(label('ordering')).toBe('Order Management');
        expect(label('compliance')).toBe('Visitor Logs');
        // Two links: the group keeps its own name.
        expect(label('time')).toBe('Worklog');
    });

    it('keeps the group name once a second visible link is granted', () => {
        const entries = buildCustomNavEntries({ order_guide: 'read', checklists: 'read' } as any);
        expect(entries.find((e) => e.id === 'ordering')?.label).toBe('Workflow');
    });
});
