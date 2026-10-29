import { describe, it, expect, beforeEach } from 'vitest';
import {
    describeInterval,
    isTaskReminderDue,
    normaliseTaskReminderSettings,
    sendTaskReminders,
    taskReminderMessage,
    validateTaskReminderSettings,
} from '@/lib/task-reminders';

/**
 * Repeat reminders for unfinished shift tasks (migration 049).
 */

const MIN = 60_000;

describe('the rules (pure)', () => {
    const start = Date.parse('2026-09-27T23:00:00Z');

    it('first reminder one interval after the start', () => {
        expect(isTaskReminderDue({ nowMs: start + 30 * MIN, shiftStartMs: start, lastSentMs: null, intervalMinutes: 60 })).toBe(false);
        expect(isTaskReminderDue({ nowMs: start + 60 * MIN, shiftStartMs: start, lastSentMs: null, intervalMinutes: 60 })).toBe(true);
    });

    it('then one interval after the last one (the clock-in notice counts)', () => {
        const last = start + 70 * MIN;
        expect(isTaskReminderDue({ nowMs: last + 30 * MIN, shiftStartMs: start, lastSentMs: last, intervalMinutes: 60 })).toBe(false);
        expect(isTaskReminderDue({ nowMs: last + 60 * MIN, shiftStartMs: start, lastSentMs: last, intervalMinutes: 60 })).toBe(true);
    });

    it('a cron tick that fires a little early still sends on time', () => {
        expect(isTaskReminderDue({ nowMs: start + 59 * MIN, shiftStartMs: start, lastSentMs: null, intervalMinutes: 60 })).toBe(true);
    });

    it('follows the owner\'s interval', () => {
        expect(isTaskReminderDue({ nowMs: start + 60 * MIN, shiftStartMs: start, lastSentMs: null, intervalMinutes: 120 })).toBe(false);
        expect(isTaskReminderDue({ nowMs: start + 30 * MIN, shiftStartMs: start, lastSentMs: null, intervalMinutes: 30 })).toBe(true);
    });

    it('defaults to on, every hour — including before the migration', () => {
        expect(normaliseTaskReminderSettings(null)).toEqual({ task_reminders_enabled: true, task_reminder_interval_minutes: 60 });
        expect(normaliseTaskReminderSettings({ task_reminder_interval_minutes: 5 }).task_reminder_interval_minutes).toBe(60);
        expect(normaliseTaskReminderSettings({ task_reminders_enabled: false, task_reminder_interval_minutes: 90 }))
            .toEqual({ task_reminders_enabled: false, task_reminder_interval_minutes: 90 });
    });

    it('validates what the owner saves', () => {
        expect(validateTaskReminderSettings({ task_reminder_interval_minutes: 30 })).toEqual({ updates: { task_reminder_interval_minutes: 30 } });
        expect(validateTaskReminderSettings({ task_reminder_interval_minutes: 5 })).toHaveProperty('error');
        expect(validateTaskReminderSettings({ task_reminder_interval_minutes: 1000 })).toHaveProperty('error');
        expect(validateTaskReminderSettings({ task_reminders_enabled: 'yes' })).toHaveProperty('error');
        expect(validateTaskReminderSettings({})).toHaveProperty('error');
    });

    it('reads naturally', () => {
        expect(describeInterval(60)).toBe('1 hour');
        expect(describeInterval(120)).toBe('2 hours');
        expect(describeInterval(90)).toBe('90 minutes');
        expect(taskReminderMessage(1, 'morning')).toMatch(/1 task to finish on your morning shift/);
        expect(taskReminderMessage(3, null)).toMatch(/3 tasks to finish on your shift/);
    });
});

/* ── sendTaskReminders against a scripted fake ─────────────────────────── */

type Filters = Array<[string, unknown]>;

const world = {
    business: { business_id: 'biz-1', timezone: 'Australia/Sydney', task_reminders_enabled: true, task_reminder_interval_minutes: 60 } as Record<string, unknown>,
    businessColumnsMissing: false,
    shifts: [] as unknown[],
    pending: [] as Array<{ shift_id: string }>,
    lastReminder: null as { created_at: string } | null,
    lastClock: [] as Array<{ event_type: string }>,
    reads: [] as string[],
};

function query(table: string) {
    const filters: Filters = [];
    let columns = '';
    const result = () => {
        world.reads.push(table);
        if (table === 'Business') {
            if (world.businessColumnsMissing && columns.includes('task_reminder')) {
                return { data: null, error: { message: 'column Business.task_reminders_enabled does not exist' } };
            }
            return { data: [world.business], error: null };
        }
        if (table === 'Shift') return { data: world.shifts, error: null };
        if (table === 'ShiftChecklistItem') return { data: world.pending, error: null };
        if (table === 'notifications') return { data: world.lastReminder, error: null };
        if (table === 'AttendanceLog') return { data: world.lastClock, error: null };
        return { data: null, error: null };
    };
    const f = (name: string) => (c: string, v?: unknown) => { filters.push([`${name}:${c}`, v]); return q; };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const q: any = {
        select: (c: string) => { columns = c; return q; },
        eq: f('eq'), in: f('in'), not: f('not'), lte: f('lte'), gt: f('gt'), gte: f('gte'),
        order: () => q, limit: () => q,
        maybeSingle: () => Promise.resolve(result()),
        then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(result()).then(res, rej),
    };
    return q;
}
const client = { from: (t: string) => query(t) };

/** 28 Sep 2026, 10:00 Sydney — an hour into a 09:00–17:00 shift. */
const NOW = new Date('2026-09-28T00:00:00Z');
const SHIFT = {
    shift_id: 'sh-1', business_id: 'biz-1', employee_id: 'EMP-1', shift_type: 'morning',
    start_time: '2026-09-28T09:00:00', end_time: '2026-09-28T17:00:00', Employee: { user_id: 'u-1' },
};

let sent: Array<Record<string, unknown>> = [];
const notify = async (p: Record<string, unknown>) => { sent.push(p); };

beforeEach(() => {
    sent = [];
    world.business = { business_id: 'biz-1', timezone: 'Australia/Sydney', task_reminders_enabled: true, task_reminder_interval_minutes: 60 };
    world.businessColumnsMissing = false;
    world.shifts = [SHIFT];
    world.pending = [{ shift_id: 'sh-1' }, { shift_id: 'sh-1' }, { shift_id: 'sh-1' }];
    world.lastReminder = null;
    world.lastClock = [{ event_type: 'CLOCK_IN' }];
    world.reads = [];
});

describe('sendTaskReminders', () => {
    it('reminds a clocked-in person with tasks left, an interval into the shift', async () => {
        const res = await sendTaskReminders(client, notify, NOW);
        expect(res.sent).toBe(1);
        expect(sent[0]).toMatchObject({
            user_ids: ['u-1'], type: 'CHECKLIST_REMINDER', entity_id: 'sh-1', link_url: '/shifts?shiftId=sh-1',
        });
        expect(sent[0].message).toMatch(/3 tasks to finish on your morning shift/);
    });

    it('not again within the interval', async () => {
        world.lastReminder = { created_at: '2026-09-27T23:30:00Z' }; // 30 minutes ago
        expect((await sendTaskReminders(client, notify, NOW)).sent).toBe(0);
    });

    it('not when every task is done', async () => {
        world.pending = [];
        expect((await sendTaskReminders(client, notify, NOW)).sent).toBe(0);
    });

    it('not to someone who has not clocked in, or has clocked out', async () => {
        world.lastClock = [];
        expect((await sendTaskReminders(client, notify, NOW)).sent).toBe(0);
        world.lastClock = [{ event_type: 'CLOCK_OUT' }];
        expect((await sendTaskReminders(client, notify, NOW)).sent).toBe(0);
    });

    it('follows a longer interval set by the owner', async () => {
        world.business.task_reminder_interval_minutes = 120;
        expect((await sendTaskReminders(client, notify, NOW)).sent).toBe(0);
    });

    it('nothing at all when the owner turned it off', async () => {
        world.business.task_reminders_enabled = false;
        expect((await sendTaskReminders(client, notify, NOW)).sent).toBe(0);
        expect(world.reads).not.toContain('Shift');
    });

    it('works on the defaults before migration 049', async () => {
        world.businessColumnsMissing = true;
        expect((await sendTaskReminders(client, notify, NOW)).sent).toBe(1);
    });
});
