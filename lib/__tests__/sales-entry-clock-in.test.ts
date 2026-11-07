import { describe, it, expect, vi, beforeEach } from 'vitest';

/*
 * Sales Entry needs the person clocked in (2026-11-06). My Shifts showed the
 * "clock in" notice, but the dialog still submitted, because the server only
 * checked the shift's time window.
 */

let tables: Record<string, any> = {};
let attendanceFilters: Array<[string, unknown]> = [];

function query(table: string) {
    const q: any = {
        select: () => q,
        eq: (c: string, v: unknown) => { if (table === 'AttendanceLog') attendanceFilters.push([c, v]); return q; },
        gte: (c: string, v: unknown) => { if (table === 'AttendanceLog') attendanceFilters.push([`gte:${c}`, v]); return q; },
        is: () => q,
        order: () => q,
        limit: () => q,
        maybeSingle: () => Promise.resolve(tables[table] ?? { data: null, error: null }),
        then: (res: any, rej: any) => Promise.resolve(tables[table] ?? { data: [], error: null }).then(res, rej),
    };
    return q;
}

vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ from: query }) }));
vi.mock('@/lib/notifications', () => ({ createNotification: async () => undefined }));
vi.mock('@/lib/auth', () => ({ getBusinessTimezone: async () => 'Australia/Sydney' }));
vi.mock('@/lib/roster-guards', () => ({
    callerEmployeeId: async () => 'emp-1',
    canManageShiftTasks: () => false,
}));
vi.mock('@/lib/roster-rules', () => ({ isTaskWindowOpen: () => true }));

import { isClockedInForShift, loadSalesTaskContext, NOT_CLOCKED_IN_MESSAGE } from '../sales-entry-server';

const staff: any = { user_id: 'user-emp-1', business_id: 'biz-1', role: 'employee', permissions: {} };
const log = (event_type: string) => ({ data: [{ event_type, timestamp: '2026-11-06T01:00:00Z' }], error: null });

beforeEach(() => {
    attendanceFilters = [];
    tables = {
        ShiftChecklistItem: { data: { checklist_item_id: 'item-1', item_type: 'sales_entry', status: 'pending' }, error: null },
        Shift: { data: { shift_id: 'shift-1', employee_id: 'emp-1', shift_status: 'published', start_time: '2026-11-06T09:00:00', end_time: '2026-11-06T17:00:00', shift_date: '2026-11-06' }, error: null },
        ShiftSale: { data: null, error: null },
    };
});

describe('isClockedInForShift', () => {
    const db = { from: query };

    it.each(['CLOCK_IN', 'BREAK_START', 'BREAK_END'])('is true when the latest event is %s', async (event) => {
        tables.AttendanceLog = log(event);
        expect(await isClockedInForShift(db, 'emp-1', '2026-11-06T09:00:00', 'Australia/Sydney')).toBe(true);
    });

    it('is false with no attendance, after clock-out, or on a read error', async () => {
        tables.AttendanceLog = { data: [], error: null };
        expect(await isClockedInForShift(db, 'emp-1', '2026-11-06T09:00:00', 'Australia/Sydney')).toBe(false);
        tables.AttendanceLog = log('CLOCK_OUT');
        expect(await isClockedInForShift(db, 'emp-1', '2026-11-06T09:00:00', 'Australia/Sydney')).toBe(false);
        tables.AttendanceLog = { data: null, error: { message: 'boom' } };
        expect(await isClockedInForShift(db, 'emp-1', '2026-11-06T09:00:00', 'Australia/Sydney')).toBe(false);
    });

    it("reads this person's attendance from four hours before the shift", async () => {
        tables.AttendanceLog = log('CLOCK_IN');
        await isClockedInForShift(db, 'emp-1', '2026-11-06T09:00:00', 'Australia/Sydney');
        expect(attendanceFilters).toContainEqual(['employee_id', 'emp-1']);
        // 09:00 Sydney (AEDT, +11) = 22:00Z the day before; minus 4h = 18:00Z.
        expect(attendanceFilters).toContainEqual(['gte:timestamp', '2026-11-05T18:00:00.000Z']);
    });
});

describe('loadSalesTaskContext — clock-in', () => {
    it('blocks entering sales before clocking in, with a reason the dialog shows', async () => {
        tables.AttendanceLog = { data: [], error: null };
        const ctx = await loadSalesTaskContext(staff, 'shift-1', 'item-1');
        expect(ctx?.canWrite).toBe(false);
        expect(ctx?.readOnlyReason).toBe(NOT_CLOCKED_IN_MESSAGE);
    });

    it('allows it while clocked in', async () => {
        tables.AttendanceLog = log('CLOCK_IN');
        const ctx = await loadSalesTaskContext(staff, 'shift-1', 'item-1');
        expect(ctx?.readOnlyReason).toBeNull();
        expect(ctx?.canWrite).toBe(true);
    });

    it('still lets a rejected entry be fixed after clock-out', async () => {
        tables.AttendanceLog = log('CLOCK_OUT');
        tables.ShiftSale = { data: { shift_sale_id: 's1', entered_by: 'user-emp-1', approval_status: 'rejected', locked_at: '2026-11-06T06:00:00Z' }, error: null };
        const ctx = await loadSalesTaskContext(staff, 'shift-1', 'item-1');
        expect(ctx?.readOnlyReason).toBeNull();
        expect(ctx?.canWrite).toBe(true);
    });
});
