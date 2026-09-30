import { describe, it, expect, vi, beforeEach } from 'vitest';

const notify = vi.hoisted(() => ({ calls: [] as any[] }));
vi.mock('@/lib/notifications', () => ({
    createNotification: async (p: any) => { notify.calls.push(p); return { success: true }; },
}));

import {
    validateMessageInput, scheduleProblem, selectRecipients, describeAudience,
    dispatchDueMessages, validateSentEdit, remindTargets, remindWaitMinutes, type Candidate,
} from '@/lib/staff-messages';

const people: Candidate[] = [
    { employee_id: 'E1', user_id: 'u1', role: 'employee', custom_role_ids: [] },
    { employee_id: 'E2', user_id: 'u2', role: 'employee', custom_role_ids: ['chef'] },
    { employee_id: 'M1', user_id: 'm1', role: 'manager', custom_role_ids: [] },
    { employee_id: 'S1', user_id: 's1', role: 'supervisor', custom_role_ids: [] },
];

const valid = { kind: 'warning', title: 'Cool room', body: 'Keep the door shut.', audience: { type: 'all' } };

describe('validateMessageInput', () => {
    it('accepts a complete message and trims it', () => {
        const r = validateMessageInput({ ...valid, title: '  Cool room  ', requires_ack: true });
        expect(r.ok).toBe(true);
        if (r.ok) {
            expect(r.value.title).toBe('Cool room');
            expect(r.value.requires_ack).toBe(true);
            expect(r.value.schedule).toBeNull();
        }
    });

    it.each([
        [{ ...valid, kind: 'announcement' }, /Reminder, Instruction or Warning/],
        [{ ...valid, title: '   ' }, /title/],
        [{ ...valid, title: 'x'.repeat(121) }, /120/],
        [{ ...valid, body: '' }, /Write the message/],
        [{ ...valid, body: 'x'.repeat(4001) }, /4000/],
        [{ ...valid, audience: { type: 'roles', roles: [], custom_role_ids: [] } }, /at least one role/],
        [{ ...valid, audience: { type: 'roles', roles: ['owner'] } }, /at least one role/],
        [{ ...valid, audience: { type: 'people', employee_ids: [] } }, /at least one person/],
        [{ ...valid, audience: { type: 'everyone' } }, /who should receive/],
        [{ ...valid, schedule: { date: '28/09/2026', time: '9am' } }, /valid date and time/],
    ])('refuses %o', (input, message) => {
        const r = validateMessageInput(input);
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.error).toMatch(message as RegExp);
    });

    it('drops duplicate and blank ids, and unknown roles', () => {
        const r = validateMessageInput({ ...valid, audience: { type: 'roles', roles: ['employee', 'employee', 'owner'], custom_role_ids: ['a', 'a', ' '] } });
        expect(r.ok && r.value.audience).toEqual({ type: 'roles', roles: ['employee'], custom_role_ids: ['a'] });
    });
});

describe('scheduleProblem', () => {
    const now = new Date('2026-09-28T00:00:00Z');
    it('refuses the past and the next minute', () => {
        expect(scheduleProblem('2026-09-27T23:00:00Z', now)).toMatch(/future/);
        expect(scheduleProblem('2026-09-28T00:00:30Z', now)).toMatch(/future/);
    });
    it('allows later today and up to 90 days', () => {
        expect(scheduleProblem('2026-09-28T02:00:00Z', now)).toBeNull();
        expect(scheduleProblem('2026-12-26T00:00:00Z', now)).toBeNull();
    });
    it('refuses more than 90 days ahead', () => {
        expect(scheduleProblem('2027-01-10T00:00:00Z', now)).toMatch(/90 days/);
    });
});

describe('selectRecipients', () => {
    const ids = (list: Candidate[]) => list.map(c => c.employee_id).sort();

    it('all staff, never the sender', () => {
        expect(ids(selectRecipients(people, { type: 'all' }, 'm1'))).toEqual(['E1', 'E2', 'S1']);
    });
    it('by built-in role', () => {
        expect(ids(selectRecipients(people, { type: 'roles', roles: ['employee'], custom_role_ids: [] }, null))).toEqual(['E1', 'E2']);
    });
    it('by custom role, combined with a built-in role', () => {
        expect(ids(selectRecipients(people, { type: 'roles', roles: ['supervisor'], custom_role_ids: ['chef'] }, null))).toEqual(['E2', 'S1']);
    });
    it('chosen people only', () => {
        expect(ids(selectRecipients(people, { type: 'people', employee_ids: ['E1', 'M1'] }, null))).toEqual(['E1', 'M1']);
    });
});

describe('describeAudience', () => {
    it('reads naturally', () => {
        expect(describeAudience({ type: 'all' })).toBe('All staff');
        expect(describeAudience({ type: 'roles', roles: ['manager'], custom_role_ids: ['chef'] }, { customRoles: { chef: 'Head Chef' } })).toBe('Managers, Head Chef');
        expect(describeAudience({ type: 'people', employee_ids: ['a', 'b', 'c', 'd'] }, { people: { a: 'Ann', b: 'Bo', c: 'Cy', d: 'Di' } })).toBe('Ann, Bo and 2 others');
    });
});

// ── Scheduled dispatch ──────────────────────────────────────────────────────

type Row = Record<string, any>;
function fakeDb(state: { messages: Row[]; employees: Row[]; users: Row[]; recipients: Row[] }) {
    const from = (table: string) => {
        const filters: Array<[string, string, any]> = [];
        let op: 'select' | 'update' | 'upsert' = 'select';
        let payload: any;
        const rows = () => {
            const src = table === 'StaffMessage' ? state.messages : table === 'Employee' ? state.employees
                : table === 'User' ? state.users : table === 'UserCustomRole' ? [] : table === 'StaffMessageRecipient' ? state.recipients : [];
            return src.filter(r => filters.every(([kind, col, v]) =>
                kind === 'eq' ? r[col] === v : kind === 'in' ? v.includes(r[col]) : kind === 'lte' ? r[col] <= v : kind === 'notnull' ? r[col] != null : true));
        };
        const run = () => {
            if (op === 'update') {
                const hit = rows();
                hit.forEach(r => Object.assign(r, payload));
                return { data: hit.map(r => ({ message_id: r.message_id })), error: null };
            }
            if (op === 'upsert') {
                for (const p of payload) if (!state.recipients.some(r => r.message_id === p.message_id && r.user_id === p.user_id)) state.recipients.push(p);
                return { data: null, error: null };
            }
            return { data: rows(), error: null };
        };
        const q: any = {
            select: () => q,
            update: (p: any) => { op = 'update'; payload = p; return q; },
            upsert: (p: any) => { op = 'upsert'; payload = p; return q; },
            eq: (c: string, v: any) => { filters.push(['eq', c, v]); return q; },
            in: (c: string, v: any) => { filters.push(['in', c, v]); return q; },
            lte: (c: string, v: any) => { filters.push(['lte', c, v]); return q; },
            not: (c: string) => { filters.push(['notnull', c, null]); return q; },
            order: () => q,
            limit: () => q,
            then: (res: any, rej: any) => Promise.resolve(run()).then(res, rej),
        };
        return q;
    };
    return { from } as any;
}

describe('dispatchDueMessages', () => {
    beforeEach(() => { notify.calls = []; });

    const setup = () => ({
        messages: [
            { message_id: 'due', business_id: 'b', sender_user_id: 'm1', kind: 'reminder', title: 'Stocktake', body: 'Tomorrow 7am', audience: { type: 'all' }, requires_ack: true, status: 'scheduled', send_at: '2026-09-28T00:00:00Z' },
            { message_id: 'later', business_id: 'b', sender_user_id: 'm1', kind: 'reminder', title: 'Later', body: 'x', audience: { type: 'all' }, requires_ack: false, status: 'scheduled', send_at: '2026-10-01T00:00:00Z' },
            { message_id: 'gone', business_id: 'b', sender_user_id: 'm1', kind: 'reminder', title: 'Cancelled', body: 'x', audience: { type: 'all' }, requires_ack: false, status: 'cancelled', send_at: '2026-09-27T00:00:00Z' },
        ],
        employees: [
            { employee_id: 'E1', user_id: 'u1', role: 'employee', status: 'active', business_id: 'b' },
            { employee_id: 'M1', user_id: 'm1', role: 'manager', status: 'active', business_id: 'b' },
        ],
        users: [{ user_id: 'm1', role: 'manager', business_id: 'b' }],
        recipients: [] as Row[],
    });

    it('sends only due, still-scheduled messages, to everyone but the sender', async () => {
        const state = setup();
        const res = await dispatchDueMessages(fakeDb(state), new Date('2026-09-28T00:05:00Z'));
        expect(res).toEqual({ sent: 1, failed: 0 });
        expect(state.messages.find(m => m.message_id === 'due')).toMatchObject({ status: 'sent', recipient_count: 1 });
        expect(state.messages.find(m => m.message_id === 'later')!.status).toBe('scheduled');
        expect(state.messages.find(m => m.message_id === 'gone')!.status).toBe('cancelled');
        expect(state.recipients.map(r => r.user_id)).toEqual(['u1']);
        expect(notify.calls).toHaveLength(1);
        expect(notify.calls[0]).toMatchObject({ type: 'STAFF_MESSAGE', user_ids: ['u1'], entity_id: 'due', entity_type: 'staff_message:reminder', title: 'Reminder: Stocktake' });
        expect(notify.calls[0].message).toMatch(/acknowledge/);
    });

    it('a second run does not send it again', async () => {
        const state = setup();
        await dispatchDueMessages(fakeDb(state), new Date('2026-09-28T00:05:00Z'));
        const again = await dispatchDueMessages(fakeDb(state), new Date('2026-09-28T00:10:00Z'));
        expect(again).toEqual({ sent: 0, failed: 0 });
        expect(notify.calls).toHaveLength(1);
    });
});

describe("edit and remind rules", () => {
    it("a sent edit keeps only type and wording, and validates them", () => {
        const r = validateSentEdit({ kind: "instruction", title: " New title ", body: "New body", audience: { type: "people", employee_ids: ["X"] }, requires_ack: true });
        expect(r).toEqual({ ok: true, value: { kind: "instruction", title: "New title", body: "New body" } });
        expect(validateSentEdit({ kind: "instruction", title: "", body: "x" }).ok).toBe(false);
    });

    it("remind nudges who has not read, or not acknowledged when that is required", () => {
        const receipts = [
            { user_id: "a", read_at: null, acknowledged_at: null },
            { user_id: "b", read_at: "t", acknowledged_at: null },
            { user_id: "c", read_at: "t", acknowledged_at: "t" },
        ];
        expect(remindTargets(receipts, false).map(r => r.user_id)).toEqual(["a"]);
        expect(remindTargets(receipts, true).map(r => r.user_id)).toEqual(["a", "b"]);
    });

    it("remind waits 15 minutes between nudges", () => {
        const now = new Date("2026-09-30T10:00:00Z");
        expect(remindWaitMinutes(null, now)).toBe(0);
        expect(remindWaitMinutes("2026-09-30T09:50:00Z", now)).toBe(5);
        expect(remindWaitMinutes("2026-09-30T09:45:00Z", now)).toBe(0);
    });
});
