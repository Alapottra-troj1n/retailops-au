import { describe, it, expect } from 'vitest';
import { reclaimOrphanAuthUser } from '@/lib/supabase/reclaim-auth-user';

/**
 * An auth account with no User row and no Employee row is the debris of a
 * registration or invitation that failed half-way. It cannot sign in, but it
 * holds its email hostage: createUser() refuses the address, and the invite
 * route used to attach a new Employee row to it — stale `owner` claim and all.
 */

const ORPHAN = { id: 'auth-orphan', email: 'someone@example.com', created_at: '2026-08-01T00:00:00Z' };

function fakeAdmin(opts: {
    users: any[];
    userRow?: any;
    employeeRow?: any;
    deleteError?: { message: string };
}) {
    const deleted: string[] = [];
    const client = {
        deleted,
        from: (table: string) => {
            const row = table === 'User' ? opts.userRow ?? null
                : table === 'Employee' ? opts.employeeRow ?? null
                    : null;
            const q: any = {
                select: () => q,
                eq: () => q,
                maybeSingle: async () => ({ data: row, error: null }),
            };
            return q;
        },
        auth: {
            admin: {
                listUsers: async () => ({ data: { users: opts.users }, error: null }),
                deleteUser: async (id: string) => {
                    deleted.push(id);
                    return { data: null, error: opts.deleteError ?? null };
                },
            },
        },
    };
    return client as any;
}

describe('reclaimOrphanAuthUser', () => {
    it("reports 'none' when no auth account holds the email", async () => {
        const admin = fakeAdmin({ users: [] });

        expect(await reclaimOrphanAuthUser(admin, 'someone@example.com')).toEqual({ status: 'none' });
        expect(admin.deleted).toEqual([]);
    });

    it('leaves an account with a User row alone and names its business', async () => {
        const admin = fakeAdmin({ users: [ORPHAN], userRow: { user_id: ORPHAN.id, business_id: 'biz-a' } });

        const result = await reclaimOrphanAuthUser(admin, 'someone@example.com');

        expect(result).toMatchObject({ status: 'linked', businessId: 'biz-a' });
        expect(admin.deleted).toEqual([]);
    });

    it('leaves an account with an Employee row alone', async () => {
        const admin = fakeAdmin({ users: [ORPHAN], employeeRow: { employee_id: 'BVL0001', business_id: 'biz-b' } });

        const result = await reclaimOrphanAuthUser(admin, 'someone@example.com');

        expect(result).toMatchObject({ status: 'linked', businessId: 'biz-b' });
        expect(admin.deleted).toEqual([]);
    });

    it('deletes an account with neither row so the email can be used again', async () => {
        const admin = fakeAdmin({ users: [ORPHAN] });

        const result = await reclaimOrphanAuthUser(admin, 'someone@example.com');

        expect(result).toEqual({ status: 'reclaimed', previousUserId: ORPHAN.id });
        expect(admin.deleted).toEqual([ORPHAN.id]);
    });

    it('matches the email case-insensitively', async () => {
        const admin = fakeAdmin({ users: [ORPHAN] });

        const result = await reclaimOrphanAuthUser(admin, 'Someone@Example.com');

        expect(result.status).toBe('reclaimed');
    });

    it("reports 'failed' with the reason when the orphan cannot be removed", async () => {
        const admin = fakeAdmin({ users: [ORPHAN], deleteError: { message: 'still referenced' } });

        const result = await reclaimOrphanAuthUser(admin, 'someone@example.com');

        expect(result).toMatchObject({ status: 'failed', message: 'still referenced' });
    });
});
