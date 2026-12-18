import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { NextRequest } from 'next/server';

/**
 * Tests for the account-creating routes: adding an employee, registering a
 * business, logging in, and public self-registration.
 *
 * Five defects are pinned here:
 *   1. POST /api/employees destructured dob, bank details, TFN, ABN and
 *      pay_cycle from the body, ran the TFN/ABN checksum over them, and then
 *      inserted hardcoded `null` for every one of them behind a "Skip for now"
 *      comment. The add-employee form collected data that was thrown away.
 *   2. The same route stored an employee created without a login as 'inactive'
 *      — the TERMINATED state — instead of 'invited'.
 *   3. POST /api/auth/login returned as soon as it found a User row, so a
 *      manager deactivated from the employee list kept signing in with full
 *      manager access. Soft delete only writes Employee.status.
 *   4. POST /api/auth/register checked the business ABN was 11 digits and
 *      nothing more, while employee ABNs have been checksummed since migration
 *      010.
 *   5. The same route accepted any string as `state`, which silently reduced
 *      the business to national-only public holidays.
 */

type Result = { data?: unknown; error?: { message: string } | null };
type Op = { table: string; op: string; payload?: any; filters: Array<[string, unknown]>; client?: 'session' | 'admin' };
type AuthUser = { user_id: string; role: string; business_id: string; employee_id?: string; permissions?: Record<string, string> };

let ops: Op[] = [];
let tables: Record<string, Result> = {};
/** Per-operation overrides, for routes that read and then write the SAME table. */
let tablesByOp: Record<string, Partial<Record<string, Result>>> = {};
let authUser: AuthUser | null;

/** Supabase Auth admin calls, captured rather than performed. */
let adminAuthCalls: Array<{ method: string; args: any[] }> = [];
let createUserResult: any = { data: { user: { id: 'auth-new' } }, error: null };
/** When set, createUser() throws instead of returning — a dropped connection. */
let createUserThrows: Error | null = null;
/** The auth accounts listUsers() reports — what reclaimOrphanAuthUser() sees. */
let listedAuthUsers: any[] = [];
/** inviteUserByEmail result for the invite route. */
let inviteResult: any = { data: { user: { id: 'auth-invited' } }, error: null };
/** signInWithPassword result for the login route. */
let signInResult: any = null;
/** Arguments the holiday sync was called with. */
let holidaySyncCalls: Array<[string, string]> = [];

function makeQuery(table: string, result: Result, client: 'session' | 'admin' = 'session') {
    const filters: Array<[string, unknown]> = [];
    let op = 'select';
    let payload: any;
    const record = () => { ops.push({ table, op, payload, filters, client }); };
    /** Resolved late, because `op` is only known once the chain ends. */
    const resultFor = () => tablesByOp[table]?.[op] ?? result;

    const q: Record<string, unknown> = {
        select: () => q,
        insert: (p: any) => { op = 'insert'; payload = p; return q; },
        update: (p: any) => { op = 'update'; payload = p; return q; },
        upsert: (p: any) => { op = 'upsert'; payload = p; return q; },
        delete: () => { op = 'delete'; return q; },
        eq: (c: string, v: unknown) => { filters.push([c, v]); return q; },
        in: (c: string, v: unknown[]) => { filters.push([`in:${c}`, v]); return q; },
        neq: (c: string, v: unknown) => { filters.push([`neq:${c}`, v]); return q; },
        ilike: (c: string, v: unknown) => { filters.push([`ilike:${c}`, v]); return q; },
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
const fromAdminTable = (t: string) => makeQuery(t, tables[t] ?? { data: [], error: null }, 'admin');

vi.mock('@/lib/supabase/server', () => ({
    createClient: async () => ({
        from: fromTable,
        auth: {
            signInWithPassword: async () => signInResult,
            getUser: async () => ({ data: { user: null }, error: null }),
            signOut: async () => ({ error: null }),
        },
    }),
}));

vi.mock('@/lib/supabase/admin', () => ({
    createAdminClient: () => ({
        from: fromAdminTable,
        auth: {
            admin: {
                createUser: async (...args: any[]) => {
                    adminAuthCalls.push({ method: 'createUser', args });
                    if (createUserThrows) throw createUserThrows;
                    return createUserResult;
                },
                listUsers: async () => ({ data: { users: listedAuthUsers }, error: null }),
                inviteUserByEmail: async (...args: any[]) => {
                    adminAuthCalls.push({ method: 'inviteUserByEmail', args });
                    return inviteResult;
                },
                deleteUser: async (...args: any[]) => {
                    adminAuthCalls.push({ method: 'deleteUser', args });
                    return { data: null, error: null };
                },
                updateUserById: async (...args: any[]) => {
                    adminAuthCalls.push({ method: 'updateUserById', args });
                    return { data: null, error: null };
                },
            },
        },
    }),
}));

vi.mock('@/lib/auth', () => ({
    requireRole: async (...roles: string[]) =>
        authUser && roles.includes(authUser.role) ? authUser : null,
    getAuthUser: async () => authUser,
    // The login route resolves the person's custom roles and re-syncs their
    // cached claims on every sign-in; neither is under test here.
    resolveUserRoleClaims: async () => ({
        custom_role_id: null, custom_role_ids: [], role_name: null,
        role_names: [], role_slug: null, permissions: null,
    }),
    syncUserMetadata: async () => true,
}));

vi.mock('@/lib/audit', () => ({ logAudit: async () => {} }));

vi.mock('@/lib/holiday-sync', () => ({
    syncBusinessHolidays: async (businessId: string, state: string) => {
        holidaySyncCalls.push([businessId, state]);
        return { synced: 5, problems: [] };
    },
}));

import { POST as CREATE_EMPLOYEE } from '@/app/api/employees/route';
import { POST as REGISTER } from '@/app/api/auth/register/route';
import { POST as LOGIN } from '@/app/api/auth/login/route';
import { POST as JOIN } from '@/app/api/employees/join/route';
import { POST as INVITE } from '@/app/api/employees/invite/route';
import { PASSWORD_MIN_LENGTH, PASSWORD_TOO_SHORT } from '@/lib/utils/password';
import { resetRateLimits, REGISTER_RULE } from '@/lib/rate-limit';

const OWNER: AuthUser = { user_id: 'u-owner', role: 'owner', business_id: 'biz-1' };

/** The ATO's documented examples — see lib/utils/tax-id.ts. */
const GOOD_TFN = '123456782';
const GOOD_ABN = '51824753556';

/** Meets the current rule. Derived, so raising the minimum cannot strand it. */
const GOOD_PASSWORD = 'x'.repeat(PASSWORD_MIN_LENGTH);
/** One character short of it, for the same reason. */
const SHORT_PASSWORD = 'x'.repeat(PASSWORD_MIN_LENGTH - 1);

async function call(handler: (r: NextRequest) => Promise<Response>, body: unknown) {
    const req = {
        json: async () => body,
        url: 'http://localhost/api',
        headers: new Headers(),
    } as unknown as NextRequest;
    const res = await handler(req);
    return { status: res.status, body: (await res.json()) as any };
}

const opFor = (table: string, op: string) => ops.find(o => o.table === table && o.op === op);

beforeEach(() => {
    ops = [];
    tables = {};
    tablesByOp = {};
    adminAuthCalls = [];
    holidaySyncCalls = [];
    authUser = OWNER;
    createUserResult = { data: { user: { id: 'auth-new' } }, error: null };
    createUserThrows = null;
    listedAuthUsers = [];
    inviteResult = { data: { user: { id: 'auth-invited' } }, error: null };
    signInResult = null;
});

// ───────────────────────────── add employee ─────────────────────────────

describe('POST /api/employees — the fields the form collects are the fields that get stored', () => {
    const validEmployee = (over: Record<string, unknown> = {}) => ({
        first_name: 'Mia',
        last_name: 'Nguyen',
        start_date: '2026-08-01',
        employee_id: 'BVL0007',
        ...over,
    });

    beforeEach(() => {
        tablesByOp.Employee = { insert: { data: { employee_id: 'BVL0007' }, error: null } };
        tables.LeaveType = { data: [], error: null };
    });

    it('stores date of birth, bank details, tax ids and pay cycle', async () => {
        // Every one of these was inserted as a hardcoded null behind "Skip for now".
        const res = await call(CREATE_EMPLOYEE, validEmployee({
            dob: '1996-04-11',
            bank_account_name: 'M Nguyen',
            bank_bsb: '062000',
            bank_account_number: '12345678',
            tfn: GOOD_TFN,
            abn: GOOD_ABN,
            pay_cycle: 'fortnightly',
        }));

        expect(res.status).toBe(201);
        expect(opFor('Employee', 'insert')!.payload).toMatchObject({
            dob: '1996-04-11',
            bank_account_name: 'M Nguyen',
            bank_bsb: '062000',
            bank_account_number: '12345678',
            tfn: GOOD_TFN,
            abn: GOOD_ABN,
            pay_cycle: 'fortnightly',
        });
    });

    it('stores the canonical digits-only form of a TFN typed with spaces', async () => {
        await call(CREATE_EMPLOYEE, validEmployee({ tfn: '123 456 782' }));

        expect(opFor('Employee', 'insert')!.payload.tfn).toBe(GOOD_TFN);
    });

    it('leaves uncollected fields null rather than inventing a value', async () => {
        await call(CREATE_EMPLOYEE, validEmployee());

        expect(opFor('Employee', 'insert')!.payload).toMatchObject({
            dob: null, bank_bsb: null, tfn: null, abn: null, pay_cycle: null,
        });
    });

    it('rejects a bad TFN before any account or record is created', async () => {
        const res = await call(CREATE_EMPLOYEE, validEmployee({
            tfn: '123456789', email: 'mia@example.com', password: GOOD_PASSWORD,
        }));

        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/TFN/);
        expect(adminAuthCalls).toHaveLength(0);
        expect(opFor('Employee', 'insert')).toBeUndefined();
    });

    it("marks an employee added WITHOUT a login as 'invited', not 'inactive'", async () => {
        // 'inactive' is the terminated state. It hides them from every roster and
        // swap query, blocks promotion, and makes resend-invite refuse them.
        await call(CREATE_EMPLOYEE, validEmployee());

        expect(opFor('Employee', 'insert')!.payload.status).toBe('invited');
    });

    it("marks an employee added WITH a login as 'active'", async () => {
        await call(CREATE_EMPLOYEE, validEmployee({ email: 'mia@example.com', password: GOOD_PASSWORD }));

        expect(opFor('Employee', 'insert')!.payload.status).toBe('active');
        expect(adminAuthCalls.map(c => c.method)).toContain('createUser');
    });

    it('rejects a password under the minimum without creating anything', async () => {
        const res = await call(CREATE_EMPLOYEE, validEmployee({ email: 'mia@example.com', password: SHORT_PASSWORD }));

        expect(res.status).toBe(400);
        expect(res.body.error).toBe(PASSWORD_TOO_SHORT);
        expect(adminAuthCalls).toHaveLength(0);
    });

    // ── 2026-11-20: a staff complaint about adding employees by hand ──

    it('stores the email trimmed and lower-case, so "Mia@" and "mia@" are one person', async () => {
        await call(CREATE_EMPLOYEE, validEmployee({ email: '  Mia@Example.COM ' }));
        expect(opFor('Employee', 'insert')!.payload.email).toBe('mia@example.com');
        const lookup = ops.find(o => o.table === 'Employee' && o.op === 'select' && o.filters.some(([c]) => c === 'ilike:email'));
        expect(lookup?.filters).toContainEqual(['ilike:email', 'mia@example.com']);
    });

    it('an email held by someone who LEFT says so and how to bring them back, before creating anything', async () => {
        tablesByOp.Employee = {
            ...tablesByOp.Employee,
            select: { data: [{ employee_id: 'BVL0003', business_id: 'biz-1', first_name: 'Mia', last_name: 'Old', status: 'inactive' }], error: null },
        };
        const res = await call(CREATE_EMPLOYEE, validEmployee({ email: 'mia@example.com', password: GOOD_PASSWORD }));

        expect(res.status).toBe(409);
        expect(res.body.error).toMatch(/Mia Old \(BVL0003\).*Inactive tab.*Active/);
        expect(adminAuthCalls).toHaveLength(0);
        expect(opFor('Employee', 'insert')).toBeUndefined();
    });

    it('an email used at ANOTHER business says so without naming anyone there', async () => {
        tablesByOp.Employee = {
            ...tablesByOp.Employee,
            select: { data: [{ employee_id: 'XYZ0001', business_id: 'biz-other', first_name: 'Secret', last_name: 'Person', status: 'active' }], error: null },
        };
        const res = await call(CREATE_EMPLOYEE, validEmployee({ email: 'mia@example.com' }));

        expect(res.status).toBe(409);
        expect(res.body.error).toMatch(/another business/);
        expect(res.body.error).not.toMatch(/Secret|XYZ0001/);
        expect(opFor('Employee', 'insert')).toBeUndefined();
    });

    it('a custom role with Staff access can add someone: the insert does not go through the RLS-bound session', async () => {
        // The Employee RLS policy only admits owners and managers, so this
        // insert used to fail with "row-level security" for a custom role.
        authUser = { user_id: 'u-custom', role: 'custom', business_id: 'biz-1', permissions: { employees: 'edit' } };
        const res = await call(CREATE_EMPLOYEE, validEmployee());

        expect(res.status).toBe(201);
        expect(opFor('Employee', 'insert')!.client).toBe('admin');
        expect(opFor('Employee', 'insert')!.payload.business_id).toBe('biz-1');
    });

    it('the owner still inserts through their own session, as before', async () => {
        await call(CREATE_EMPLOYEE, validEmployee());
        expect(opFor('Employee', 'insert')!.client).toBe('session');
    });
});

// ───────────────────────────── login ─────────────────────────────

describe('POST /api/auth/login — deactivation must actually revoke access', () => {
    // Deliberately BELOW the current minimum. Raising PASSWORD_MIN_LENGTH must
    // never lock out staff who already hold a shorter password — see the
    // dedicated case at the end of this block.
    const CREDS = { email: 'someone@example.com', password: SHORT_PASSWORD };

    beforeEach(() => {
        signInResult = {
            data: {
                user: {
                    id: 'u-mgr',
                    email: CREDS.email,
                    email_confirmed_at: '2026-01-01T00:00:00Z',
                    user_metadata: { role: 'manager' },
                },
                session: { access_token: 't' },
            },
            error: null,
        };
    });

    it('blocks a MANAGER whose employee record was deactivated', async () => {
        // The soft delete only writes Employee.status — the User row and the auth
        // account both survive, so checking the User table alone let them back in.
        tables.User = { data: { user_id: 'u-mgr', role: 'manager', business_id: 'biz-1' }, error: null };
        tables.Employee = { data: { status: 'inactive' }, error: null };

        const res = await call(LOGIN, CREDS);

        expect(res.status).toBe(403);
        expect(res.body.error).toMatch(/inactive/i);
    });

    it('lets an ACTIVE manager in', async () => {
        tables.User = { data: { user_id: 'u-mgr', role: 'manager', business_id: 'biz-1' }, error: null };
        tables.Employee = { data: { status: 'active' }, error: null };

        const res = await call(LOGIN, CREDS);

        expect(res.status).toBe(200);
        expect(res.body.data.user.role).toBe('manager');
        // The employee record IS consulted — it is just not a reason to refuse.
        expect(ops.map(o => `${o.table}:${o.op}`)).toContain('Employee:select');
    });

    it('lets an OWNER in, who has no employee record at all', async () => {
        tables.User = { data: { user_id: 'u-owner', role: 'owner', business_id: 'biz-1' }, error: null };
        tables.Employee = { data: null, error: null };

        const res = await call(LOGIN, CREDS);

        expect(res.status).toBe(200);
        expect(res.body.data.redirect).toBe('/owner/dashboard');
    });

    it('still blocks a deactivated plain employee', async () => {
        tables.User = { data: null, error: { message: 'no rows' } };
        tables.Employee = { data: { employee_id: 'BVL0002', status: 'inactive', business_id: 'biz-1' }, error: null };

        const res = await call(LOGIN, CREDS);

        expect(res.status).toBe(403);
    });

    it('lets an existing user in with a password BELOW the current minimum', async () => {
        // The whole safety guarantee behind raising PASSWORD_MIN_LENGTH from 6 to 8.
        // Supabase lets an existing user sign in with a password that no longer
        // meets the requirements: auth-js attaches `data.weakPassword` as an
        // advisory and leaves `error` null. This route turns any `error` into a
        // 401 "Invalid email or password", so if a length check ever appeared on
        // this path, every employee holding an older password would be told
        // their credentials were wrong.
        tables.User = { data: { user_id: 'u-mgr', role: 'manager', business_id: 'biz-1' }, error: null };
        tables.Employee = { data: { status: 'active' }, error: null };
        signInResult.data.weakPassword = {
            message: 'Password is too short',
            reasons: ['length'],
        };

        const res = await call(LOGIN, { ...CREDS, password: 'abc' });

        expect(res.status).toBe(200);
        expect(res.body.data.user.role).toBe('manager');
    });

    it('does not reveal which half of the credentials was wrong', async () => {
        signInResult = { data: { user: null }, error: { message: 'Password is incorrect for user@x' } };

        const res = await call(LOGIN, CREDS);

        expect(res.status).toBe(401);
        expect(res.body.error).toBe('Invalid email or password');
    });
});

// ───────────────────────────── register a business ─────────────────────────────

describe('POST /api/auth/register — the business ABN and state are validated', () => {
    const registration = (over: Record<string, unknown> = {}) => ({
        email: 'owner@example.com',
        password: GOOD_PASSWORD,
        first_name: 'Sam',
        last_name: 'Doe',
        business_name: 'The Corner Pub',
        abn: GOOD_ABN,
        state: 'NSW',
        ...over,
    });

    beforeEach(() => {
        tablesByOp.Business = { insert: { data: { business_id: 'biz-new' }, error: null } };
        tablesByOp.User = { insert: { data: { user_id: 'auth-new' }, error: null } };
    });

    it('creates the business for a valid registration', async () => {
        const res = await call(REGISTER, registration());

        expect(res.status).toBe(201);
        expect(opFor('Business', 'insert')!.payload).toMatchObject({ abn: GOOD_ABN, state: 'NSW' });
    });

    it('rejects an ABN that is 11 digits but fails the checksum', async () => {
        // The old check was /^\d{11}$/, which this passes.
        const res = await call(REGISTER, registration({ abn: '51824753557' }));

        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/ABN/);
        expect(opFor('Business', 'insert')).toBeUndefined();
    });

    it('accepts the spaced format people copy from ABN Lookup, and stores it digits-only', async () => {
        await call(REGISTER, registration({ abn: '51 824 753 556' }));

        expect(opFor('Business', 'insert')!.payload.abn).toBe(GOOD_ABN);
    });

    it('rejects a state that is not an Australian state or territory', async () => {
        // 'Sydney' would have become the county filter AU-SYDNEY, matching nothing,
        // leaving the business on national holidays only — silently, and forever.
        const res = await call(REGISTER, registration({ state: 'Sydney' }));

        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/State must be one of/);
        expect(opFor('Business', 'insert')).toBeUndefined();
    });

    it('canonicalises the state before storing it and syncing holidays', async () => {
        await call(REGISTER, registration({ state: ' vic ' }));

        expect(opFor('Business', 'insert')!.payload.state).toBe('VIC');
        expect(holidaySyncCalls).toEqual([['biz-new', 'VIC']]);
    });

    it('still rejects a short password', async () => {
        const res = await call(REGISTER, registration({ password: 'abc' }));

        expect(res.status).toBe(400);
        expect(opFor('Business', 'insert')).toBeUndefined();
    });

    it("stores the state's timezone, so the business does not run on Sydney time", async () => {
        // Left NULL, every business resolved to the Australia/Sydney fallback —
        // a Perth business 2–3 hours out on every shift and clock-in.
        await call(REGISTER, registration({ state: 'wa' }));

        expect(opFor('Business', 'insert')!.payload).toMatchObject({ state: 'WA', timezone: 'Australia/Perth' });
    });

    it('stores Australia/Sydney explicitly for an NSW business rather than leaving it to the fallback', async () => {
        await call(REGISTER, registration());

        expect(opFor('Business', 'insert')!.payload.timezone).toBe('Australia/Sydney');
    });
});

describe('POST /api/auth/register — the hourly attempt limit', () => {
    const registration = (over: Record<string, unknown> = {}) => ({
        email: 'owner@example.com',
        password: GOOD_PASSWORD,
        first_name: 'Sam',
        last_name: 'Doe',
        business_name: 'The Corner Pub',
        abn: GOOD_ABN,
        state: 'NSW',
        ...over,
    });

    const previous = process.env.ENABLE_RATE_LIMIT;

    beforeEach(() => {
        tablesByOp.Business = { insert: { data: { business_id: 'biz-new' }, error: null } };
        tablesByOp.User = { insert: { data: { user_id: 'auth-new' }, error: null } };
        process.env.ENABLE_RATE_LIMIT = 'true';
        resetRateLimits();
    });

    afterEach(() => {
        if (previous === undefined) delete process.env.ENABLE_RATE_LIMIT;
        else process.env.ENABLE_RATE_LIMIT = previous;
        resetRateLimits();
    });

    it('does not spend an attempt on a typo, so mistakes cannot lock an owner out', async () => {
        // The limit ran before validation: five typos — a short password, an
        // ABN failing its checksum — and the owner was refused for an hour.
        const typos = [
            { password: SHORT_PASSWORD },
            { abn: '51824753557' },
            { state: 'Sydney' },
            { first_name: '' },
            { abn: '51824753557' },
            { password: SHORT_PASSWORD },
        ];
        for (const typo of typos) {
            const res = await call(REGISTER, registration(typo));
            expect(res.status).toBe(400);
        }

        const res = await call(REGISTER, registration());
        expect(res.status).toBe(201);
    });

    it('the reported flow: a wrong ABN first, then the corrected one, creates the business', async () => {
        // An owner typed a wrong ABN, was told so on the last step, fixed it and
        // pressed Create Account again. The wrong ABN must leave nothing behind
        // that blocks the retry.
        const wrong = await call(REGISTER, registration({ abn: '51 824 753 557' }));
        expect(wrong.status).toBe(400);
        expect(wrong.body.error).toMatch(/ABN checksum failed/);
        expect(ops.filter(o => o.op !== 'select')).toEqual([]);
        expect(adminAuthCalls).toEqual([]);

        const fixed = await call(REGISTER, registration({ abn: '51 824 753 556' }));
        expect(fixed.status).toBe(201);
        expect(fixed.body.data.business).toMatchObject({ business_id: 'biz-new' });
        expect(adminAuthCalls.map(c => c.method)).toEqual(['createUser']);
    });

    it('still limits attempts that reach the auth provider and the database', async () => {
        for (let i = 0; i < REGISTER_RULE.limit; i++) {
            expect((await call(REGISTER, registration())).status).toBe(201);
        }

        const blocked = await call(REGISTER, registration());
        expect(blocked.status).toBe(429);
        expect(blocked.body.error).toMatch(/Too many attempts/);
    });
});

// ───────────────────────── public self-registration ─────────────────────────

describe('POST /api/employees/join — the code identifies the business', () => {
    const joinBody = (over: Record<string, unknown> = {}) => ({
        email: 'new@example.com',
        password: GOOD_PASSWORD,
        first_name: 'Alex',
        last_name: 'Kim',
        join_code: 'PUB7KMQX24',
        ...over,
    });

    beforeEach(() => {
        // Deliberately unset: the per-business code must work without the old
        // deployment-wide secret, which is what forced this route to refuse to
        // run at all once a second business existed.
        delete process.env.EMPLOYEE_JOIN_CODE;

        tables.Business = {
            data: {
                business_id: 'biz-1',
                business_name: 'The Corner Pub',
                join_code_expires_at: '2099-01-01T00:00:00Z',
            },
            error: null,
        };
        tablesByOp.Employee = {
            insert: { data: { employee_id: 'PUB0001', business_id: 'biz-1' }, error: null },
        };
        tables.LeaveType = { data: [], error: null };
    });

    it('joins the business the code belongs to, with no shared secret configured', async () => {
        const res = await call(JOIN, joinBody());

        expect(res.status).toBe(200);
        expect(opFor('Employee', 'insert')!.payload.business_id).toBe('biz-1');
    });

    it('refuses a code no business holds', async () => {
        tables.Business = { data: null, error: null };

        const res = await call(JOIN, joinBody({ join_code: 'WRONGCODE1' }));

        expect(res.status).toBe(403);
        expect(adminAuthCalls).toHaveLength(0);
    });

    it('refuses an EXPIRED code, and says so', async () => {
        tables.Business = {
            data: {
                business_id: 'biz-1',
                business_name: 'The Corner Pub',
                join_code_expires_at: '2020-01-01T00:00:00Z',
            },
            error: null,
        };

        const res = await call(JOIN, joinBody());

        expect(res.status).toBe(403);
        expect(res.body.error).toMatch(/expired/i);
        expect(adminAuthCalls).toHaveLength(0);
    });

    it('refuses a blank code without reaching the database', async () => {
        const res = await call(JOIN, joinBody({ join_code: '   ' }));

        expect(res.status).toBe(403);
        expect(adminAuthCalls).toHaveLength(0);
    });

    it('rejects a short password before reaching the auth provider', async () => {
        const res = await call(JOIN, joinBody({ password: 'abc' }));

        expect(res.status).toBe(400);
        expect(res.body.error).toBe(PASSWORD_TOO_SHORT);
        expect(adminAuthCalls).toHaveLength(0);
    });

    it('rejects a bad TFN before creating an account', async () => {
        const res = await call(JOIN, joinBody({ tfn: '123456789' }));

        expect(res.status).toBe(400);
        expect(adminAuthCalls).toHaveLength(0);
    });

    it('writes NULL, not empty string, for details the joiner did not provide', async () => {
        // Migration 012 counts unfilled payroll fields with IS NULL; '' reads
        // there as "already collected".
        await call(JOIN, joinBody());

        expect(opFor('Employee', 'insert')!.payload).toMatchObject({
            bank_bsb: null, bank_account_number: null, tfn: null, abn: null,
        });
    });
});

// ──────────── the debris of a failed registration or invitation ────────────
//
// Every account-creating route makes the auth user FIRST and the profile rows
// after. When a later step failed — or the request died — the auth account was
// left behind with no User row and no Employee row. Nobody could sign in with
// it, but it held the email hostage: registering again failed, and inviting
// the address as an employee attached the new Employee row to the stale
// account, `role: 'owner'` claim and all, via a magic link instead of an
// invitation.

describe('POST /api/auth/register — debris of a failed attempt does not block the retry', () => {
    const registration = (over: Record<string, unknown> = {}) => ({
        email: 'owner@example.com',
        password: GOOD_PASSWORD,
        first_name: 'Sam',
        last_name: 'Doe',
        business_name: 'The Corner Pub',
        abn: GOOD_ABN,
        state: 'NSW',
        ...over,
    });

    const ORPHAN = { id: 'auth-orphan', email: 'owner@example.com', created_at: '2026-08-01T00:00:00Z' };

    beforeEach(() => {
        tablesByOp.Business = { insert: { data: { business_id: 'biz-new' }, error: null } };
        tablesByOp.User = { insert: { data: { user_id: 'auth-new' }, error: null } };
    });

    it('removes an auth account that has no User or Employee row, then registers normally', async () => {
        listedAuthUsers = [ORPHAN];

        const res = await call(REGISTER, registration());

        expect(res.status).toBe(201);
        expect(adminAuthCalls.map(c => c.method)).toEqual(['deleteUser', 'createUser']);
        expect(adminAuthCalls[0].args[0]).toBe('auth-orphan');
    });

    it('refuses an email whose account is in use, and leaves that account alone', async () => {
        listedAuthUsers = [ORPHAN];
        tables.User = { data: { user_id: 'auth-orphan', business_id: 'biz-other' }, error: null };

        const res = await call(REGISTER, registration());

        expect(res.status).toBe(409);
        expect(res.body.error).toMatch(/already exists/);
        expect(adminAuthCalls).toHaveLength(0);
        expect(opFor('Business', 'insert')).toBeUndefined();
    });

    it('removes a Business left under the ABN with no owner and no staff', async () => {
        // The ABN is UNIQUE, so until this row is gone every retry died at step 1
        // with "Failed to create business: duplicate key".
        tables.Business = { data: { business_id: 'biz-old' }, error: null };

        const res = await call(REGISTER, registration());

        expect(res.status).toBe(201);
        expect(opFor('Business', 'delete')?.filters).toEqual([['business_id', 'biz-old']]);
        expect(opFor('Business', 'insert')).toBeDefined();
    });

    it('refuses an ABN that belongs to a live business', async () => {
        tables.Business = { data: { business_id: 'biz-old' }, error: null };
        tables.User = { data: [{ user_id: 'u-1' }], error: null };

        const res = await call(REGISTER, registration());

        expect(res.status).toBe(409);
        expect(res.body.error).toMatch(/ABN/);
        expect(opFor('Business', 'delete')).toBeUndefined();
        expect(opFor('Business', 'insert')).toBeUndefined();
    });

    it('rolls back the Business when creating the auth account THROWS', async () => {
        // A thrown error skipped every rollback and left both rows behind.
        createUserThrows = new Error('socket hang up');

        const res = await call(REGISTER, registration());

        expect(res.status).toBe(500);
        expect(opFor('Business', 'delete')?.filters).toEqual([['business_id', 'biz-new']]);
    });

    it('rolls back the auth account AND the Business when the User row fails', async () => {
        tablesByOp.User = { insert: { data: null, error: { message: 'boom' } } };

        const res = await call(REGISTER, registration());

        expect(res.status).toBe(400);
        expect(adminAuthCalls.map(c => c.method)).toEqual(['createUser', 'deleteUser']);
        expect(adminAuthCalls[1].args[0]).toBe('auth-new');
        expect(opFor('Business', 'delete')?.filters).toEqual([['business_id', 'biz-new']]);
    });

    it('writes the business_id into the owner claims at creation', async () => {
        await call(REGISTER, registration());

        const create = adminAuthCalls.find(c => c.method === 'createUser')!;
        expect(create.args[0].app_metadata).toMatchObject({ role: 'owner', business_id: 'biz-new' });
    });
});

describe('POST /api/employees/invite — one email address, one account', () => {
    const invitation = (over: Record<string, unknown> = {}) => ({
        email: 'new@example.com',
        first_name: 'Mia',
        last_name: 'Nguyen',
        ...over,
    });

    beforeEach(() => {
        tables.Business = { data: { business_name: 'The Corner Pub' }, error: null };
        // null, not []: the route's "already an employee here?" lookup is a
        // truthiness check on maybeSingle().
        tables.Employee = { data: null, error: null };
        tablesByOp.Employee = { insert: { data: { employee_id: 'TCP0001' }, error: null } };
        tables.LeaveType = { data: [], error: null };
    });

    it('invites an orphaned address as a NEW account — an invitation, not a sign-in link', async () => {
        listedAuthUsers = [{ id: 'auth-orphan', email: 'new@example.com' }];

        const res = await call(INVITE, invitation());

        expect(res.status).toBe(200);
        expect(res.body.data.results[0]).toMatchObject({ success: true });
        expect(adminAuthCalls.map(c => c.method)).toEqual(['deleteUser', 'inviteUserByEmail']);
        expect(adminAuthCalls[0].args[0]).toBe('auth-orphan');
        expect(opFor('Employee', 'insert')!.payload).toMatchObject({ user_id: 'auth-invited', status: 'invited' });
    });

    it('refuses an address in use at another business, and does not touch that account', async () => {
        listedAuthUsers = [{ id: 'auth-old', email: 'new@example.com' }];
        tables.User = { data: { user_id: 'auth-old', business_id: 'biz-other' }, error: null };

        const res = await call(INVITE, invitation());

        expect(res.body.data.results[0].success).toBe(false);
        expect(res.body.data.results[0].error).toMatch(/another business/);
        expect(adminAuthCalls).toHaveLength(0);
        expect(opFor('Employee', 'insert')).toBeUndefined();
    });

    it('says so when the address already has an account in THIS business', async () => {
        listedAuthUsers = [{ id: 'auth-old', email: 'new@example.com' }];
        tables.User = { data: { user_id: 'auth-old', business_id: OWNER.business_id }, error: null };

        const res = await call(INVITE, invitation());

        expect(res.body.data.results[0].error).toMatch(/in your business/);
        expect(adminAuthCalls).toHaveLength(0);
    });

    it('refuses, rather than sending a sign-in link, when the provider reports the address taken', async () => {
        inviteResult = {
            data: { user: null },
            error: { status: 422, message: 'A user with this email address has already been registered' },
        };

        const res = await call(INVITE, invitation());

        expect(res.body.data.results[0].success).toBe(false);
        expect(res.body.data.results[0].error).toMatch(/already exists/);
        expect(opFor('Employee', 'insert')).toBeUndefined();
    });

    it('cleans up only the account it created when the Employee insert fails', async () => {
        tablesByOp.Employee = {
            insert: {
                data: null,
                error: { code: '23505', message: 'duplicate key value violates unique constraint "Employee_email_key"' } as any,
            },
        };

        const res = await call(INVITE, invitation());

        expect(res.body.data.results[0].success).toBe(false);
        expect(adminAuthCalls.map(c => c.method)).toEqual(['inviteUserByEmail', 'deleteUser']);
        expect(adminAuthCalls[1].args[0]).toBe('auth-invited');
    });
});
