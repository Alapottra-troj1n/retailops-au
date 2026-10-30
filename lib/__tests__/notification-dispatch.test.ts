import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Tests for the ACTUAL notification dispatch layer — verifying that the
 * Business-level manager notification settings and individual user preferences
 * are correctly enforced when notifications are sent.
 *
 * Two layers are tested here:
 *
 *   Layer 1 — Business-level manager policy (owner toggles in /owner/settings)
 *     When notify_managers_shifts = false, NO manager or supervisor should
 *     receive SHIFT_SWAP_REQUESTED, regardless of their personal preference.
 *     Owners are NEVER filtered by this policy.
 *
 *   Layer 2 — Individual user preference (manager toggles in /manager/settings)
 *     When a specific user has is_enabled = false for a type, they are filtered
 *     from the recipient list even if the business-level policy allows the type.
 *
 *   Layer 3 — attendance-notifications.ts (notifyAttendanceEvent)
 *     The dispatch function reads notify_managers_attendance from Business before
 *     building the manager recipient list — a different enforcement path.
 */

// ─── Shared state ──────────────────────────────────────────────────────────────

/** All DB operations captured by the mock. */
let ops: Array<{ table: string; op: string; payload?: any; filters: Array<[string, unknown]> }> = [];

/** Per-table data returned by the mock. Keyed by table name. */
let tableData: Record<string, any> = {};

/** DB insertions actually attempted (table → payload). */
let insertOps: Array<{ table: string; payload: any }> = [];

// ─── Query builder ─────────────────────────────────────────────────────────────

function makeQuery(table: string) {
    const filters: Array<[string, unknown]> = [];
    let op = 'select';
    let payload: any;

    /**
     * Apply captured filters to array data.
     * Supports `eq:col`, `in:col` filter conventions captured by the builder.
     */
    const applyFilters = (rows: any[]): any[] => {
        let result = [...rows];
        for (const [col, val] of filters) {
            if (col.startsWith('in:')) {
                const field = col.slice(3);
                const vals = val as unknown[];
                result = result.filter((row: any) => vals.includes(row[field]));
            } else if (!col.startsWith('neq:')) {
                // plain eq
                result = result.filter((row: any) => row[col] === val);
            }
        }
        return result;
    };

    /** Return the right shape for the current table. */
    const resolveData = (): any => {
        const raw = tableData[table];
        if (raw === undefined || raw === null) return raw;
        if (Array.isArray(raw)) return applyFilters(raw);
        // Plain object (e.g. Business row) — return as-is for single() calls
        return raw;
    };

    const record = (resolvedData?: any) => {
        ops.push({ table, op, payload, filters });
        if (op === 'insert') insertOps.push({ table, payload });
        return resolvedData !== undefined ? resolvedData : resolveData();
    };

    const q: any = {
        select: () => q,
        insert: (p: any) => { op = 'insert'; payload = p; return q; },
        update: (p: any) => { op = 'update'; payload = p; return q; },
        upsert: (p: any) => { op = 'upsert'; payload = p; return q; },
        delete: () => { op = 'delete'; return q; },
        eq: (col: string, val: unknown) => { filters.push([col, val]); return q; },
        neq: (col: string, val: unknown) => { filters.push([`neq:${col}`, val]); return q; },
        in: (col: string, vals: unknown[]) => { filters.push([`in:${col}`, vals]); return q; },
        lt: () => q,
        gt: () => q,
        order: () => q,
        limit: () => q,
        single: () => {
            const data = resolveData();
            ops.push({ table, op, payload, filters });
            // For arrays, return first matching element; for plain objects, return as-is
            const result = Array.isArray(data) ? (data[0] ?? null) : data;
            return Promise.resolve({ data: result, error: null });
        },
        maybeSingle: () => {
            const data = resolveData();
            ops.push({ table, op, payload, filters });
            const result = Array.isArray(data) ? (data[0] ?? null) : data;
            return Promise.resolve({ data: result, error: null });
        },
        then: (res: any, rej: any) => {
            const data = record();
            return Promise.resolve({ data, error: null }).then(res, rej);
        },
    };
    return q;
}

const makeClient = () => ({ from: (t: string) => makeQuery(t) });

// ─── Module mocks ──────────────────────────────────────────────────────────────

vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => makeClient() }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => makeClient() }));
vi.mock('@/lib/email', () => ({ sendEmail: async () => {} }));
vi.mock('@/lib/push-notifications', () => ({ sendPushNotification: async () => {} }));
vi.mock('@/lib/utils/url', () => ({ getSiteUrl: () => 'https://app.example.com' }));
vi.mock('@/lib/audit', () => ({ logAudit: async () => {} }));
vi.mock('@/lib/auth', () => ({
    getAuthUser: async () => null,
    requireRole: async () => null,
    getBusinessTimezone: async () => 'Australia/Sydney',
}));

import { createNotification } from '@/lib/notifications';
import { notifyAttendanceEvent } from '@/lib/attendance-notifications';

// ─── Fixtures ──────────────────────────────────────────────────────────────────

const BIZ_ID = 'biz-1';
const OWNER_ID = 'u-owner';
const MANAGER_1 = 'u-mgr-1';
const MANAGER_2 = 'u-mgr-2';
const EMPLOYEE_ID = 'emp-1';

/** All_recipients: one owner + two managers. */
const ALL_RECIPIENTS = [OWNER_ID, MANAGER_1, MANAGER_2];

const BASE_NOTIFICATION = {
    business_id: BIZ_ID,
    actor_id: null as string | null,
    title: 'Test',
    message: 'Test message',
    entity_id: null as string | null,
    entity_type: null as string | null,
};

beforeEach(() => {
    ops = [];
    insertOps = [];
    tableData = {};

    // Default: all business toggles ON
    tableData['Business'] = {
        notify_managers_attendance: true,
        notify_managers_shifts: true,
        notify_managers_timesheets: true,
        notify_managers_leave: true,
        notify_managers_new_members: true,
    };

    // Default: User table — owner + two managers (with business_id for eq filtering)
    tableData['User'] = [
        { user_id: OWNER_ID, role: 'owner', business_id: BIZ_ID },
        { user_id: MANAGER_1, role: 'manager', business_id: BIZ_ID },
        { user_id: MANAGER_2, role: 'manager', business_id: BIZ_ID },
    ];

    // Default: no individual preferences (all enabled by default)
    tableData['UserNotificationPreference'] = [];

    // Default: employee for attendance tests
    tableData['Employee'] = {
        employee_id: EMPLOYEE_ID,
        first_name: 'Alice',
        last_name: 'Smith',
        role_title: 'Barista',
        business_id: BIZ_ID,
    };
});

// ═══════════════════════════════════════════════════════════════════════════════
// Layer 1 — Business-level manager policy (createNotification gating)
// ═══════════════════════════════════════════════════════════════════════════════

describe('createNotification: business-level manager policy', () => {

    it('sends to ALL recipients when notify_managers_shifts is ON', async () => {
        tableData['Business'] = { notify_managers_shifts: true };
        tableData['User'] = [
            { user_id: MANAGER_1, role: 'manager', business_id: BIZ_ID },
            { user_id: MANAGER_2, role: 'manager', business_id: BIZ_ID },
        ];

        await createNotification({
            ...BASE_NOTIFICATION,
            user_ids: [OWNER_ID, MANAGER_1, MANAGER_2],
            type: 'SHIFT_SWAP_REQUESTED',
        });

        const insertOp = insertOps.find(o => o.table === 'notifications');
        const insertedIds = insertOp!.payload.map((r: any) => r.user_id);
        expect(insertedIds).toContain(OWNER_ID);
        expect(insertedIds).toContain(MANAGER_1);
        expect(insertedIds).toContain(MANAGER_2);
    });

    it('strips MANAGERS but keeps OWNER when notify_managers_shifts is OFF', async () => {
        tableData['Business'] = { notify_managers_shifts: false };
        tableData['User'] = [
            { user_id: MANAGER_1, role: 'manager', business_id: BIZ_ID },
            { user_id: MANAGER_2, role: 'manager', business_id: BIZ_ID },
        ];

        await createNotification({
            ...BASE_NOTIFICATION,
            user_ids: [OWNER_ID, MANAGER_1, MANAGER_2],
            type: 'SHIFT_SWAP_REQUESTED',
        });

        const insertOp = insertOps.find(o => o.table === 'notifications');
        const insertedIds = insertOp!.payload.map((r: any) => r.user_id);

        // Owner always receives — business toggle only affects managers
        expect(insertedIds).toContain(OWNER_ID);
        expect(insertedIds).not.toContain(MANAGER_1);
        expect(insertedIds).not.toContain(MANAGER_2);
    });

    it('strips managers for TIMESHEET_SUBMITTED when notify_managers_timesheets is OFF', async () => {
        tableData['Business'] = { notify_managers_timesheets: false };
        tableData['User'] = [
            { user_id: MANAGER_1, role: 'manager', business_id: BIZ_ID },
        ];

        await createNotification({
            ...BASE_NOTIFICATION,
            user_ids: [OWNER_ID, MANAGER_1],
            type: 'TIMESHEET_SUBMITTED',
        });

        const insertOp = insertOps.find(o => o.table === 'notifications');
        const insertedIds = insertOp!.payload.map((r: any) => r.user_id);
        expect(insertedIds).toContain(OWNER_ID);
        expect(insertedIds).not.toContain(MANAGER_1);
    });

    it('strips managers for EMPLOYEE_JOINED when notify_managers_new_members is OFF', async () => {
        tableData['Business'] = { notify_managers_new_members: false };
        tableData['User'] = [
            { user_id: MANAGER_1, role: 'manager', business_id: BIZ_ID },
        ];

        await createNotification({
            ...BASE_NOTIFICATION,
            user_ids: [OWNER_ID, MANAGER_1],
            type: 'EMPLOYEE_JOINED',
        });

        const insertOp = insertOps.find(o => o.table === 'notifications');
        const insertedIds = insertOp!.payload.map((r: any) => r.user_id);
        expect(insertedIds).toContain(OWNER_ID);
        expect(insertedIds).not.toContain(MANAGER_1);
    });

    it('covers all SHIFT-type variants with notify_managers_shifts toggle', async () => {
        const SHIFT_TYPES = [
            'SHIFT_SWAP_ACCEPTED', 'SHIFT_SWAP_REJECTED', 'SHIFT_SWAP_APPROVED',
            'SHIFT_TRANSFER_OFFERED', 'SHIFT_TRANSFER_ACCEPTED', 'SHIFT_TRANSFER_APPROVED',
        ] as const;

        tableData['Business'] = { notify_managers_shifts: false };
        tableData['User'] = [{ user_id: MANAGER_1, role: 'manager', business_id: BIZ_ID }];

        for (const notifType of SHIFT_TYPES) {
            insertOps = [];
            await createNotification({
                ...BASE_NOTIFICATION,
                user_ids: [OWNER_ID, MANAGER_1],
                type: notifType,
            });

            const insertOp = insertOps.find(o => o.table === 'notifications');
            const insertedIds = insertOp?.payload?.map((r: any) => r.user_id) ?? [];
            expect(insertedIds, `${notifType}: manager should be stripped`).not.toContain(MANAGER_1);
            expect(insertedIds, `${notifType}: owner should still receive`).toContain(OWNER_ID);
        }
    });

    it('returns early (no insert) when all recipients are filtered by business policy', async () => {
        tableData['Business'] = { notify_managers_shifts: false };
        tableData['User'] = [
            { user_id: MANAGER_1, role: 'manager', business_id: BIZ_ID },
            { user_id: MANAGER_2, role: 'manager', business_id: BIZ_ID },
        ];

        const result = await createNotification({
            ...BASE_NOTIFICATION,
            user_ids: [MANAGER_1, MANAGER_2], // No owner in list
            type: 'SHIFT_SWAP_REQUESTED',
        });

        expect(result.success).toBe(true);
        expect(insertOps.find(o => o.table === 'notifications')).toBeUndefined();
    });

    it('does NOT filter BROADCAST type by business-level policy', async () => {
        tableData['Business'] = { notify_managers_shifts: false };
        tableData['User'] = [{ user_id: MANAGER_1, role: 'manager', business_id: BIZ_ID }];

        await createNotification({
            ...BASE_NOTIFICATION,
            user_ids: [MANAGER_1],
            type: 'BROADCAST',
        });

        const insertOp = insertOps.find(o => o.table === 'notifications');
        // BROADCAST has no toggle in MANAGER_TOGGLE_MAP, so no filtering occurs
        expect(insertOp!.payload.map((r: any) => r.user_id)).toContain(MANAGER_1);
    });

    it('notification types not in toggle map are unaffected by any business setting', async () => {
        // SHIFT_PUBLISHED is an employee-facing type — no business toggle governs it
        tableData['Business'] = {}; // empty — no toggle columns

        await createNotification({
            ...BASE_NOTIFICATION,
            user_ids: [MANAGER_1],
            type: 'SHIFT_PUBLISHED',
        });

        const insertOp = insertOps.find(o => o.table === 'notifications');
        expect(insertOp!.payload.map((r: any) => r.user_id)).toContain(MANAGER_1);
    });
});

// ═══════════════════════════════════════════════════════════════════════════════
// Layer 2 — Individual user preference filtering (UserNotificationPreference)
// ═══════════════════════════════════════════════════════════════════════════════

describe('createNotification: individual user preference filtering', () => {

    it('sends to all recipients when none have disabled the type', async () => {
        tableData['UserNotificationPreference'] = []; // no disabled prefs

        await createNotification({
            ...BASE_NOTIFICATION,
            user_ids: [OWNER_ID, MANAGER_1],
            type: 'SHIFT_SWAP_REQUESTED',
        });

        const insertOp = insertOps.find(o => o.table === 'notifications');
        expect(insertOp!.payload.map((r: any) => r.user_id)).toEqual(
            expect.arrayContaining([OWNER_ID, MANAGER_1])
        );
    });

    it('excludes a user who has personally disabled the notification type', async () => {
        tableData['UserNotificationPreference'] = [
            { user_id: MANAGER_1, type: 'SHIFT_SWAP_REQUESTED', is_enabled: false },
        ];

        await createNotification({
            ...BASE_NOTIFICATION,
            user_ids: [OWNER_ID, MANAGER_1],
            type: 'SHIFT_SWAP_REQUESTED',
        });

        const insertOp = insertOps.find(o => o.table === 'notifications');
        const ids = insertOp!.payload.map((r: any) => r.user_id);
        expect(ids).toContain(OWNER_ID);
        expect(ids).not.toContain(MANAGER_1);
    });

    it('only excludes users with is_enabled = false — not rows with is_enabled = true', async () => {
        // Business policy: shifts ENABLED so no manager is pre-filtered.
        // Only the individual preference for MANAGER_2 (is_enabled=false) should strip them.
        tableData['Business'] = { notify_managers_shifts: true };
        tableData['User'] = [
            { user_id: OWNER_ID, role: 'owner', business_id: BIZ_ID },
            { user_id: MANAGER_1, role: 'manager', business_id: BIZ_ID },
            { user_id: MANAGER_2, role: 'manager', business_id: BIZ_ID },
        ];
        tableData['UserNotificationPreference'] = [
            { user_id: MANAGER_1, type: 'SHIFT_SWAP_REQUESTED', is_enabled: true },
            { user_id: MANAGER_2, type: 'SHIFT_SWAP_REQUESTED', is_enabled: false },
        ];

        await createNotification({
            ...BASE_NOTIFICATION,
            user_ids: [OWNER_ID, MANAGER_1, MANAGER_2],
            type: 'SHIFT_SWAP_REQUESTED',
        });

        const insertOp = insertOps.find(o => o.table === 'notifications');
        const ids = insertOp!.payload.map((r: any) => r.user_id);
        expect(ids).toContain(OWNER_ID);
        expect(ids).toContain(MANAGER_1);   // explicitly enabled — keep
        expect(ids).not.toContain(MANAGER_2); // explicitly disabled — strip
    });

    it('skips preference check entirely for BROADCAST type', async () => {
        tableData['UserNotificationPreference'] = [
            { user_id: MANAGER_1, type: 'BROADCAST', is_enabled: false },
        ];

        await createNotification({
            ...BASE_NOTIFICATION,
            user_ids: [MANAGER_1],
            type: 'BROADCAST',
        });

        const insertOp = insertOps.find(o => o.table === 'notifications');
        // BROADCAST ignores individual preferences
        expect(insertOp!.payload.map((r: any) => r.user_id)).toContain(MANAGER_1);
    });
});

// ═══════════════════════════════════════════════════════════════════════════════
// Layer 1+2 combined — Both filters applied in sequence
// ═══════════════════════════════════════════════════════════════════════════════

describe('createNotification: business policy + individual preference combined', () => {

    it('business policy runs first, then individual prefs apply to remaining recipients', async () => {
        // Business policy: shifts disabled for managers
        tableData['Business'] = { notify_managers_shifts: false };
        tableData['User'] = [
            { user_id: MANAGER_1, role: 'manager', business_id: BIZ_ID },
        ];
        // Individual: owner has also disabled it
        tableData['UserNotificationPreference'] = [
            { user_id: OWNER_ID, type: 'SHIFT_SWAP_REQUESTED', is_enabled: false },
        ];

        await createNotification({
            ...BASE_NOTIFICATION,
            user_ids: [OWNER_ID, MANAGER_1],
            type: 'SHIFT_SWAP_REQUESTED',
        });

        // Manager stripped by business policy, owner stripped by individual pref
        const insertOp = insertOps.find(o => o.table === 'notifications');
        expect(insertOp).toBeUndefined(); // nothing to send
    });

    it('owner receives even when manager policy is OFF and owner has no preference row', async () => {
        tableData['Business'] = { notify_managers_shifts: false };
        tableData['User'] = [
            { user_id: MANAGER_1, role: 'manager', business_id: BIZ_ID },
        ];
        tableData['UserNotificationPreference'] = []; // owner has no row → default = enabled

        await createNotification({
            ...BASE_NOTIFICATION,
            user_ids: [OWNER_ID, MANAGER_1],
            type: 'SHIFT_SWAP_REQUESTED',
        });

        const insertOp = insertOps.find(o => o.table === 'notifications');
        const ids = insertOp!.payload.map((r: any) => r.user_id);
        expect(ids).toContain(OWNER_ID);
        expect(ids).not.toContain(MANAGER_1);
    });
});

// ═══════════════════════════════════════════════════════════════════════════════
// Layer 3 — notifyAttendanceEvent (attendance-notifications.ts)
// ═══════════════════════════════════════════════════════════════════════════════

describe('notifyAttendanceEvent: respects notify_managers_attendance business setting', () => {

    it('notifies BOTH owners and managers when notify_managers_attendance is ON', async () => {
        tableData['Business'] = {
            notify_managers_attendance: true,
            notify_managers_shifts: true,
        };
        // User table queried twice: once for owners, once for managers
        tableData['User'] = [
            { user_id: OWNER_ID, role: 'owner', business_id: BIZ_ID },
            { user_id: MANAGER_1, role: 'manager', business_id: BIZ_ID },
        ];
        tableData['UserNotificationPreference'] = [];
        tableData['notifications'] = null; // insert goes here

        await notifyAttendanceEvent(EMPLOYEE_ID, 'CLOCK_IN', new Date().toISOString(), BIZ_ID);

        const notifInsert = insertOps.find(o => o.table === 'notifications');
        expect(notifInsert).toBeDefined();
        const ids = notifInsert!.payload.map((r: any) => r.user_id);
        expect(ids).toContain(OWNER_ID);
        expect(ids).toContain(MANAGER_1);
    });

    it('notifies ONLY owners when notify_managers_attendance is OFF', async () => {
        tableData['Business'] = {
            notify_managers_attendance: false,
            notify_managers_shifts: true,
        };
        // Use role-aware data so the owner query (eq role='owner') and
        // manager query (in role=[manager,supervisor]) return the right subsets.
        tableData['User'] = [
            { user_id: OWNER_ID, role: 'owner', business_id: BIZ_ID },
            { user_id: MANAGER_1, role: 'manager', business_id: BIZ_ID },
        ];
        tableData['UserNotificationPreference'] = [];

        await notifyAttendanceEvent(EMPLOYEE_ID, 'CLOCK_IN', new Date().toISOString(), BIZ_ID);

        // When notify_managers_attendance=false, attendance-notifications.ts
        // skips the manager fetch entirely and only notifies owners.
        const notifInsert = insertOps.find(o => o.table === 'notifications');
        expect(notifInsert).toBeDefined();
        const ids = notifInsert!.payload.map((r: any) => r.user_id);
        expect(ids).toContain(OWNER_ID);
        expect(ids).not.toContain(MANAGER_1);
    });

    it('sends nothing when isManualAdminAction = true', async () => {
        await notifyAttendanceEvent(EMPLOYEE_ID, 'CLOCK_IN', new Date().toISOString(), BIZ_ID, null, true);

        expect(insertOps).toHaveLength(0);
    });

    it('notifies owners of break start and end', async () => {
        const BREAK_EVENTS = [['BREAK_START', 'started a break'], ['BREAK_END', 'ended a break']] as const;
        for (const [evt, label] of BREAK_EVENTS) {
            insertOps = [];
            tableData['Business'] = { notify_managers_attendance: false };
            tableData['User'] = [{ user_id: OWNER_ID, role: 'owner', business_id: BIZ_ID }];
            tableData['UserNotificationPreference'] = [];

            await notifyAttendanceEvent(EMPLOYEE_ID, evt, new Date().toISOString(), BIZ_ID);

            const notifInsert = insertOps.find(o => o.table === 'notifications');
            expect(notifInsert, `${evt} should trigger a notification`).toBeDefined();
            expect(notifInsert!.payload.map((r: any) => r.user_id)).toContain(OWNER_ID);
            expect((notifInsert!.payload[0].message as string)).toContain(label);
        }
    });

    it('ignores unknown event types', async () => {
        await notifyAttendanceEvent(EMPLOYEE_ID, 'LATE' as any, new Date().toISOString(), BIZ_ID);
        expect(insertOps).toHaveLength(0);
    });

    it('sets the notification type to ATTENDANCE_CLOCK_EVENT', async () => {
        tableData['Business'] = { notify_managers_attendance: true };
        tableData['User'] = [{ user_id: OWNER_ID, role: 'owner', business_id: BIZ_ID }];
        tableData['UserNotificationPreference'] = [];

        await notifyAttendanceEvent(EMPLOYEE_ID, 'CLOCK_OUT', new Date().toISOString(), BIZ_ID);

        const notifInsert = insertOps.find(o => o.table === 'notifications');
        expect(notifInsert!.payload[0].type).toBe('ATTENDANCE_CLOCK_EVENT');
    });

    it('includes employee name and clock-in/out label in the message', async () => {
        tableData['Business'] = { notify_managers_attendance: true };
        tableData['User'] = [{ user_id: OWNER_ID, role: 'owner', business_id: BIZ_ID }];
        tableData['UserNotificationPreference'] = [];

        await notifyAttendanceEvent(EMPLOYEE_ID, 'CLOCK_IN', new Date().toISOString(), BIZ_ID);

        const notifInsert = insertOps.find(o => o.table === 'notifications');
        const msg = notifInsert!.payload[0].message as string;
        expect(msg).toContain('Alice Smith');
        expect(msg.toLowerCase()).toContain('clocked in');
    });

    it('does NOT send when no owners exist and notify_managers_attendance is OFF', async () => {
        tableData['Business'] = { notify_managers_attendance: false };
        tableData['User'] = [
            { user_id: MANAGER_1, role: 'manager', business_id: BIZ_ID }, // no owners
        ];
        tableData['UserNotificationPreference'] = [];

        await notifyAttendanceEvent(EMPLOYEE_ID, 'CLOCK_IN', new Date().toISOString(), BIZ_ID);

        // Managers blocked by toggle, owners don't exist → no insert
        const notifInsert = insertOps.find(o => o.table === 'notifications');
        expect(notifInsert).toBeUndefined();
    });
});
