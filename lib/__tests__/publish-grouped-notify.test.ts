import { describe, it, expect, vi, beforeEach } from 'vitest';

/*
 * notifyShiftsPublished (lib/notifications.ts, 2026-11-29): one notification
 * per person for a publish; someone with no device registered is named back,
 * not emailed.
 */

const { inserts, emails, state } = vi.hoisted(() => ({
    inserts: [] as Array<Array<Record<string, unknown>>>,
    emails: [] as Array<{ to: string; subject: string; text: string }>,
    state: {
        shifts: [] as unknown[],
        devices: [] as Array<{ user_id: string }>,
        optedOut: [] as Array<{ user_id: string }>,
        emailWorks: true,
    },
}));

function query(table: string) {
    const q: Record<string, unknown> = {
        select: () => q,
        eq: () => q,
        in: () => q,
        insert: (rows: Array<Record<string, unknown>>) => { inserts.push(rows); return Promise.resolve({ error: null }); },
        single: () => Promise.resolve({ data: null, error: null }),
        then: (res: (v: unknown) => unknown) => {
            const data =
                table === 'Shift' ? state.shifts
                : table === 'push_subscriptions' ? state.devices
                : table === 'UserNotificationPreference' ? state.optedOut
                : [];
            return Promise.resolve({ data, error: null }).then(res);
        },
    };
    return q;
}

vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ from: (t: string) => query(t) }) }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ from: (t: string) => query(t) }) }));
vi.mock('@/lib/audit', () => ({ logAudit: async () => {} }));
vi.mock('@/lib/push-notifications', () => ({ sendPushNotification: async () => {} }));
vi.mock('@/lib/email', () => ({
    sendEmail: async (m: { to: string; subject: string; text: string }) => {
        if (!state.emailWorks) return { success: false, error: 'Resend is not configured', skipped: true };
        emails.push(m);
        return { success: true };
    },
}));

import { notifyShiftsPublished } from '@/lib/notifications';

const person = (n: string, user_id: string | null = `u-${n}`) =>
    ({ employee_id: `E-${n}`, email: `${n}@example.com`, first_name: n, last_name: 'Test', user_id });
const shift = (id: string, day: string, who: ReturnType<typeof person>) => ({
    shift_id: id, business_id: 'biz', shift_date: `${day}T00:00:00`,
    start_time: `${day}T08:00:00`, end_time: `${day}T14:00:00`, Employee: who,
});

beforeEach(() => {
    inserts.length = 0;
    emails.length = 0;
    state.devices = [];
    state.optedOut = [];
    state.emailWorks = true;
});

describe('notifyShiftsPublished', () => {
    it('sends one notification per person, listing their shifts in order', async () => {
        const ann = person('Ann');
        const bob = person('Bob');
        state.shifts = [shift('s2', '2026-12-01', ann), shift('s1', '2026-11-30', ann), shift('s3', '2026-12-02', bob)];
        state.devices = [{ user_id: 'u-Ann' }, { user_id: 'u-Bob' }];

        const res = await notifyShiftsPublished(['s1', 's2', 's3']);

        expect(res).toEqual({ employeeCount: 2, noDevice: [] });
        expect(inserts).toHaveLength(2);
        const annRow = inserts.map(r => r[0]).find(r => r.user_id === 'u-Ann')!;
        expect(annRow.title).toBe('2 New Shifts Assigned');
        expect(annRow.message).toBe('You have 2 new shifts: Mon 30 Nov (08:00–14:00), Tue 1 Dec (08:00–14:00)');
        expect(annRow.entity_id).toBe('s1');
        const bobRow = inserts.map(r => r[0]).find(r => r.user_id === 'u-Bob')!;
        expect(bobRow.title).toBe('New Shift Assigned');
        expect(emails).toHaveLength(0);
    });

    it('names a person with no device or no login, never emails, and still saves the in-app notification', async () => {
        state.shifts = [shift('s1', '2026-11-30', person('Ann')), shift('s2', '2026-11-30', person('Cy', null))];

        const res = await notifyShiftsPublished(['s1', 's2']);

        expect(res).toEqual({ employeeCount: 2, noDevice: ['Ann Test', 'Cy Test'] });
        expect(emails).toHaveLength(0);
        expect(inserts).toHaveLength(1); // Ann's; Cy has no login to save one for
    });

    it('does not report someone who switched new-shift notifications off as missing a device', async () => {
        state.shifts = [shift('s1', '2026-11-30', person('Ann'))];
        state.optedOut = [{ user_id: 'u-Ann' }];
        const res = await notifyShiftsPublished(['s1']);
        expect(res).toEqual({ employeeCount: 1, noDevice: [] });
        expect(emails).toHaveLength(0);
        expect(inserts).toHaveLength(0);
    });
});
