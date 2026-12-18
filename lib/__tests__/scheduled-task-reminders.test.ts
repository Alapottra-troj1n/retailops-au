/* eslint-disable @typescript-eslint/no-explicit-any -- an in-memory stand-in for the Supabase client */
import { describe, it, expect, beforeEach } from 'vitest';
import {
    finalAlertDue,
    monthlyDailyOwnerReminderDue,
    monthlyStaffReminderDue,
    overdueAlertDue,
    sendSharedTaskReminders,
    staffReminderDue,
    type ReminderTask,
} from '@/lib/scheduled-task-reminders';

/**
 * Shared timed checks remind everyone on shift until done, alert the owner
 * once when overdue and once at the end of the day (Task_Scheduling_Plan.md
 * phase 3, agreed 2026-12-17). Business timezone UTC so local = UTC here.
 */

const DATE = '2027-03-10';
const at = (hhmm: string) => new Date(`${DATE}T${hhmm}:00Z`);
const TASK: ReminderTask = {
    shop_task_id: 'st', business_id: 'b', task_text: 'Fridge check', kind: 'timed', status: 'pending',
    period_key: DATE, occurrence_key: '12:00', due_local: `${DATE}T12:00:00`, overdue_local: `${DATE}T12:15:00`,
    remind_every_minutes: 15, last_reminded_at: null, overdue_alerted_at: null, final_alerted_at: null,
};

describe('reminder rules', () => {
    it('staff: from the due time, then every N minutes, until done', () => {
        expect(staffReminderDue(TASK, at('11:50').getTime(), 'UTC')).toBe(false);
        expect(staffReminderDue(TASK, at('12:00').getTime(), 'UTC')).toBe(true);
        const sent = { ...TASK, last_reminded_at: at('12:00').toISOString() };
        expect(staffReminderDue(sent, at('12:10').getTime(), 'UTC')).toBe(false);
        expect(staffReminderDue(sent, at('12:15').getTime(), 'UTC')).toBe(true);
        expect(staffReminderDue({ ...sent, status: 'done' }, at('13:00').getTime(), 'UTC')).toBe(false);
    });

    it('owner: one overdue alert at due + 15, and one when the last shift has ended', () => {
        expect(overdueAlertDue(TASK, `${DATE}T12:14:00`)).toBe(false);
        expect(overdueAlertDue(TASK, `${DATE}T12:15:00`)).toBe(true);
        expect(overdueAlertDue({ ...TASK, overdue_alerted_at: 'x' }, `${DATE}T13:00:00`)).toBe(false);
        expect(finalAlertDue(TASK, `${DATE}T18:59:00`, `${DATE}T19:00:00`)).toBe(false);
        expect(finalAlertDue(TASK, `${DATE}T19:00:00`, `${DATE}T19:00:00`)).toBe(true);
        expect(finalAlertDue({ ...TASK, final_alerted_at: 'x' }, `${DATE}T20:00:00`, `${DATE}T19:00:00`)).toBe(false);
        expect(finalAlertDue(TASK, `${DATE}T20:00:00`, null)).toBe(false);
    });
});

// ── The sender, against an in-memory database ───────────────────────────────
let tables: Record<string, any[]>;
const sent: any[] = [];
const notify = async (p: any) => { sent.push(p); };

const client = {
    from(table: string) {
        const rows = (tables[table] ||= []);
        let op: 'select' | 'update' = 'select';
        let payload: any = null;
        let columns = '';
        let limit = Infinity;
        let orderDesc: string | null = null;
        const filters: ((r: any) => boolean)[] = [];
        const q: any = {
            select: (c = '*') => { columns = c; return q; },
            update: (p: any) => { op = 'update'; payload = p; return q; },
            eq: (c: string, v: any) => { filters.push(r => r[c] === v); return q; },
            is: (c: string, v: any) => { filters.push(r => (r[c] ?? null) === v); return q; },
            in: (c: string, vs: any[]) => { filters.push(r => vs.includes(r[c])); return q; },
            gte: (c: string, v: any) => { filters.push(r => String(r[c]) >= String(v)); return q; },
            lte: (c: string, v: any) => { filters.push(r => String(r[c]) <= String(v)); return q; },
            order: (c: string, o?: { ascending?: boolean }) => { if (o?.ascending === false) orderDesc = c; return q; },
            limit: (n: number) => { limit = n; return q; },
            then(res: any, rej: any) {
                let hit = rows.filter(r => filters.every(f => f(r)));
                if (op === 'update') { hit.forEach(r => Object.assign(r, payload)); return Promise.resolve({ data: hit.map(r => ({ ...r })), error: null }).then(res, rej); }
                if (orderDesc) hit = [...hit].sort((a, b) => String(b[orderDesc!]).localeCompare(String(a[orderDesc!])));
                hit = hit.slice(0, limit);
                if (table === 'ShiftChecklistItem' && columns.includes('Shift:shift_id')) {
                    hit = hit.map(c => {
                        const s = tables.Shift.find(x => x.shift_id === c.shift_id);
                        const e = s && tables.Employee.find(x => x.employee_id === s.employee_id);
                        return { ...c, Shift: s ? { ...s, Employee: e ? { user_id: e.user_id } : null } : null };
                    });
                }
                return Promise.resolve({ data: hit.map(r => ({ ...r })), error: null }).then(res, rej);
            },
        };
        return q;
    },
};

const shift = (id: string, emp: string, start: string, end: string) =>
    ({ shift_id: id, business_id: 'b', employee_id: emp, shift_status: 'published', shift_date: DATE, start_time: `${DATE}T${start}:00`, end_time: `${DATE}T${end}:00` });

beforeEach(() => {
    sent.length = 0;
    tables = {
        Business: [{ business_id: 'b', timezone: 'UTC' }],
        ShopTask: [{ ...TASK }],
        Shift: [shift('sam', 'e-sam', '07:00', '11:30'), shift('alex', 'e-alex', '11:00', '19:00'), shift('kim', 'e-kim', '09:00', '17:00')],
        Employee: [{ employee_id: 'e-sam', user_id: 'u-sam' }, { employee_id: 'e-alex', user_id: 'u-alex' }, { employee_id: 'e-kim', user_id: 'u-kim' }],
        ShiftChecklistItem: [{ shop_task_id: 'st', shift_id: 'alex' }, { shop_task_id: 'st', shift_id: 'kim' }],
        AttendanceLog: [
            { employee_id: 'e-alex', event_type: 'CLOCK_IN', timestamp: `${DATE}T10:58:00.000Z` },
            { employee_id: 'e-kim', event_type: 'CLOCK_IN', timestamp: `${DATE}T08:57:00.000Z` },
        ],
        User: [{ user_id: 'u-owner', business_id: 'b', role: 'owner' }, { user_id: 'u-mgr', business_id: 'b', role: 'manager' }, { user_id: 'u-alex', business_id: 'b', role: 'employee' }],
    };
});
const run = (hhmm: string) => sendSharedTaskReminders(client, notify, at(hhmm));

describe('sending shared check reminders', () => {
    it('reminds everyone clocked in on a shift carrying it — once per interval', async () => {
        expect(await run('11:55')).toMatchObject({ staff: 0, overdue: 0, final: 0 });
        expect(await run('12:00')).toMatchObject({ staff: 2 });
        expect(sent.map(n => n.user_ids[0]).sort()).toEqual(['u-alex', 'u-kim']);
        expect(sent[0]).toMatchObject({ type: 'SHOP_TASK_DUE', title: '⏰ Check due now', entity_id: 'st' });
        expect(sent[0].message).toMatch(/Fridge check \(12:00 pm\) is due/);
        expect(await run('12:05')).toMatchObject({ staff: 0 });
        expect(await run('12:10')).toMatchObject({ staff: 0 });
    });

    it('at due + 15: staff reminded again ("overdue"), and the owner and managers alerted once', async () => {
        await run('12:00');
        sent.length = 0;
        expect(await run('12:15')).toMatchObject({ staff: 2, overdue: 1, final: 0 });
        const alert = sent.find(n => n.type === 'SHOP_TASK_OVERDUE');
        expect(alert.user_ids.sort()).toEqual(['u-mgr', 'u-owner']);
        expect(sent.find(n => n.type === 'SHOP_TASK_DUE').title).toBe('⏰ Check overdue');
        expect((await run('12:20')).overdue).toBe(0);
    });

    it('the end-of-day alert comes once, after the last shift ends', async () => {
        await run('12:15');
        expect((await run('18:55')).final).toBe(0);
        expect((await run('19:00')).final).toBe(1);
        expect((await run('19:05')).final).toBe(0);
    });

    it('stops the moment someone ticks it', async () => {
        await run('12:00');
        tables.ShopTask[0].status = 'done';
        sent.length = 0;
        expect(await run('12:30')).toMatchObject({ staff: 0, overdue: 0, final: 0 });
        expect(sent).toEqual([]);
    });

    it('nobody clocked in: no staff reminders, but the owner still hears it is overdue', async () => {
        tables.AttendanceLog = [];
        expect(await run('12:15')).toMatchObject({ staff: 0, overdue: 1, final: 0 });
    });

    it('someone who clocked out is not reminded', async () => {
        tables.AttendanceLog.push({ employee_id: 'e-kim', event_type: 'CLOCK_OUT', timestamp: `${DATE}T11:45:00.000Z` });
        await run('12:00');
        expect(sent.map(n => n.user_ids[0])).toEqual(['u-alex']);
    });

    it('two overlapping runs never send twice', async () => {
        const [a, b] = await Promise.all([run('12:15'), run('12:15')]);
        expect(a.staff + b.staff).toBe(2);
        expect(a.overdue + b.overdue).toBe(1);
    });
});

describe('monthly deadline tasks', () => {
    const MONTH: ReminderTask = {
        ...TASK, shop_task_id: 'mt', kind: 'monthly', task_text: 'Deep-clean the coffee machine', source_template_id: 'tpl-month',
        period_key: '2027-03', occurrence_key: 'month', due_local: '2027-03-15T17:00:00', overdue_local: '2027-03-15T17:00:00',
    };
    const on = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00Z`);
    const resynced: string[] = [];
    const runM = (date: string, hhmm: string) =>
        sendSharedTaskReminders(client, notify, on(date, hhmm), async (_b, tpl) => { resynced.push(tpl); });

    beforeEach(() => {
        resynced.length = 0;
        // Alex works 11:00–19:00 every day and is clocked in.
        const days = ['2027-03-13', '2027-03-14', '2027-03-15', '2027-03-16', '2027-03-17'];
        tables.ShopTask = [{ ...MONTH }];
        tables.Shift = days.map(d => ({ shift_id: `alex-${d}`, business_id: 'b', employee_id: 'e-alex', shift_status: 'published', shift_date: d, start_time: `${d}T11:00:00`, end_time: `${d}T19:00:00` }));
        tables.ShiftChecklistItem = days.map(d => ({ shop_task_id: 'mt', shift_id: `alex-${d}` }));
        tables.AttendanceLog = days.map(d => ({ employee_id: 'e-alex', event_type: 'CLOCK_IN', timestamp: `${d}T10:58:00.000Z` }));
    });

    it('rules: staff reminded on the last 2 days only, once a day, before the deadline', () => {
        expect(monthlyStaffReminderDue(MONTH, '2027-03-13T12:00:00', 'UTC')).toBe(false);
        expect(monthlyStaffReminderDue(MONTH, '2027-03-14T12:00:00', 'UTC')).toBe(true);
        expect(monthlyStaffReminderDue({ ...MONTH, last_reminded_at: '2027-03-14T12:00:00.000Z' }, '2027-03-14T15:00:00', 'UTC')).toBe(false);
        expect(monthlyStaffReminderDue({ ...MONTH, last_reminded_at: '2027-03-14T12:00:00.000Z' }, '2027-03-15T12:00:00', 'UTC')).toBe(true);
        expect(monthlyStaffReminderDue(MONTH, '2027-03-15T17:00:00', 'UTC')).toBe(false);
    });

    it('rules: after the overdue alert, the owner gets one a day from 9 am', () => {
        const alerted = { ...MONTH, overdue_alerted_at: '2027-03-15T17:00:00.000Z' };
        expect(monthlyDailyOwnerReminderDue(alerted, '2027-03-15T20:00:00', 'UTC')).toBe(false);
        expect(monthlyDailyOwnerReminderDue(alerted, '2027-03-16T08:59:00', 'UTC')).toBe(false);
        expect(monthlyDailyOwnerReminderDue(alerted, '2027-03-16T09:00:00', 'UTC')).toBe(true);
        expect(monthlyDailyOwnerReminderDue({ ...alerted, final_alerted_at: '2027-03-16T09:00:00.000Z' }, '2027-03-16T15:00:00', 'UTC')).toBe(false);
        expect(monthlyDailyOwnerReminderDue({ ...alerted, final_alerted_at: '2027-03-16T09:00:00.000Z' }, '2027-03-17T09:05:00', 'UTC')).toBe(true);
    });

    it('sends: last 2 days to staff, overdue alert + carry-over, then daily to the owner', async () => {
        expect((await runM('2027-03-13', '12:00')).monthly).toBe(0);
        expect((await runM('2027-03-14', '12:00')).monthly).toBe(1);
        expect(sent.at(-1)).toMatchObject({ type: 'SHOP_TASK_DUE', title: '📅 Monthly task due soon', user_ids: ['u-alex'] });
        expect(sent.at(-1).message).toMatch(/Deep-clean the coffee machine \(due 15 Mar, 5:00 pm\)/);
        expect((await runM('2027-03-14', '15:00')).monthly).toBe(0);
        expect((await runM('2027-03-15', '12:00')).monthly).toBe(1);

        const overdue = await runM('2027-03-15', '17:00');
        expect(overdue.overdue).toBe(1);
        expect(sent.at(-1)).toMatchObject({ type: 'SHOP_TASK_OVERDUE', title: '⚠️ Monthly task overdue' });
        expect(resynced).toEqual(['tpl-month']);

        expect((await runM('2027-03-16', '08:30')).monthly).toBe(0);
        expect((await runM('2027-03-16', '09:00')).monthly).toBe(1);
        expect(sent.at(-1).title).toBe('📅 Monthly task still overdue');
        expect((await runM('2027-03-16', '14:00')).monthly).toBe(0);
        expect((await runM('2027-03-17', '09:05')).monthly).toBe(1);

        tables.ShopTask[0].status = 'done';
        expect((await runM('2027-03-18', '09:05')).monthly).toBe(0);
    });
});
