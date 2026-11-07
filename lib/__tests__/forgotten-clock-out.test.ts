import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({}) }));
vi.mock('@/lib/notifications', () => ({ createNotification: async () => ({ success: true }) }));
vi.mock('@/lib/auth', () => ({ getBusinessTimezone: async () => 'Australia/Sydney' }));

import {
    FORGOT_CLOCK_OUT_NOTE,
    finaliseForgottenClockOut,
    isStillClockedIn,
    sweepForgottenClockOuts,
} from '@/lib/forgotten-clock-out';
import { sendSalesEntryReminders, validateClockOutSales } from '@/lib/sales-entry-server';

type Row = Record<string, unknown>;

/** In-memory tables. eq / neq / in filter rows; ranges and ordering are ignored except created_at desc. */
function fakeDb(tables: Record<string, Row[]>) {
    const updates: Array<{ table: string; row: Row; filters: Array<[string, string, unknown]> }> = [];
    const from = (table: string) => {
        const filters: Array<[string, string, unknown]> = [];
        let update: Row | null = null;
        let single = false;
        const rows = () => (tables[table] ?? []).filter((r) => filters.every(([op, col, v]) =>
            op === 'eq' ? r[col] === v : op === 'neq' ? r[col] !== v : op === 'in' ? (v as unknown[]).includes(r[col]) : op === 'is' ? (r[col] ?? null) === v : true));
        const q: Row = {
            select: () => q,
            update: (r: Row) => { update = r; return q; },
            eq: (c: string, v: unknown) => { filters.push(['eq', c, v]); return q; },
            neq: (c: string, v: unknown) => { filters.push(['neq', c, v]); return q; },
            in: (c: string, v: unknown) => { filters.push(['in', c, v]); return q; },
            is: (c: string, v: unknown) => { filters.push(['is', c, v]); return q; },
            gte: () => q, lte: () => q, gt: () => q, order: () => q, limit: () => q,
            maybeSingle: () => { single = true; return q; },
            then: (res: (v: unknown) => unknown) => {
                if (update) { updates.push({ table, row: update, filters }); return Promise.resolve({ error: null }).then(res); }
                const data = table === 'notifications'
                    ? [...rows()].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
                    : rows();
                return Promise.resolve({ data: single ? (data[0] ?? null) : data, error: null }).then(res);
            },
        };
        return q;
    };
    return { db: { from }, updates };
}

function recorder() {
    const sent: Row[] = [];
    const notify = (async (n: Row) => { sent.push(n); return { success: true }; }) as never;
    return { sent, notify };
}

const shift = {
    shift_id: 'sh1', business_id: 'b1', employee_id: 'e1',
    start_time: '2026-11-04T14:00:00', end_time: '2026-11-04T20:30:00',
    employeeName: 'Wenuka', userId: 'u-emp',
};

describe('isStillClockedIn', () => {
    const at = (events: string[]) => fakeDb({ AttendanceLog: events.map((event_type, i) => ({ employee_id: 'e1', event_type, timestamp: `2026-11-04T0${i}:00:00Z` })) }).db;
    it('is true after a clock-in with no clock-out', async () => {
        expect(await isStillClockedIn(at(['CLOCK_IN', 'BREAK_START']), 'e1', 0)).toBe(true);
    });
    it('is false after clocking out, or never clocking in', async () => {
        expect(await isStillClockedIn(at(['CLOCK_IN', 'CLOCK_OUT']), 'e1', 0)).toBe(false);
        expect(await isStillClockedIn(at([]), 'e1', 0)).toBe(false);
    });
    it('ignores an earlier shift\'s clock-out before this clock-in', async () => {
        expect(await isStillClockedIn(at(['CLOCK_OUT', 'CLOCK_IN']), 'e1', 0)).toBe(true);
    });
});

describe('finaliseForgottenClockOut', () => {
    it('records unsubmitted sales as not submitted and tells owners and the person, once', async () => {
        const tables: Record<string, Row[]> = {
            ShiftChecklistItem: [{ checklist_item_id: 'i1', shift_id: 'sh1', item_type: 'sales_entry', status: 'pending' }],
            ShiftSale: [],
            User: [{ user_id: 'u-owner', business_id: 'b1', role: 'owner' }],
            notifications: [],
        };
        const { db, updates } = fakeDb(tables);
        const { sent, notify } = recorder();

        expect(await finaliseForgottenClockOut(db, notify, shift)).toBe(true);
        expect(updates[0].row).toMatchObject({ status: 'not_done', reason: FORGOT_CLOCK_OUT_NOTE });
        expect(sent.map((n) => n.user_ids)).toEqual([['u-owner'], ['u-emp']]);
        expect(sent[0]).toMatchObject({ type: 'FORGOT_CLOCK_OUT', title: '⚠️ Wenuka forgot to clock out' });
        expect(String(sent[0].message)).toContain('sales were NOT submitted');

        tables.notifications.push({ type: 'FORGOT_CLOCK_OUT', entity_id: 'sh1', created_at: '2026-11-05T01:00:00Z' });
        expect(await finaliseForgottenClockOut(db, notify, shift)).toBe(false);
        expect(sent).toHaveLength(2);
    });

    it('leaves a submitted entry alone', async () => {
        const { db, updates } = fakeDb({
            ShiftChecklistItem: [{ checklist_item_id: 'i1', shift_id: 'sh1', item_type: 'sales_entry', status: 'pending' }],
            ShiftSale: [{ checklist_item_id: 'i1', approval_status: 'pending' }],
            User: [], notifications: [],
        });
        const { sent, notify } = recorder();
        await finaliseForgottenClockOut(db, notify, shift);
        expect(updates).toHaveLength(0);
        expect(String(sent[0].message)).not.toContain('not submitted');
    });
});

describe('the sales gate after a forgotten clock-out', () => {
    it('no longer blocks a task recorded as not submitted', async () => {
        const { db } = fakeDb({ ShiftChecklistItem: [{ checklist_item_id: 'i1', shift_id: 'sh1', item_type: 'sales_entry', status: 'not_done', reason: FORGOT_CLOCK_OUT_NOTE }] });
        expect((await validateClockOutSales('sh1', db)).blocked).toBe(false);
    });
});

describe('sweepForgottenClockOuts', () => {
    const base = (endedMinutesAgo: number, sentReminders = 0) => {
        // 20:30 Sydney (AEDT, +11) on 4 Nov = 09:30Z.
        const now = new Date(Date.parse('2026-11-04T09:30:00Z') + endedMinutesAgo * 60_000);
        return {
            now,
            ...fakeDb({
                Business: [{ business_id: 'b1', timezone: 'Australia/Sydney' }],
                Shift: [{ ...shift, shift_status: 'published', Employee: { user_id: 'u-emp', first_name: 'Wenuka' } }],
                AttendanceLog: [{ employee_id: 'e1', event_type: 'CLOCK_IN', timestamp: '2026-11-04T02:58:00Z' }],
                ShiftChecklistItem: [{ checklist_item_id: 'i1', shift_id: 'sh1', item_type: 'sales_entry', status: 'pending' }],
                ShiftSale: [],
                User: [{ user_id: 'u-owner', business_id: 'b1', role: 'owner' }],
                notifications: Array.from({ length: sentReminders }, (_, i) => ({ type: 'SHIFT_STILL_CLOCKED_IN', entity_id: 'sh1', user_id: 'u-emp', created_at: `2026-11-04T10:0${i}:00Z` })),
            }),
        };
    };

    it('reminds the person 15 minutes after the end, mentioning the sales', async () => {
        const { db, now } = base(20);
        const { sent, notify } = recorder();
        expect(await sweepForgottenClockOuts(db, notify, now)).toEqual({ reminded: 1, finalised: 0 });
        expect(sent[0]).toMatchObject({ type: 'SHIFT_STILL_CLOCKED_IN', user_ids: ['u-emp'] });
        expect(String(sent[0].message)).toContain('Enter your sales');
    });

    it('does not repeat before 2 hours, and repeats once after', async () => {
        expect((await sweepForgottenClockOuts(base(60, 1).db, recorder().notify, base(60, 1).now)).reminded).toBe(0);
        const later = base(125, 1);
        expect((await sweepForgottenClockOuts(later.db, recorder().notify, later.now)).reminded).toBe(1);
    });

    it('finalises once the 16-hour window has closed', async () => {
        const { db, now, updates } = base(17 * 60);
        const { sent, notify } = recorder();
        expect(await sweepForgottenClockOuts(db, notify, now)).toEqual({ reminded: 0, finalised: 1 });
        expect(updates[0].row).toMatchObject({ status: 'not_done', reason: FORGOT_CLOCK_OUT_NOTE });
        expect(sent.every((n) => n.type === 'FORGOT_CLOCK_OUT')).toBe(true);
    });
});

describe('sendSalesEntryReminders — every 10 minutes', () => {
    const setup = (lastMinutesAgo: number | null, clockedIn = true) => {
        // 20:20 Sydney = 09:20Z: 10 minutes before a 20:30 end.
        const now = new Date('2026-11-04T09:20:00Z');
        return {
            now,
            ...fakeDb({
                Business: [{ business_id: 'b1', timezone: 'Australia/Sydney', sales_reminder_enabled: true, sales_reminder_lead_minutes: 30 }],
                ShiftChecklistItem: [{ shift_id: 'sh1', business_id: 'b1', item_type: 'sales_entry', status: 'pending' }],
                Shift: [{ ...shift, shift_status: 'published', Employee: { user_id: 'u-emp' } }],
                AttendanceLog: clockedIn ? [{ employee_id: 'e1', event_type: 'CLOCK_IN', timestamp: '2026-11-04T02:58:00Z' }] : [],
                notifications: lastMinutesAgo === null ? [] : [{ type: 'SALES_ENTRY_REMINDER', entity_id: 'sh1', user_id: 'u-emp', created_at: new Date(now.getTime() - lastMinutesAgo * 60_000).toISOString() }],
            }),
        };
    };

    it('sends again 10 minutes after the last one', async () => {
        const { db, now } = setup(10);
        expect((await sendSalesEntryReminders(db, recorder().notify, now)).sent).toBe(1);
    });
    it('waits when the last one was 5 minutes ago', async () => {
        const { db, now } = setup(5);
        expect((await sendSalesEntryReminders(db, recorder().notify, now)).sent).toBe(0);
    });
    it('does not nag someone who never clocked in', async () => {
        const { db, now } = setup(null, false);
        expect((await sendSalesEntryReminders(db, recorder().notify, now)).sent).toBe(0);
    });
});
