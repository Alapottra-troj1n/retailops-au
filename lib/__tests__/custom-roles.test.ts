import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

/**
 * Tests for owner-defined custom roles (migration 027).
 *
 * What is being pinned here, in order of how badly it fails if it breaks:
 *
 *   1. NO REGRESSION FOR BUILT-IN ROLES. requirePermission() takes the same
 *      allow-list requireRole() takes, and for any non-custom role it must defer
 *      to exactly that list and nothing else. If this drifts, converting a route
 *      silently changes who can reach it.
 *   2. REVOKING ACTUALLY REVOKES. getAuthUser() serves the permission matrix out
 *      of cached auth metadata, so editing a role's matrix has to re-sync EVERY
 *      user holding it. A revoke that leaves the old matrix in the cache is the
 *      worst failure this feature can have.
 *   3. FAIL CLOSED. An unmapped path, a missing matrix, a deleted role and an
 *      ownerOnly module must all deny — never fall through to a default-open.
 *   4. NO SELF-ESCALATION. `settings` (which contains the Roles screen) and
 *      `audit` are ownerOnly and must be unreachable even if a matrix somehow
 *      carries a level for them.
 */

type Result = { data?: unknown; error?: { message: string } | null };
type Op = { table: string; op: string; payload?: any; filters: Array<[string, unknown]> };
type AuthUser = {
    user_id: string;
    role: string;
    business_id: string;
    employee_id?: string;
    permissions?: Record<string, string>;
};

let ops: Op[] = [];
let tables: Record<string, Result> = {};
let tablesByOp: Record<string, Partial<Record<string, Result>>> = {};
/**
 * Results consumed in order for repeated same-table/same-op reads.
 *
 * The routes read CustomRole twice on a PUT — once to load the row, once to
 * look for a name clash on a DIFFERENT row (`.neq('role_id', id)`). The recorder
 * ignores filters, so without a queue the clash check sees the role itself and
 * every update 409s.
 */
let tablesSeq: Record<string, Partial<Record<string, Result[]>>> = {};
let authUser: AuthUser | null;

/** user_ids passed to syncUserMetadata, so the cache-invalidation path is observable. */
let syncedUsers: string[] = [];

function makeQuery(table: string, result: Result) {
    const filters: Array<[string, unknown]> = [];
    let op = 'select';
    let payload: any;
    const record = () => { ops.push({ table, op, payload, filters }); };
    const resultFor = () => {
        const queue = tablesSeq[table]?.[op];
        if (queue && queue.length) return queue.shift()!;
        return tablesByOp[table]?.[op] ?? result;
    };

    const q: Record<string, unknown> = {
        select: () => q,
        insert: (p: any) => { op = 'insert'; payload = p; return q; },
        update: (p: any) => { op = 'update'; payload = p; return q; },
        upsert: (p: any) => { op = 'upsert'; payload = p; return q; },
        delete: () => { op = 'delete'; return q; },
        eq: (c: string, v: unknown) => { filters.push([c, v]); return q; },
        neq: (c: string, v: unknown) => { filters.push([`neq:${c}`, v]); return q; },
        not: (c: string, o: string, v: unknown) => { filters.push([`not:${c}:${o}`, v]); return q; },
        ilike: (c: string, v: unknown) => { filters.push([`ilike:${c}`, v]); return q; },
        in: (c: string, v: unknown[]) => { filters.push([`in:${c}`, v]); return q; },
        or: () => q,
        limit: () => q,
        order: () => q,
        single: () => { record(); return Promise.resolve(resultFor()); },
        maybeSingle: () => { record(); return Promise.resolve(resultFor()); },
        then: (res: (v: Result) => unknown, rej: (e: unknown) => unknown) => {
            record();
            return Promise.resolve(resultFor()).then(res, rej);
        },
    };
    return q;
}

const fromTable = (t: string) => makeQuery(t, tables[t] ?? { data: [], error: null });

vi.mock('@/lib/supabase/server', () => ({
    createClient: async () => ({
        from: fromTable,
        auth: { getUser: async () => ({ data: { user: null }, error: null }) },
    }),
}));

vi.mock('@/lib/supabase/admin', () => ({
    createAdminClient: () => ({
        from: fromTable,
        auth: { admin: { updateUserById: async () => ({ data: null, error: null }) } },
    }),
}));

vi.mock('@/lib/auth', () => ({
    requireRole: async (...roles: string[]) =>
        authUser && roles.includes(authUser.role) ? authUser : null,
    getAuthUser: async () => authUser,
    // The real one loops syncUserMetadata over every holder; the route only
    // needs to be observed calling it and reacting to the counts.
    syncUsersWithCustomRole: async (roleId: string) => {
        const holders = ((tables.User?.data as any[]) ?? []).filter(
            (u) => u.custom_role_id === roleId
        );
        holders.forEach((h) => syncedUsers.push(h.user_id));
        return { total: holders.length, synced: holders.length, failed: 0 };
    },
}));

vi.mock('@/lib/audit', () => ({ logAudit: async () => {} }));

vi.mock('@/lib/impersonation', () => ({
    getAuditChangedBy: async (id: string) => id,
    assertNotImpersonating: async () => null,
}));

import {
    hasAccess,
    grantedModules,
    normalisePermissions,
    moduleForPath,
    matchedPathFor,
    moduleForApiPath,
    requirePermission,
    GRANTABLE_MODULES,
    MODULES,
    slugify,
    isValidSlug,
    slugPathFor,
    resolveSlugPath,
    moduleSuffix,
    RESERVED_SLUGS,
    MODULE_KEYS,
    MODULE_GROUPS,
    MODULES_BY_GROUP,
    ACCESS_LEVEL_LABELS,
    type PermissionMap,
} from '@/lib/permissions';
import { GET as LIST_ROLES, POST as CREATE_ROLE } from '@/app/api/roles/route';
import { PUT as UPDATE_ROLE, DELETE as DELETE_ROLE } from '@/app/api/roles/[id]/route';

const OWNER: AuthUser = { user_id: 'u-owner', role: 'owner', business_id: 'biz-1' };
const MANAGER: AuthUser = { user_id: 'u-mgr', role: 'manager', business_id: 'biz-1' };

const customUser = (permissions: Record<string, string>): AuthUser => ({
    user_id: 'u-chef',
    role: 'custom',
    business_id: 'biz-1',
    permissions,
});

async function call(
    handler: (r: NextRequest, ctx?: any) => Promise<Response>,
    body: unknown,
    id?: string
) {
    const req = {
        json: async () => body,
        url: 'http://localhost/api',
        headers: new Headers(),
    } as unknown as NextRequest;
    const res = await handler(req, id ? { params: Promise.resolve({ id }) } : undefined);
    return { status: res.status, body: (await res.json()) as any };
}

const opFor = (table: string, op: string) => ops.find(o => o.table === table && o.op === op);

beforeEach(() => {
    ops = [];
    tables = {};
    tablesByOp = {};
    tablesSeq = {};
    syncedUsers = [];
    authUser = OWNER;
});

/** The row a PUT loads, followed by "no name clash on any other row". */
const ROLE_ROW = {
    role_id: 'role-1',
    name: 'Head Chef',
    business_id: 'biz-1',
    is_active: true,
    permissions: { roster: 'write' },
};

// ─────────────────────────── matrix evaluation ───────────────────────────

describe('hasAccess — each level satisfies the ones below it, everything else denies', () => {
    it('grants read, write and delete when the level is write', () => {
        const perms: PermissionMap = { roster: 'write' };
        expect(hasAccess(perms, 'roster', 'read')).toBe(true);
        expect(hasAccess(perms, 'roster', 'write')).toBe(true);
        expect(hasAccess(perms, 'roster', 'delete')).toBe(true);
    });

    it('grants read but NOT write when the level is read', () => {
        // The whole point of separate levels: a read grant must not let anyone edit.
        const perms: PermissionMap = { timesheets: 'read' };
        expect(hasAccess(perms, 'timesheets', 'read')).toBe(true);
        expect(hasAccess(perms, 'timesheets', 'write')).toBe(false);
        expect(hasAccess(perms, 'timesheets', 'delete')).toBe(false);
    });

    it('grants read and write but NEVER delete when the level is edit', () => {
        // THE reason the level exists. Someone trusted to add and correct
        // records is not thereby trusted to destroy them, and 'edit' clearing a
        // 'delete' need would make the level decorative.
        const perms: PermissionMap = { employees: 'edit' };
        expect(hasAccess(perms, 'employees', 'read')).toBe(true);
        expect(hasAccess(perms, 'employees', 'write')).toBe(true);
        expect(hasAccess(perms, 'employees', 'delete')).toBe(false);
    });

    it('orders the levels as a strict scale', () => {
        // Pins the ordering itself, so reordering ACCESS_LEVELS or editing
        // LEVEL_RANK cannot quietly make a lower level satisfy a higher need.
        const needs = ['read', 'write', 'delete'] as const;
        const reach: Record<string, number> = { none: 0, read: 1, edit: 2, write: 3 };
        for (const [level, expected] of Object.entries(reach)) {
            const perms = { roster: level } as PermissionMap;
            const granted = needs.filter((n) => hasAccess(perms, 'roster', n)).length;
            expect(`${level}:${granted}`).toBe(`${level}:${expected}`);
        }
    });

    it('denies an absent key, an explicit none, and a malformed matrix', () => {
        expect(hasAccess({}, 'payroll', 'read')).toBe(false);
        expect(hasAccess({ payroll: 'none' }, 'payroll', 'read')).toBe(false);
        expect(hasAccess(undefined, 'payroll', 'read')).toBe(false);
        expect(hasAccess(null, 'payroll', 'read')).toBe(false);
        expect(hasAccess('nonsense' as any, 'payroll', 'read')).toBe(false);
    });

    it('fails closed on a level it does not recognise', () => {
        // A row written by a newer version of the matrix than the code reading
        // it must deny, not fall through to a permissive default.
        expect(hasAccess({ roster: 'superuser' } as any, 'roster', 'read')).toBe(false);
        expect(hasAccess({ roster: 'admin' } as any, 'roster', 'delete')).toBe(false);
    });

    it('denies an ownerOnly module even when the matrix carries a level for it', () => {
        // Last line of defence behind the API's write-time validation: a
        // hand-edited row must not be able to grant the Roles screen, because a
        // role that can edit roles can grant itself anything.
        expect(hasAccess({ settings: 'write' }, 'settings', 'read')).toBe(false);
        expect(hasAccess({ audit: 'write' }, 'audit', 'read')).toBe(false);
    });

    it('lists only granted modules, and never an ownerOnly one', () => {
        const granted = grantedModules({ roster: 'write', timesheets: 'read', settings: 'write' });
        expect(granted).toEqual(['roster', 'timesheets']);
    });
});

// ─────────────────────── requirePermission behaviour ──────────────────────

describe('requirePermission — built-in roles are decided by the fallback list alone', () => {
    it('returns a manager unchanged when the fallback list includes manager', () => {
        // THE no-regression guarantee. Converting
        //   requireRole('owner','manager')  ->  requirePermission(mod, need, 'owner','manager')
        // must not change the answer for anyone who is not a custom role.
        authUser = MANAGER;
        return expect(requirePermission('payroll', 'write', 'owner', 'manager'))
            .resolves.toEqual(MANAGER);
    });

    it('denies a manager when the fallback list excludes them', async () => {
        authUser = MANAGER;
        expect(await requirePermission('payroll', 'read', 'owner')).toBeNull();
    });

    it('ignores the module entirely for a built-in role', async () => {
        // An owner has no matrix; the fallback list is the whole check.
        authUser = OWNER;
        expect(await requirePermission('payroll', 'write', 'owner')).toEqual(OWNER);
    });

    it('denies an unauthenticated caller', async () => {
        authUser = null;
        expect(await requirePermission('roster', 'read', 'owner', 'manager')).toBeNull();
    });
});

describe('requirePermission — custom roles are decided by the matrix alone', () => {
    it('grants a module the role holds at the required level', async () => {
        authUser = customUser({ roster: 'write' });
        expect(await requirePermission('roster', 'write', 'owner', 'manager')).toBe(authUser);
    });

    it('denies a module the role does not hold', async () => {
        authUser = customUser({ roster: 'write' });
        expect(await requirePermission('payroll', 'read', 'owner', 'manager')).toBeNull();
    });

    it('denies write when the role only holds read', async () => {
        authUser = customUser({ timesheets: 'read' });
        expect(await requirePermission('timesheets', 'read', 'owner', 'manager')).toBe(authUser);
        expect(await requirePermission('timesheets', 'write', 'owner', 'manager')).toBeNull();
    });

    it('lets an edit role through a mutating route but not a DELETE route', async () => {
        // The route-level half of the 'edit' contract: DELETE handlers ask for
        // 'delete', every other mutating handler asks for 'write'.
        authUser = customUser({ employees: 'edit' });
        expect(await requirePermission('employees', 'read', 'owner', 'manager')).toBe(authUser);
        expect(await requirePermission('employees', 'write', 'owner', 'manager')).toBe(authUser);
        expect(await requirePermission('employees', 'delete', 'owner', 'manager')).toBeNull();
    });

    it('still lets a built-in role delete — the new need is not a new gate for them', async () => {
        // 'delete' is a stricter need than 'write'; a manager on a DELETE route
        // whose fallback list includes them must be unaffected by the change.
        authUser = MANAGER;
        expect(await requirePermission('employees', 'delete', 'owner', 'manager')).toEqual(MANAGER);
    });

    it('denies everything when the matrix is missing entirely', async () => {
        // This is the state of a custom user whose role was deleted, or whose
        // metadata has not been synced yet. It must fail closed.
        authUser = { user_id: 'u-x', role: 'custom', business_id: 'biz-1' };
        expect(await requirePermission('roster', 'read', 'owner', 'manager')).toBeNull();
    });

    it('is NOT rescued by the fallback list', async () => {
        // A custom role passed to a route whose fallback list happens to be
        // permissive must still be gated by its matrix.
        authUser = customUser({});
        expect(
            await requirePermission('roster', 'read', 'owner', 'manager', 'supervisor', 'employee')
        ).toBeNull();
    });
});

// ───────────────────────────── path mapping ──────────────────────────────

describe('moduleForPath / moduleForApiPath — longest prefix, and unmapped denies', () => {
    it('resolves a nested page path to its module', () => {
        expect(moduleForPath('/manager/roster')).toBe('roster');
        expect(moduleForPath('/manager/roster/week/3')).toBe('roster');
        expect(moduleForPath('/owner/payroll')).toBe('payroll');
    });

    it('returns undefined for an unregistered path so the caller denies', () => {
        expect(moduleForPath('/manager/something-new')).toBeUndefined();
        expect(moduleForPath('/')).toBeUndefined();
    });

    it('does not let a prefix match a longer sibling segment', () => {
        // /owner/sales must not swallow /owner/salesforce.
        expect(moduleForPath('/owner/salesforce')).toBeUndefined();
    });

    it('resolves API paths too', () => {
        expect(moduleForApiPath('/api/rosters/abc-123')).toBe('roster');
        expect(moduleForApiPath('/api/payroll')).toBe('payroll');
        expect(moduleForApiPath('/api/nothing-here')).toBeUndefined();
    });
});

describe('matchedPathFor — the prefix the visitor actually used', () => {
    /**
     * The regression this exists for: middleware strips a module prefix off a
     * canonical URL before re-attaching the role slug. It used to strip
     * `primaryPathFor(mod)` — `paths[0]`, always the /manager one — so an
     * owner-prefixed deep link matched nothing, the remainder came out empty,
     * and the id was dropped. Every "Go to Orders" link from a shift carries a
     * category id, so a custom role landed on the orders dashboard instead.
     */
    it('returns the owner path for an owner-prefixed deep link', () => {
        expect(matchedPathFor('orders', '/owner/orders/abc-123')).toBe('/owner/orders');
        expect(matchedPathFor('orders', '/manager/orders/abc-123')).toBe('/manager/orders');
    });

    it('slices a deep link without losing the tail', () => {
        const pathname = '/owner/orders/abc-123';
        const matched = matchedPathFor('orders', pathname)!;
        expect(pathname.slice(matched.length)).toBe('/abc-123');
    });

    it('matches the module root itself', () => {
        expect(matchedPathFor('orders', '/owner/orders')).toBe('/owner/orders');
    });

    it('returns undefined when the path belongs to another module', () => {
        expect(matchedPathFor('orders', '/owner/order-guide')).toBeUndefined();
        expect(matchedPathFor('order_guide', '/owner/orders')).toBeUndefined();
    });

    it('respects the segment boundary, like moduleForPath', () => {
        expect(matchedPathFor('sales', '/owner/salesforce')).toBeUndefined();
    });
});

// ──────────────────────── payload normalisation ──────────────────────────

describe('normalisePermissions — reject rather than silently drop', () => {
    it('keeps valid grants and strips explicit none', () => {
        const r = normalisePermissions({ roster: 'write', leave: 'read', payroll: 'none' });
        expect(r.permissions).toEqual({ roster: 'write', leave: 'read' });
    });

    it('accepts and stores the edit level', () => {
        const r = normalisePermissions({ employees: 'edit' });
        expect(r.permissions).toEqual({ employees: 'edit' });
        expect(r.invalidLevels).toEqual([]);
    });

    it('reports unknown modules, forbidden modules and bad levels separately', () => {
        const r = normalisePermissions({
            not_a_module: 'read',
            settings: 'write',
            roster: 'admin',
        });
        expect(r.unknownModules).toEqual(['not_a_module']);
        expect(r.forbiddenModules).toEqual(['settings']);
        expect(r.invalidLevels).toEqual(['roster: admin']);
        expect(r.permissions).toEqual({});
    });

    it('returns an empty matrix for a non-object', () => {
        expect(normalisePermissions(null).permissions).toEqual({});
        expect(normalisePermissions(['roster']).permissions).toEqual({});
    });

    it('marks exactly settings and audit as ungrantable', () => {
        const ownerOnly = Object.keys(MODULES).filter((k) => (MODULES as any)[k].ownerOnly);
        expect(ownerOnly.sort()).toEqual(['audit', 'settings']);
        expect(GRANTABLE_MODULES).not.toContain('settings');
        expect(GRANTABLE_MODULES).not.toContain('audit');
    });
});

// ───────────────────────────── the Roles API ─────────────────────────────

describe('POST /api/roles', () => {
    beforeEach(() => {
        tablesByOp.CustomRole = {
            select: { data: null, error: null }, // no name clash
            insert: { data: { role_id: 'role-1', name: 'Head Chef' }, error: null },
        };
    });

    it('rejects a blank name', async () => {
        const res = await call(CREATE_ROLE, { name: '   ', permissions: { roster: 'write' } });
        expect(res.status).toBe(400);
    });

    it('rejects an unknown module key', async () => {
        const res = await call(CREATE_ROLE, {
            name: 'Head Chef',
            permissions: { teleportation: 'write' },
        });
        expect(res.status).toBe(400);
        expect(res.body.error).toContain('teleportation');
    });

    it('rejects an ownerOnly module', async () => {
        const res = await call(CREATE_ROLE, {
            name: 'Sneaky',
            permissions: { settings: 'write' },
        });
        expect(res.status).toBe(400);
        expect(res.body.error).toContain('settings');
    });

    it('rejects an illegal access level', async () => {
        const res = await call(CREATE_ROLE, {
            name: 'Head Chef',
            permissions: { roster: 'superuser' },
        });
        expect(res.status).toBe(400);
        expect(res.body.error).toContain('none, read or write');
    });

    it('stores a clean matrix scoped to the caller business', async () => {
        const res = await call(CREATE_ROLE, {
            name: '  Head Chef  ',
            description: 'Runs the kitchen',
            permissions: { roster: 'write', timesheets: 'read', payroll: 'none' },
        });

        expect(res.status).toBe(201);
        const insert = opFor('CustomRole', 'insert');
        expect(insert?.payload.name).toBe('Head Chef'); // trimmed
        expect(insert?.payload.business_id).toBe('biz-1');
        // 'none' is dropped: absent means none, so the stored blob is grants only.
        expect(insert?.payload.permissions).toEqual({ roster: 'write', timesheets: 'read' });
    });

    it('is owner-only', async () => {
        authUser = MANAGER;
        const res = await call(CREATE_ROLE, { name: 'Head Chef', permissions: { roster: 'read' } });
        expect(res.status).toBe(401);
    });

    it('refuses a duplicate name in the same business', async () => {
        tablesByOp.CustomRole = {
            select: { data: [{ role_id: 'existing', name: 'Head Chef', slug: 'head-chef' }], error: null },
        };
        const res = await call(CREATE_ROLE, { name: 'Head Chef', permissions: { roster: 'read' } });
        expect(res.status).toBe(409);
    });
});

describe('PUT /api/roles/[id] — editing a matrix must refresh every holder', () => {
    beforeEach(() => {
        // Read 1: the role being edited. Read 2: the name-clash check, which
        // excludes this row via .neq() and so finds nothing.
        tablesSeq.CustomRole = {
            select: [
                { data: ROLE_ROW, error: null },  // the role being edited
                { data: [], error: null },        // clash check: nothing else matches
            ],
        };
        tablesByOp.CustomRole = {
            update: { data: { role_id: 'role-1', name: 'Head Chef', permissions: {} }, error: null },
        };
        tables.User = {
            data: [
                { user_id: 'u-chef-1', custom_role_id: 'role-1' },
                { user_id: 'u-chef-2', custom_role_id: 'role-1' },
                { user_id: 'u-other', custom_role_id: 'role-2' },
            ],
            error: null,
        };
    });

    it('re-syncs the cached metadata of everyone holding the role', async () => {
        // Without this, revoking a module leaves the OLD matrix in every
        // holder's auth metadata and the revoke does nothing until they next
        // happen to have it rewritten.
        const res = await call(UPDATE_ROLE, { name: 'Head Chef', permissions: { leave: 'read' } }, 'role-1');

        expect(res.status).toBe(200);
        expect(syncedUsers.sort()).toEqual(['u-chef-1', 'u-chef-2']);
    });

    it('refuses a role belonging to another business', async () => {
        tablesSeq.CustomRole = {
            select: [{ data: { ...ROLE_ROW, business_id: 'biz-OTHER' }, error: null }],
        };
        const res = await call(UPDATE_ROLE, { name: 'X', permissions: { roster: 'read' } }, 'role-1');
        // 404 rather than 403, so role ids in other businesses cannot be probed.
        expect(res.status).toBe(404);
        expect(syncedUsers).toEqual([]);
    });

    it('refuses a rename that collides with another live role', async () => {
        tablesSeq.CustomRole = {
            select: [
                { data: ROLE_ROW, error: null },
                // a different role already holds that name/address
                { data: [{ role_id: 'role-2', name: 'Bookkeeper', slug: 'bookkeeper' }], error: null },
            ],
        };
        const res = await call(UPDATE_ROLE, { name: 'Bookkeeper', permissions: { roster: 'read' } }, 'role-1');
        expect(res.status).toBe(409);
        expect(opFor('CustomRole', 'update')).toBeUndefined();
    });

    it('still validates the matrix on update', async () => {
        const res = await call(UPDATE_ROLE, { name: 'Head Chef', permissions: { audit: 'read' } }, 'role-1');
        expect(res.status).toBe(400);
        expect(res.body.error).toContain('audit');
    });
});

describe('DELETE /api/roles/[id]', () => {
    it('refuses while staff are still assigned, and says how many', async () => {
        // Deleting out from under people would leave them signed in with a role
        // that resolves to nothing — no access and no explanation.
        tablesByOp.CustomRole = {
            select: { data: { role_id: 'role-1', name: 'Head Chef', business_id: 'biz-1', is_active: true }, error: null },
        };
        tables.User = {
            data: [{ user_id: 'u-chef-1', first_name: 'Ana', last_name: 'Silva' }],
            error: null,
        };

        const res = await call(DELETE_ROLE, {}, 'role-1');
        expect(res.status).toBe(409);
        expect(res.body.assigned_count).toBe(1);
        expect(opFor('CustomRole', 'update')).toBeUndefined();
    });

    it('soft-deletes rather than removing the row', async () => {
        // Hard deletion would strand the AuditLog rows that reference the role.
        tablesByOp.CustomRole = {
            select: { data: { role_id: 'role-1', name: 'Head Chef', business_id: 'biz-1', is_active: true }, error: null },
            update: { data: null, error: null },
        };
        tables.User = { data: [], error: null };

        const res = await call(DELETE_ROLE, {}, 'role-1');
        expect(res.status).toBe(200);
        expect(opFor('CustomRole', 'update')?.payload.is_active).toBe(false);
        expect(opFor('CustomRole', 'delete')).toBeUndefined();
    });
});

describe('GET /api/roles', () => {
    it('scopes to the caller business and counts holders per role', async () => {
        tablesByOp.CustomRole = {
            select: {
                data: [
                    { role_id: 'role-1', name: 'Head Chef', permissions: { roster: 'write', leave: 'read' } },
                    { role_id: 'role-2', name: 'Bookkeeper', permissions: {} },
                ],
                error: null,
            },
        };
        tables.User = {
            data: [
                { custom_role_id: 'role-1' },
                { custom_role_id: 'role-1' },
                { custom_role_id: 'role-2' },
            ],
            error: null,
        };

        const res = await call(LIST_ROLES as any, undefined);
        expect(res.status).toBe(200);
        expect(res.body.data[0]).toMatchObject({ name: 'Head Chef', assigned_count: 2, module_count: 2 });
        expect(res.body.data[1]).toMatchObject({ name: 'Bookkeeper', assigned_count: 1, module_count: 0 });

        const read = ops.find(o => o.table === 'CustomRole' && o.op === 'select');
        expect(read?.filters).toContainEqual(['business_id', 'biz-1']);
    });

    it('is owner-only', async () => {
        authUser = MANAGER;
        const res = await call(LIST_ROLES as any, undefined);
        expect(res.status).toBe(401);
    });
});

// ───────────────────────── vanity URLs (migration 028) ────────────────────

describe('slugify — the role name becomes the first URL segment', () => {
    it('lowercases and hyphenates a normal name', () => {
        expect(slugify('Business Developer')).toBe('business-developer');
        expect(slugify('Head Chef')).toBe('head-chef');
    });

    it('collapses runs of punctuation and trims the edges', () => {
        expect(slugify('  Front   of House!!  ')).toBe('front-of-house');
        expect(slugify('R&D / Ops')).toBe('r-d-ops');
    });

    it('strips accents rather than percent-encoding them', () => {
        // An encoded segment would make the address uglier than the /owner/
        // path this feature exists to replace.
        expect(slugify('Café Manager')).toBe('cafe-manager');
    });

    it('returns empty for a name with nothing usable, so the API can refuse it', () => {
        expect(slugify('!!!')).toBe('');
        expect(slugify('   ')).toBe('');
    });
});

describe('isValidSlug — what may become a top-level URL segment', () => {
    it('rejects every real top-level route', () => {
        // A role slugged "owner" would be shadowed by app/owner, so its pages
        // would silently resolve to the owner ones.
        for (const reserved of ['owner', 'manager', 'supervisor', 'employee', 'api', 'login']) {
            expect(RESERVED_SLUGS.has(reserved)).toBe(true);
            expect(isValidSlug(reserved)).toBe(false);
        }
    });

    it('rejects empty, numeric and malformed slugs', () => {
        expect(isValidSlug('')).toBe(false);
        expect(isValidSlug('123')).toBe(false);      // ambiguous with an id segment
        expect(isValidSlug('-leading')).toBe(false);
        expect(isValidSlug('Has Spaces')).toBe(false);
        expect(isValidSlug('UPPER')).toBe(false);
    });

    it('accepts an ordinary role slug', () => {
        expect(isValidSlug('business-developer')).toBe(true);
        expect(isValidSlug('head-chef')).toBe(true);
    });
});

describe('module suffixes are unique — two modules must not share a URL', () => {
    it('maps every module to a distinct suffix', () => {
        // resolveSlugPath reverses a URL by suffix, so a collision would send
        // one module's URL to another module's page.
        const suffixes = MODULE_KEYS.map(moduleSuffix);
        expect(new Set(suffixes).size).toBe(suffixes.length);
    });
});

describe('resolveSlugPath — reversing a vanity URL onto the real page', () => {
    it('maps a module URL to its canonical path', () => {
        expect(resolveSlugPath('business-developer', '/business-developer/sales')).toEqual({
            module: 'sales',
            canonicalPath: '/owner/sales',
        });
        expect(resolveSlugPath('head-chef', '/head-chef/roster')).toEqual({
            module: 'roster',
            canonicalPath: '/manager/roster',
        });
    });

    it('carries deeper segments across unchanged', () => {
        expect(resolveSlugPath('head-chef', '/head-chef/orders/abc-123')).toEqual({
            module: 'orders',
            canonicalPath: '/manager/orders/abc-123',
        });
    });

    it('handles a hyphenated module suffix', () => {
        expect(resolveSlugPath('head-chef', '/head-chef/visitor-log')).toEqual({
            module: 'visitor_log',
            canonicalPath: '/manager/visitor-log',
        });
    });

    it('returns null for another role slug, so the caller denies', () => {
        expect(resolveSlugPath('head-chef', '/business-developer/sales')).toBeNull();
    });

    it('returns null for an unknown module under the right slug', () => {
        expect(resolveSlugPath('head-chef', '/head-chef/nonsense')).toBeNull();
        expect(resolveSlugPath('head-chef', '/head-chef')).toBeNull();
    });

    it('does not match a slug that is merely a prefix of the path segment', () => {
        // /head-chefs must not resolve as the /head-chef role.
        expect(resolveSlugPath('head-chef', '/head-chefs/roster')).toBeNull();
    });

    it('round-trips with slugPathFor for every grantable module', () => {
        for (const mod of GRANTABLE_MODULES) {
            const url = slugPathFor('head-chef', mod);
            expect(resolveSlugPath('head-chef', url)).toEqual({
                module: mod,
                canonicalPath: MODULES[mod].paths[0],
            });
        }
    });
});

describe('POST /api/roles — slug generation and collisions', () => {
    beforeEach(() => {
        tablesByOp.CustomRole = {
            select: { data: [], error: null },
            insert: { data: { role_id: 'role-1', name: 'Business Developer' }, error: null },
        };
    });

    it('stores the derived slug alongside the name', async () => {
        const res = await call(CREATE_ROLE, {
            name: 'Business Developer',
            permissions: { sales: 'write' },
        });
        expect(res.status).toBe(201);
        expect(opFor('CustomRole', 'insert')?.payload.slug).toBe('business-developer');
    });

    it('refuses a name that collides with a real route', async () => {
        const res = await call(CREATE_ROLE, { name: 'Owner', permissions: { sales: 'read' } });
        expect(res.status).toBe(400);
        expect(res.body.error).toContain('reserved');
        expect(opFor('CustomRole', 'insert')).toBeUndefined();
    });

    it('refuses a name that reduces to nothing', async () => {
        const res = await call(CREATE_ROLE, { name: '!!!', permissions: { sales: 'read' } });
        expect(res.status).toBe(400);
        expect(opFor('CustomRole', 'insert')).toBeUndefined();
    });

    it('refuses two names that reduce to the same address', async () => {
        // "Head Chef" and "head chef" are different names but one URL.
        tablesByOp.CustomRole = {
            select: { data: [{ role_id: 'other', name: 'Head Chef', slug: 'head-chef' }], error: null },
        };
        const res = await call(CREATE_ROLE, { name: 'head  chef', permissions: { roster: 'read' } });
        expect(res.status).toBe(409);
        expect(res.body.error).toContain('/head-chef');
    });
});

// ─────────────────── login lands somewhere reachable ─────────────────────

describe('grantedModules drives the landing page — never /login', () => {
    /**
     * The real matrix from the "Business Develeoper" role that exposed this:
     * it grants sales/roster/etc but NOT `dashboard`. The login page used to
     * push /manager/dashboard and rely on a middleware bounce, so a successful
     * sign-in navigated to a forbidden page; when the bounce did not land, the
     * "Welcome back!" toast fired and the browser stayed on the login form.
     */
    const REAL_MATRIX: PermissionMap = {
        sales: 'write',
        roster: 'read',
        shifts: 'read',
        attendance: 'read',
        timesheets: 'read',
        visitor_log: 'read',
        availability: 'read',
    };

    it('picks a granted module even when `dashboard` is not granted', () => {
        expect(hasAccess(REAL_MATRIX, 'dashboard', 'read')).toBe(false);

        const [first] = grantedModules(REAL_MATRIX);
        expect(first).toBeDefined();
        expect(hasAccess(REAL_MATRIX, first, 'read')).toBe(true);
    });

    it('produces a landing URL that resolves back to a real page', () => {
        const [first] = grantedModules(REAL_MATRIX);
        const landing = slugPathFor('business-develeoper', first);

        // The destination must be reachable, or login appears to do nothing.
        const resolved = resolveSlugPath('business-develeoper', landing);
        expect(resolved).not.toBeNull();
        expect(resolved!.module).toBe(first);
        expect(hasAccess(REAL_MATRIX, resolved!.module, 'read')).toBe(true);
    });

    it('every granted module in the matrix yields a reachable URL', () => {
        for (const mod of grantedModules(REAL_MATRIX)) {
            const resolved = resolveSlugPath('business-develeoper', slugPathFor('business-develeoper', mod));
            expect(resolved?.module).toBe(mod);
        }
    });
});

// ───────────────── the permission matrix UI contract ──────────────────────

describe('module grouping covers every grantable module exactly once', () => {
    it('groups every grantable module', () => {
        // The matrix renders group by group. A module missing from
        // MODULES_BY_GROUP would silently vanish from the dialog — the owner
        // could never grant it and would have no way to tell why.
        const grouped = MODULE_GROUPS.flatMap((g) => MODULES_BY_GROUP[g.key]);
        const grantable = [...GRANTABLE_MODULES].sort();

        expect([...grouped].filter((m) => !MODULES[m].ownerOnly).sort()).toEqual(grantable);
    });

    it('never lists a module in two groups', () => {
        const grouped = MODULE_GROUPS.flatMap((g) => MODULES_BY_GROUP[g.key]);
        expect(new Set(grouped).size).toBe(grouped.length);
    });

    it('never groups an ownerOnly module', () => {
        // settings and audit must not appear in the dialog at all.
        const grouped = MODULE_GROUPS.flatMap((g) => MODULES_BY_GROUP[g.key]);
        expect(grouped.filter((m) => MODULES[m].ownerOnly)).toEqual([]);
    });

    it('has a group entry for every key used in MODULES_BY_GROUP', () => {
        const declared = MODULE_GROUPS.map((g) => g.key).sort();
        expect(Object.keys(MODULES_BY_GROUP).sort()).toEqual(declared);
    });
});

describe('access level labels', () => {
    it('calls write "Full access" while still storing write', () => {
        // The label changed; the stored value did not. Every CustomRole row and
        // ~77 requirePermission() call sites use 'write', so a rename would be a
        // migration and a breaking change for a different string in the DB.
        expect(ACCESS_LEVEL_LABELS.write).toBe('Full access');
        expect(ACCESS_LEVEL_LABELS.read).toBe('View only');
        expect(ACCESS_LEVEL_LABELS.none).toBe('No access');

        // The value the matrix stores is unchanged, and still means read+write.
        const perms: PermissionMap = { payroll: 'write' };
        expect(hasAccess(perms, 'payroll', 'read')).toBe(true);
        expect(hasAccess(perms, 'payroll', 'write')).toBe(true);
    });

    it('labels every level that can be stored', () => {
        for (const level of ['none', 'read', 'write'] as const) {
            expect(ACCESS_LEVEL_LABELS[level]).toBeTruthy();
        }
    });

    it('gives every module a non-empty description for the matrix', () => {
        // The description is the main thing an owner reads when choosing a
        // level, so a blank one is a real gap rather than cosmetic.
        for (const mod of MODULE_KEYS) {
            expect(MODULES[mod].description.length).toBeGreaterThan(10);
            expect(MODULES[mod].label.length).toBeGreaterThan(1);
        }
    });
});
