import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Deactivating an employee has to revoke access, not just write a row.
 *
 * The soft delete set Employee.status = 'inactive' and stopped there. The auth
 * account survived, the session stayed valid, and `getAuthUser()` served the
 * person's cached metadata — so every protected route kept accepting them until
 * their token happened to expire. Only /api/auth/login refused them, which is
 * the one door somebody already inside does not need.
 *
 * Three things now have to hold, and each is pinned below:
 *   1. getAuthUser refuses a caller whose cached status says inactive.
 *   2. It refuses on the cache-miss path too, reading the row directly.
 *   3. The status it caches comes from the Employee row — a manager's User row
 *      does not carry one, and a manager is exactly who this used to let in.
 */

type Row = { data: unknown; error?: { message: string } | null };

let authUserRecord: any = null;
let tables: Record<string, Row> = {};
let updatedMetadata: Record<string, unknown> | null = null;

const makeQuery = (table: string) => {
    const q: any = {
        select: () => q,
        eq: () => q,
        maybeSingle: () => Promise.resolve(tables[table] ?? { data: null, error: null }),
        single: () => Promise.resolve(tables[table] ?? { data: null, error: null }),
    };
    return q;
};

vi.mock('@/lib/supabase/server', () => ({
    createClient: async () => ({
        from: makeQuery,
        auth: {
            getUser: async () => ({ data: { user: authUserRecord }, error: null }),
            updateUser: async () => ({ data: null, error: null }),
        },
    }),
}));

vi.mock('@/lib/supabase/admin', () => ({
    createAdminClient: () => ({
        from: makeQuery,
        auth: {
            admin: {
                getUserById: async () => ({ data: { user: { user_metadata: {} } }, error: null }),
                updateUserById: async (_id: string, attrs: any) => {
                    updatedMetadata = attrs.user_metadata ?? null;
                    return { data: null, error: null };
                },
            },
        },
    }),
}));

/** Not under test here, and it reaches for cookies. */
vi.mock('@/lib/impersonation', () => ({ getImpersonationSession: async () => null }));

vi.mock('next/cache', () => ({ unstable_cache: (fn: any) => fn }));

import { getAuthUser, syncUserMetadata } from '@/lib/auth';

const signedInAs = (metadata: Record<string, unknown>) => ({
    id: 'u-mgr',
    email: 'manager@example.com',
    user_metadata: metadata,
});

const ACTIVE_META = {
    role: 'manager',
    business_id: 'biz-1',
    employee_id: 'BVL0002',
    first_name: 'Sam',
    last_name: 'Doe',
    status: 'active',
    // A manager may hold add-on custom roles (migration 038), so a cached blob
    // is only served once it carries the role claims — see claimsHaveRoles().
    // This is the shape every writer caches now: no add-ons held.
    custom_role_id: null,
    custom_role_ids: [],
    role_name: null,
    role_names: [],
    role_slug: null,
    permissions: null,
};

beforeEach(() => {
    tables = {};
    updatedMetadata = null;
    authUserRecord = signedInAs(ACTIVE_META);
});

describe('getAuthUser — a deactivated person must not be served', () => {
    it('admits an active manager', async () => {
        const user = await getAuthUser();

        expect(user?.role).toBe('manager');
    });

    it('REFUSES a manager whose cached status says inactive', async () => {
        // This is the case that was open: they were already signed in, so login
        // never saw them again, and every API route accepted their token.
        authUserRecord = signedInAs({ ...ACTIVE_META, status: 'inactive' });

        expect(await getAuthUser()).toBeNull();
    });

    it('REFUSES on the cache-miss path, reading the employee row directly', async () => {
        // No cached role/business_id, so the metadata short-circuit is skipped
        // and the row is the authority.
        authUserRecord = signedInAs({});
        tables.Employee = {
            data: {
                employee_id: 'BVL0002', business_id: 'biz-1',
                first_name: 'Sam', last_name: 'Doe', status: 'inactive',
            },
            error: null,
        };
        tables.User = { data: { role: 'manager', business_id: 'biz-1', first_name: 'Sam', last_name: 'Doe' }, error: null };

        expect(await getAuthUser()).toBeNull();
    });

    it('still admits an active employee on the cache-miss path', async () => {
        authUserRecord = signedInAs({});
        tables.Employee = {
            data: {
                employee_id: 'BVL0003', business_id: 'biz-1',
                first_name: 'Mia', last_name: 'Nguyen', status: 'active',
            },
            error: null,
        };
        tables.User = { data: null, error: null };

        const user = await getAuthUser();

        expect(user?.role).toBe('employee');
        expect(user?.employee_id).toBe('BVL0003');
    });

    it('treats an absent status as active, so nobody is locked out by a missing value', async () => {
        authUserRecord = signedInAs({ role: 'owner', business_id: 'biz-1', employee_id: 'none' });

        expect(await getAuthUser()).not.toBeNull();
    });
});

describe('syncUserMetadata — what deactivation calls to flip the cache', () => {
    it("caches a manager's status from the EMPLOYEE row, which is what deactivation writes", async () => {
        // A manager has a User row and an Employee row. The User row carries no
        // status, so reading only that one is how they stayed admitted.
        tables.User = { data: { role: 'manager', business_id: 'biz-1', first_name: 'Sam', last_name: 'Doe' }, error: null };
        tables.Employee = {
            data: {
                employee_id: 'BVL0002', business_id: 'biz-1',
                first_name: 'Sam', last_name: 'Doe', status: 'inactive',
            },
            error: null,
        };

        expect(await syncUserMetadata('u-mgr')).toBe(true);
        expect(updatedMetadata).toMatchObject({ role: 'manager', status: 'inactive' });
    });

    it('caches an active status for someone still employed', async () => {
        tables.User = { data: null, error: null };
        tables.Employee = {
            data: {
                employee_id: 'BVL0003', business_id: 'biz-1',
                first_name: 'Mia', last_name: 'Nguyen', status: 'active',
            },
            error: null,
        };

        expect(await syncUserMetadata('u-emp')).toBe(true);
        expect(updatedMetadata).toMatchObject({ role: 'employee', status: 'active' });
    });
});
