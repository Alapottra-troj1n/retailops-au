import { describe, it, expect, vi } from 'vitest';

// training-reminders pulls in the notification and database helpers; the
// tests below only exercise its pure functions.
vi.mock('@/lib/notifications', () => ({ createNotification: vi.fn() }));
vi.mock('@/lib/staff-messages', () => ({ loadCandidates: vi.fn() }));

import {
    addMonths,
    assignmentStatus,
    effectiveDueDate,
    gradeQuiz,
    isForRole,
    localDate,
    publicQuiz,
    refresherDate,
    validateItemInput,
    validatePackInput,
    validateQuiz,
} from '@/lib/training-rules';
import { isReminderTick, pickReminders } from '@/lib/training-reminders';

const TODAY = '2026-11-05';
const video = { title: 'Till', content_type: 'video', url: 'https://youtu.be/abcdefg' };

describe('validateQuiz', () => {
    const good = { question: 'Short till?', options: ['Tell a manager', 'Ignore it'], answer: 0 };

    it('accepts a well-formed quiz and treats none as no quiz', () => {
        expect(validateQuiz([good])).toEqual({ ok: true, value: [good] });
        expect(validateQuiz(null)).toEqual({ ok: true, value: null });
        expect(validateQuiz([])).toEqual({ ok: true, value: null });
    });

    it('needs wording, two answers, no blanks and a right answer', () => {
        expect(validateQuiz([{ ...good, question: ' ' }]).ok).toBe(false);
        expect(validateQuiz([{ ...good, options: ['Only one'] }]).ok).toBe(false);
        expect(validateQuiz([{ ...good, options: ['A', ''] }]).ok).toBe(false);
        expect(validateQuiz([{ ...good, answer: 2 }]).ok).toBe(false);
        expect(validateQuiz([{ ...good, answer: null }]).ok).toBe(false);
    });

    it('caps the number of questions', () => {
        expect(validateQuiz(Array.from({ length: 21 }, () => good)).ok).toBe(false);
    });
});

describe('validateItemInput — 055 fields', () => {
    it('defaults the new fields', () => {
        const r = validateItemInput(video);
        expect(r.ok && r.value).toMatchObject({ quiz: null, quiz_pass_percent: 80, retrain_months: null, is_sensitive: false });
    });

    it('accepts only the offered refresher intervals', () => {
        expect(validateItemInput({ ...video, retrain_months: 12 }).ok).toBe(true);
        expect(validateItemInput({ ...video, retrain_months: 5 }).ok).toBe(false);
    });

    it('checks the pass mark', () => {
        expect(validateItemInput({ ...video, quiz_pass_percent: 0 }).ok).toBe(false);
        expect(validateItemInput({ ...video, quiz_pass_percent: 101 }).ok).toBe(false);
    });
});

describe('validatePackInput — auto-assign', () => {
    it('reads auto_assign and checks the days to finish', () => {
        const base = { name: 'Onboarding', item_ids: ['i1'] };
        const r = validatePackInput({ ...base, auto_assign: true, auto_due_days: 14 });
        expect(r.ok && r.value).toMatchObject({ auto_assign: true, auto_due_days: 14 });
        expect(validatePackInput({ ...base, auto_due_days: 0 }).ok).toBe(false);
        expect(validatePackInput({ ...base, auto_due_days: 400 }).ok).toBe(false);
    });
});

describe('gradeQuiz / publicQuiz', () => {
    const quiz = [
        { question: 'A', options: ['x', 'y'], answer: 1 },
        { question: 'B', options: ['x', 'y', 'z'], answer: 2 },
    ];

    it('marks answers and lists the wrong ones', () => {
        expect(gradeQuiz(quiz, [1, 2], 80)).toEqual({ score: 100, passed: true, wrong: [] });
        expect(gradeQuiz(quiz, [1, 0], 80)).toEqual({ score: 50, passed: false, wrong: [1] });
        expect(gradeQuiz(quiz, [1, 0], 50)).toMatchObject({ passed: true });
    });

    it('counts a missing or non-number answer as wrong', () => {
        expect(gradeQuiz(quiz, [1], 80).wrong).toEqual([1]);
        expect(gradeQuiz(quiz, ['1', 2], 80).wrong).toEqual([0]);
        expect(gradeQuiz(quiz, 'nonsense', 80).score).toBe(0);
    });

    it('never sends the right answer to staff', () => {
        expect(publicQuiz(quiz)).toEqual([
            { question: 'A', options: ['x', 'y'] },
            { question: 'B', options: ['x', 'y', 'z'] },
        ]);
        expect(JSON.stringify(publicQuiz(quiz))).not.toContain('answer');
    });
});

describe('refreshers', () => {
    const yearly = { retrain_months: 12 };
    const done = (completed_at: string) => ({ status: 'completed' as const, due_date: null, completed_at });

    it('adds months, clamping to the end of the month', () => {
        expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
        expect(addMonths('2028-01-31', 1)).toBe('2028-02-29');
        expect(addMonths('2026-11-05', 12)).toBe('2027-11-05');
        expect(addMonths('2026-11-05', 3)).toBe('2027-02-05');
    });

    it('uses the business-local completion date', () => {
        // 9am in Sydney on 5 Nov is still 4 Nov in UTC.
        expect(localDate('2026-11-04T22:00:00Z', 'Australia/Sydney')).toBe('2026-11-05');
        expect(refresherDate(done('2026-11-04T22:00:00Z'), yearly, 'Australia/Sydney')).toBe('2027-11-05');
    });

    it('is completed, then refresher due two weeks out, then overdue', () => {
        const a = done('2025-11-20T00:00:00Z'); // runs out 2026-11-20
        expect(assignmentStatus(a, '2026-11-05', yearly)).toBe('completed');
        expect(assignmentStatus(a, '2026-11-06', yearly)).toBe('refresher_due');
        expect(assignmentStatus(a, '2026-11-20', yearly)).toBe('refresher_due');
        expect(assignmentStatus(a, '2026-11-21', yearly)).toBe('overdue');
    });

    it('leaves items without a refresher completed for good', () => {
        expect(assignmentStatus(done('2020-01-01T00:00:00Z'), TODAY, { retrain_months: null })).toBe('completed');
        expect(assignmentStatus(done('2020-01-01T00:00:00Z'), TODAY)).toBe('completed');
    });

    it('reports the refresher date as the due date once done', () => {
        expect(effectiveDueDate(done('2025-11-20T00:00:00Z'), yearly)).toBe('2026-11-20');
        expect(effectiveDueDate({ status: 'not_started', due_date: '2026-12-01', completed_at: null }, yearly)).toBe('2026-12-01');
        expect(effectiveDueDate(done('2025-11-20T00:00:00Z'), undefined)).toBeNull();
    });
});

describe('isForRole — sensitive', () => {
    const person = { employee_id: 'e1', role: 'employee', custom_role_ids: [] };

    it('is never "everyone"', () => {
        expect(isForRole({ roles: [], custom_role_ids: [], is_sensitive: true }, person)).toBe(false);
        expect(isForRole({ roles: ['employee'], custom_role_ids: [], is_sensitive: true }, person)).toBe(true);
        expect(isForRole({ roles: [], custom_role_ids: [] }, person)).toBe(true);
    });
});

describe('pickReminders', () => {
    const NOW = Date.parse('2026-11-05T00:00:00Z');
    const items = new Map([
        ['plain', { retrain_months: null, is_active: true }],
        ['yearly', { retrain_months: 12, is_active: true }],
        ['hidden', { retrain_months: null, is_active: false }],
    ]);
    const row = (over: Record<string, unknown>) => ({
        assignment_id: String(Math.random()), item_id: 'plain', employee_id: 'e1', pack_id: null,
        assigned_date: '2026-10-01', due_date: '2026-11-01', status: 'not_started' as const,
        completed_at: null, assigned_by: 'u', signed_off_by: null, signed_off_at: null, ...over,
    });

    it('tells about a newly overdue item once, and managers hear about it', () => {
        const fresh = row({});
        const r = pickReminders([fresh], items, TODAY, NOW);
        expect(r.overdue).toEqual([fresh]);
        expect(r.firstOverdue).toEqual([fresh]);
    });

    it('repeats a still-overdue item weekly, without telling managers again', () => {
        const yesterday = row({ overdue_notified_at: '2026-11-04T00:00:00Z' });
        const lastWeek = row({ overdue_notified_at: '2026-10-28T00:00:00Z' });
        const r = pickReminders([yesterday, lastWeek], items, TODAY, NOW);
        expect(r.overdue).toEqual([lastWeek]);
        expect(r.firstOverdue).toEqual([]);
    });

    it('tells about a due refresher once per completion', () => {
        const due = row({ item_id: 'yearly', status: 'completed', completed_at: '2025-11-10T00:00:00Z', due_date: null });
        const told = { ...due, refresher_notified_at: '2026-11-01T00:00:00Z' };
        const toldLastRound = { ...due, refresher_notified_at: '2025-10-01T00:00:00Z' };
        expect(pickReminders([due], items, TODAY, NOW).refresher).toEqual([due]);
        expect(pickReminders([told], items, TODAY, NOW).refresher).toEqual([]);
        expect(pickReminders([toldLastRound], items, TODAY, NOW).refresher).toEqual([toldLastRound]);
    });

    it('ignores inactive items and training that is not due', () => {
        expect(pickReminders([row({ item_id: 'hidden' }), row({ due_date: '2026-12-01' })], items, TODAY, NOW).overdue).toEqual([]);
    });
});

describe('isReminderTick', () => {
    it('acts in the first five minutes of daytime hours only', () => {
        expect(isReminderTick('2026-11-05T09:00:00')).toBe(true);
        expect(isReminderTick('2026-11-05T09:04:00')).toBe(true);
        expect(isReminderTick('2026-11-05T09:05:00')).toBe(false);
        expect(isReminderTick('2026-11-05T08:00:00')).toBe(false);
        expect(isReminderTick('2026-11-05T20:02:00')).toBe(true);
        expect(isReminderTick('2026-11-05T21:00:00')).toBe(false);
    });
});
