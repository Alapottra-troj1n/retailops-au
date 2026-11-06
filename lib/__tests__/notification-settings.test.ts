import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

/**
 * Unit tests for the Manager Notification Settings fix.
 *
 * Three defects are pinned here:
 *
 *   1. GET /api/business/settings returned hardcoded-default values computed
 *      from UserNotificationPreference rows, not from the Business table. When
 *      no managers existed, managerIds was [] and the collective prefs object
 *      was never touched — so the GET always returned { notify_managers_shifts: true, … }
 *      regardless of what the owner had saved.
 *
 *   2. PATCH /api/business/settings fanned-out changes by upserting one
 *      UserNotificationPreference row per manager. When no managers existed
 *      the upsert payload was [] so the write was skipped entirely — but a
 *      200 OK was still returned, showing a success toast while nothing was
 *      saved.
 *
 *   3. GET & PATCH /api/notifications/preferences used createClient()
 *      (session-scoped / RLS). On a missing or too-restrictive policy,
 *      Supabase silently returned [] on reads and swallowed writes, so
 *      manager personal-preference switches snapped back to their defaults
 *      after every toggle.
 *
 * The fix stores all five manager-notification booleans directly on the
 * Business row (matching the existing notify_managers_attendance column) and
 * uses createAdminClient() for all UserNotificationPreference operations.
 */

// ─── Shared state ────────────────────────────────────────────────────────────

type Op = {
    table: string;
    op: 'select' | 'update' | 'upsert' | 'insert' | 'delete';
    payload?: any;
    options?: any;
    filters: Array<[string, unknown]>;
    resolveWith: any;
};

let ops: Op[] = [];

/** Per-table mock data. Keyed by table name. */
let tableData: Record<string, any> = {};

/** Per-table mock errors. Keyed by table name. */
let tableErrors: Record<string, { message: string } | null> = {};

/** The authenticated owner. */
let authOwner: { user_id: string; business_id: string; role: string } | null;

/** The authenticated manager (for preferences tests). */
let authManager: { user_id: string; business_id: string; role: string } | null;

// ─── Query builder ────────────────────────────────────────────────────────────

function makeQuery(table: string) {
    const filters: Array<[string, unknown]> = [];
    let op: Op['op'] = 'select';
    let payload: any;
    let options: any;

    const settle = () => {
        const error = tableErrors[table] ?? null;
        const raw = tableData[table] ?? null;
        ops.push({ table, op, payload, options, filters, resolveWith: error ? null : raw });
        return Promise.resolve({ data: error ? null : raw, error });
    };

    const q: any = {
        select: (_cols?: string) => q,
        update: (p: any) => { op = 'update'; payload = p; return q; },
        upsert: (p: any, o?: any) => { op = 'upsert'; payload = p; options = o; return q; },
        insert: (p: any) => { op = 'insert'; payload = p; return q; },
        delete: () => { op = 'delete'; return q; },
        eq: (col: string, val: unknown) => { filters.push([col, val]); return q; },
        in: (col: string, vals: unknown[]) => { filters.push([`in:${col}`, vals]); return q; },
        single: () => {
            const error = tableErrors[table] ?? null;
            const raw = tableData[table] ?? null;
            ops.push({ table, op, payload, options, filters, resolveWith: error ? null : raw });
            return Promise.resolve({ data: error ? null : raw, error });
        },
        maybeSingle: () => settle(),
        then: (res: any, rej: any) => settle().then(res, rej),
    };
    return q;
}

const makeClient = () => ({ from: (t: string) => makeQuery(t) });

// ─── Module mocks ─────────────────────────────────────────────────────────────

vi.mock('@/lib/supabase/admin', () => ({
    createAdminClient: () => makeClient(),
}));

vi.mock('@/lib/supabase/server', () => ({
    createClient: async () => makeClient(),
}));

vi.mock('@/lib/auth', () => ({
    requireRole: async (_role: string) => authOwner,
    getAuthUser: async () => authManager ?? authOwner,
}));

// ─── Route imports (after mocks) ─────────────────────────────────────────────

import { GET as getBusinessSettings, PATCH as patchBusinessSettings }
    from '@/app/api/business/settings/route';
import { GET as getPreferences, PATCH as patchPreferences }
    from '@/app/api/notifications/preferences/route';

// ─── Helpers ─────────────────────────────────────────────────────────────────

const OWNER = { user_id: 'u-owner-1', business_id: 'biz-1', role: 'owner' };
const MANAGER = { user_id: 'u-mgr-1', business_id: 'biz-1', role: 'manager' };

async function callGet(handler: () => Promise<any>) {
    const res = await handler();
    return { status: res.status, body: (await res.json()) as any };
}

async function callPatch(handler: (req: NextRequest) => Promise<any>, body: object) {
    const req = { json: async () => body } as unknown as NextRequest;
    const res = await handler(req);
    return { status: res.status, body: (await res.json()) as any };
}

const DEFAULT_BUSINESS_SETTINGS = {
    notify_managers_attendance: false,
    notify_managers_shifts: true,
    notify_managers_timesheets: true,
    notify_managers_leave: true,
    notify_managers_new_members: true,
};

// ─── beforeEach ───────────────────────────────────────────────────────────────

beforeEach(() => {
    ops = [];
    tableData = {};
    tableErrors = {};
    authOwner = { ...OWNER };
    authManager = { ...MANAGER };

    // Default: Business row with all 5 notification columns
    tableData['Business'] = { ...DEFAULT_BUSINESS_SETTINGS };
});

// ═══════════════════════════════════════════════════════════════════════════════
// GET /api/business/settings
// ═══════════════════════════════════════════════════════════════════════════════

describe('GET /api/business/settings', () => {

    it('returns all 5 notification columns from the Business table', async () => {
        tableData['Business'] = {
            notify_managers_attendance: true,
            notify_managers_shifts: false,
            notify_managers_timesheets: true,
            notify_managers_leave: false,
            notify_managers_new_members: true,
        };

        const { status, body } = await callGet(getBusinessSettings);

        expect(status).toBe(200);
        expect(body.data).toMatchObject({
            notify_managers_attendance: true,
            notify_managers_shifts: false,
            notify_managers_timesheets: true,
            notify_managers_leave: false,
            notify_managers_new_members: true,
        });
    });

    it('reads ONLY from the Business table — no UserNotificationPreference lookup', async () => {
        await callGet(getBusinessSettings);

        const businessOps = ops.filter(o => o.table === 'Business');
        const prefOps = ops.filter(o => o.table === 'UserNotificationPreference');

        expect(businessOps.length).toBeGreaterThan(0);
        expect(prefOps).toHaveLength(0); // CORE FIX: no fan-out to preferences
    });

    it('returns correct values even when no managers exist in the business', async () => {
        // This was the root cause: previously the GET computed values from
        // UserNotificationPreference rows for manager IDs. With no managers,
        // managerIds was [] and everything defaulted to true.
        tableData['Business'] = {
            notify_managers_attendance: false,
            notify_managers_shifts: false,
            notify_managers_timesheets: false,
            notify_managers_leave: false,
            notify_managers_new_members: false,
        };

        const { status, body } = await callGet(getBusinessSettings);

        expect(status).toBe(200);
        // All OFF — must survive even with zero manager accounts
        expect(body.data.notify_managers_shifts).toBe(false);
        expect(body.data.notify_managers_timesheets).toBe(false);
        expect(body.data.notify_managers_leave).toBe(false);
        expect(body.data.notify_managers_new_members).toBe(false);
    });

    it('applies safe defaults when a column is missing (pre-migration DB)', async () => {
        // Simulate a DB that only has notify_managers_attendance (pre-035)
        tableData['Business'] = { notify_managers_attendance: false };

        const { status, body } = await callGet(getBusinessSettings);

        expect(status).toBe(200);
        expect(body.data.notify_managers_attendance).toBe(false);
        // Other columns default to true (the legacy "all enabled" behaviour)
        expect(body.data.notify_managers_shifts).toBe(true);
        expect(body.data.notify_managers_timesheets).toBe(true);
        expect(body.data.notify_managers_leave).toBe(true);
        expect(body.data.notify_managers_new_members).toBe(true);
    });

    it('rejects a non-owner caller with 401', async () => {
        authOwner = null; // requireRole('owner') returns null

        const { status } = await callGet(getBusinessSettings);

        expect(status).toBe(401);
    });

    it('returns 400 when the Business table query errors', async () => {
        tableErrors['Business'] = { message: 'relation "Business" does not exist' };

        const { status } = await callGet(getBusinessSettings);

        expect(status).toBe(400);
    });
});

// ═══════════════════════════════════════════════════════════════════════════════
// PATCH /api/business/settings
// ═══════════════════════════════════════════════════════════════════════════════

describe('PATCH /api/business/settings', () => {

    it('writes the toggle directly to the Business table', async () => {
        const { status } = await callPatch(patchBusinessSettings, {
            notify_managers_shifts: false,
        });

        expect(status).toBe(200);
        const updateOp = ops.find(o => o.table === 'Business' && o.op === 'update');
        expect(updateOp).toBeDefined();
        expect(updateOp!.payload).toMatchObject({ notify_managers_shifts: false });
    });

    it('persists changes even when no manager accounts exist — the core bug fix', async () => {
        // Previously: managerIds was [] → upsert payload was [] → write skipped →
        // 200 OK returned → toggle snapped back on next GET.
        // Now: we write directly to Business, manager count is irrelevant.

        const { status } = await callPatch(patchBusinessSettings, {
            notify_managers_attendance: true,
        });

        expect(status).toBe(200);

        // Must write to Business, must NOT touch User or UserNotificationPreference
        const userOps = ops.filter(o => o.table === 'User');
        const prefOps = ops.filter(o => o.table === 'UserNotificationPreference');
        expect(userOps).toHaveLength(0);
        expect(prefOps).toHaveLength(0);
    });

    it('coerces values to boolean before writing', async () => {
        await callPatch(patchBusinessSettings, {
            notify_managers_shifts: 0,       // falsy
            notify_managers_timesheets: 1,   // truthy
        });

        const updateOp = ops.find(o => o.table === 'Business' && o.op === 'update');
        expect(updateOp!.payload.notify_managers_shifts).toBe(false);
        expect(updateOp!.payload.notify_managers_timesheets).toBe(true);
    });

    it("scopes the update to the authenticated owner's business", async () => {
        await callPatch(patchBusinessSettings, { notify_managers_shifts: false });

        const updateOp = ops.find(o => o.table === 'Business' && o.op === 'update');
        const bizFilter = updateOp!.filters.find(([col]) => col === 'business_id');
        expect(bizFilter![1]).toBe(OWNER.business_id);
    });

    it('accepts any subset of the 5 valid keys', async () => {
        const { status } = await callPatch(patchBusinessSettings, {
            notify_managers_attendance: true,
            notify_managers_leave: false,
        });

        expect(status).toBe(200);
        const updateOp = ops.find(o => o.table === 'Business' && o.op === 'update');
        expect(Object.keys(updateOp!.payload)).toEqual([
            'notify_managers_attendance',
            'notify_managers_leave',
        ]);
    });

    it('ignores unknown body keys and only writes valid notification columns', async () => {
        await callPatch(patchBusinessSettings, {
            notify_managers_shifts: false,
            unknown_field: 'injection-attempt',
            another_bad: true,
        });

        const updateOp = ops.find(o => o.table === 'Business' && o.op === 'update');
        expect(Object.keys(updateOp!.payload)).toEqual(['notify_managers_shifts']);
        expect((updateOp!.payload as any).unknown_field).toBeUndefined();
    });

    it('returns 400 when no valid settings are provided in the body', async () => {
        const { status, body } = await callPatch(patchBusinessSettings, {
            unknown: true,
        });

        expect(status).toBe(400);
        expect(body.error).toMatch(/no valid settings/i);
    });

    it('returns 401 for non-owner callers', async () => {
        authOwner = null;

        const { status } = await callPatch(patchBusinessSettings, {
            notify_managers_shifts: false,
        });

        expect(status).toBe(401);
    });

    it('returns 400 when the Business update errors', async () => {
        tableErrors['Business'] = { message: 'column does not exist' };

        const { status } = await callPatch(patchBusinessSettings, {
            notify_managers_shifts: false,
        });

        expect(status).toBe(400);
    });
});

// ═══════════════════════════════════════════════════════════════════════════════
// GET /api/notifications/preferences
// ═══════════════════════════════════════════════════════════════════════════════

describe('GET /api/notifications/preferences', () => {

    it("returns the user's saved preferences from UserNotificationPreference", async () => {
        tableData['UserNotificationPreference'] = [
            { type: 'ATTENDANCE_CLOCK_EVENT', is_enabled: false },
            { type: 'SHIFT_SWAP_REQUESTED', is_enabled: true },
        ];

        const { status, body } = await callGet(getPreferences);

        expect(status).toBe(200);
        expect(body.data).toEqual([
            { type: 'ATTENDANCE_CLOCK_EVENT', is_enabled: false },
            { type: 'SHIFT_SWAP_REQUESTED', is_enabled: true },
        ]);
    });

    it('returns empty array (not an error) when no preferences are saved yet', async () => {
        tableData['UserNotificationPreference'] = [];

        const { status, body } = await callGet(getPreferences);

        expect(status).toBe(200);
        expect(body.data).toEqual([]);
    });

    it('returns 200 with empty array on DB error so the UI can show defaults gracefully', async () => {
        tableErrors['UserNotificationPreference'] = { message: 'relation does not exist' };

        const { status, body } = await callGet(getPreferences);

        expect(status).toBe(200);
        expect(body.data).toEqual([]);
    });

    it("scopes the query to the authenticated user — not all users", async () => {
        await callGet(getPreferences);

        const prefOp = ops.find(o => o.table === 'UserNotificationPreference');
        expect(prefOp).toBeDefined();
        const userFilter = prefOp!.filters.find(([col]) => col === 'user_id');
        expect(userFilter![1]).toBe(MANAGER.user_id);
    });

    it('returns 401 for unauthenticated callers', async () => {
        authOwner = null;
        authManager = null;

        const { status } = await callGet(getPreferences);

        expect(status).toBe(401);
    });
});

// ═══════════════════════════════════════════════════════════════════════════════
// PATCH /api/notifications/preferences
// ═══════════════════════════════════════════════════════════════════════════════

describe('PATCH /api/notifications/preferences', () => {

    it("upserts the preference for the authenticated user", async () => {
        const { status } = await callPatch(patchPreferences, {
            type: 'ATTENDANCE_CLOCK_EVENT',
            is_enabled: false,
        });

        expect(status).toBe(200);
        const upsertOp = ops.find(o => o.table === 'UserNotificationPreference' && o.op === 'upsert');
        expect(upsertOp).toBeDefined();
        expect(upsertOp!.payload).toMatchObject({
            type: 'ATTENDANCE_CLOCK_EVENT',
            is_enabled: false,
        });
    });

    it('uses the (user_id, type) conflict target — idempotent on repeat toggles', async () => {
        await callPatch(patchPreferences, {
            type: 'SHIFT_SWAP_REQUESTED',
            is_enabled: false,
        });

        const upsertOp = ops.find(o => o.table === 'UserNotificationPreference' && o.op === 'upsert');
        expect(upsertOp!.options).toEqual({ onConflict: 'user_id,type' });
    });

    it('scopes the row to the authenticated user — not from the request body', async () => {
        await callPatch(patchPreferences, {
            type: 'TIMESHEET_SUBMITTED',
            is_enabled: false,
            user_id: 'attacker-user-id', // must be ignored
        });

        const upsertOp = ops.find(o => o.table === 'UserNotificationPreference' && o.op === 'upsert');
        expect(upsertOp!.payload.user_id).toBe(MANAGER.user_id);
    });

    it('disabling and re-enabling a preference both succeed — toggle is reversible', async () => {
        const disable = await callPatch(patchPreferences, {
            type: 'EMPLOYEE_JOINED',
            is_enabled: false,
        });
        const enable = await callPatch(patchPreferences, {
            type: 'EMPLOYEE_JOINED',
            is_enabled: true,
        });

        expect(disable.status).toBe(200);
        expect(enable.status).toBe(200);

        const upserts = ops.filter(o =>
            o.table === 'UserNotificationPreference' && o.op === 'upsert'
        );
        expect(upserts[0].payload.is_enabled).toBe(false);
        expect(upserts[1].payload.is_enabled).toBe(true);
    });

    it('returns 400 when type is missing from the body', async () => {
        const { status, body } = await callPatch(patchPreferences, {
            is_enabled: false,
        });

        expect(status).toBe(400);
        expect(body.error).toMatch(/type/i);
    });

    it('returns 400 when is_enabled is not a boolean', async () => {
        const { status } = await callPatch(patchPreferences, {
            type: 'ATTENDANCE_CLOCK_EVENT',
            is_enabled: 'yes', // string, not boolean
        });

        expect(status).toBe(400);
    });

    it('returns 400 when the DB upsert fails', async () => {
        tableErrors['UserNotificationPreference'] = { message: 'connection reset by peer' };

        const { status } = await callPatch(patchPreferences, {
            type: 'ATTENDANCE_CLOCK_EVENT',
            is_enabled: false,
        });

        expect(status).toBe(400);
    });

    it('explains the staff-account case (no "User" row) instead of a constraint name, before migration 056', async () => {
        tableErrors['UserNotificationPreference'] = { message: 'insert or update on table "UserNotificationPreference" violates foreign key constraint "UserNotificationPreference_user_id_fkey"' };

        const { status, body } = await callPatch(patchPreferences, {
            type: 'ATTENDANCE_CLOCK_EVENT',
            is_enabled: false,
        });

        expect(status).toBe(409);
        expect(JSON.stringify(body)).toContain('migration 056');
    });

    it('returns 401 for unauthenticated callers', async () => {
        authOwner = null;
        authManager = null;

        const { status } = await callPatch(patchPreferences, {
            type: 'ATTENDANCE_CLOCK_EVENT',
            is_enabled: false,
        });

        expect(status).toBe(401);
        expect(ops.filter(o => o.table === 'UserNotificationPreference')).toHaveLength(0);
    });

    it('does not write when unauthenticated — no DB operation performed', async () => {
        authOwner = null;
        authManager = null;

        await callPatch(patchPreferences, {
            type: 'ATTENDANCE_CLOCK_EVENT',
            is_enabled: false,
        });

        expect(ops).toHaveLength(0);
    });
});
