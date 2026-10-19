import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { NextRequest } from 'next/server';

/**
 * Manually entered compliance logs: who may add one, what a valid entry is,
 * and the route that saves it (app/api/compliance-reports/manual).
 *
 * The permission rule is the part that matters most: "Full access" on
 * Compliance, and nothing less. 'Add & edit' clears a plain 'write' need, so a
 * route asking for 'write' would quietly hand manual entry to a role the owner
 * stopped short of full access.
 */

// ── Fakes ────────────────────────────────────────────────────────────────────

let authUser: any = null;
/** business_id each id belongs to, for the tenant check. */
let owners: Record<string, string> = {};
const submitSpy = vi.fn();

vi.mock('@/lib/auth', () => ({
    getAuthUser: async () => authUser,
    requireRole: async () => authUser,
    getBusinessTimezone: async () => 'Australia/Sydney',
}));

// No request scope in a test: the add-on page lookup falls back to "not an add-on page".
vi.mock('next/headers', () => ({
    headers: async () => { throw new Error('no request scope'); },
}));

/** Submission rows the edit route can load, by id. */
let submissions: Record<string, any> = {};
const updateSpy = vi.fn();

function tenantQuery(table?: string) {
    const filters: Record<string, unknown> = {};
    const q: any = {
        select: () => q,
        eq: (c: string, v: unknown) => { filters[c] = v; return q; },
        in: () => q,
        maybeSingle: async () => {
            if (table === 'ComplianceSubmission') {
                const row = submissions[filters.submission_id as string];
                return { data: row && row.business_id === filters.business_id ? row : null, error: null };
            }
            const id = Object.entries(filters).find(([c]) => c !== 'business_id')?.[1] as string;
            return { data: owners[id] === filters.business_id ? { id } : null, error: null };
        },
        then: (res: any, rej: any) => Promise.resolve({ data: [], error: null }).then(res, rej),
    };
    return q;
}

vi.mock('@/lib/supabase/admin', () => ({
    createAdminClient: () => ({ from: (table: string) => tenantQuery(table) }),
}));

vi.mock('@/lib/supabase/server', () => ({
    createClient: async () => ({ from: (table: string) => tenantQuery(table) }),
}));

vi.mock('@/lib/compliance-engine', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/compliance-engine')>()),
    submitComplianceLog: (...args: unknown[]) => submitSpy(...args),
    updateManualComplianceLog: (...args: unknown[]) => updateSpy(...args),
}));

const notifySpy = vi.fn();
vi.mock('@/lib/compliance-notify', () => ({
    notifyOwnersOfSubmission: (...args: unknown[]) => notifySpy(...args),
}));

import {
    canAddManualComplianceLog, checkManualEntry, isSameBusinessDay, manualComplianceScope, manualLogEditProblem,
    MANUAL_MAX_AGE_DAYS, toDateTimeLocalValue,
} from '@/lib/compliance-manual';
import { POST, GET } from '@/app/api/compliance-reports/manual/route';
import { PATCH } from '@/app/api/compliance-reports/manual/[id]/route';

const BIZ = 'biz-1';
const NOW = new Date('2026-10-16T10:00:00.000Z');

function user(role: string, permissions?: Record<string, string>, extra: Record<string, unknown> = {}) {
    return { user_id: 'me-1', business_id: BIZ, role, permissions, first_name: 'Sam', last_name: 'Lee', ...extra };
}

async function post(body: Record<string, unknown>) {
    const req = { json: async () => body } as unknown as NextRequest;
    const res = await POST(req);
    return { status: res.status, body: (await res.json()) as any };
}

const validBody = () => ({
    template_id: 'tpl-1',
    values: [{ field_id: 'f-temp', value_text: '3' }],
    recorded_at: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    reason: 'Paper sheet from the morning delivery',
});

beforeEach(() => {
    authUser = null;
    owners = { 'tpl-1': BIZ, 'me-1': BIZ, 'staff-1': BIZ, 'tpl-other': 'biz-2', 'staff-other': 'biz-2' };
    submitSpy.mockReset();
    submitSpy.mockResolvedValue({ success: true, submission_id: 'sub-1', status: 'completed', isValid: true, errors: [] });
    notifySpy.mockReset();
    notifySpy.mockResolvedValue(undefined);
    submissions = {};
    updateSpy.mockReset();
    updateSpy.mockResolvedValue({ success: true, submission_id: 'sub-1', status: 'completed', isValid: true, errors: [] });
});

// ── Who may add one ──────────────────────────────────────────────────────────

describe('canAddManualComplianceLog', () => {
    it('lets owners and managers in, as for the rest of the module', () => {
        expect(canAddManualComplianceLog('owner', undefined)).toBe(true);
        expect(canAddManualComplianceLog('manager', undefined)).toBe(true);
    });

    it('lets a custom role in only at Full access on Compliance', () => {
        expect(canAddManualComplianceLog('custom', { compliance: 'write' })).toBe(true);
        expect(canAddManualComplianceLog('custom', { compliance: 'edit' })).toBe(false);
        expect(canAddManualComplianceLog('custom', { compliance: 'read' })).toBe(false);
        expect(canAddManualComplianceLog('custom', { compliance: 'none' })).toBe(false);
        expect(canAddManualComplianceLog('custom', {})).toBe(false);
    });

    it('does not count Full access on a different module', () => {
        expect(canAddManualComplianceLog('custom', { approvals: 'write', checklists: 'write' })).toBe(false);
    });

    it('keeps supervisors and staff out unless an add-on role grants Full access', () => {
        expect(canAddManualComplianceLog('supervisor', undefined)).toBe(false);
        expect(canAddManualComplianceLog('employee', undefined)).toBe(false);
        expect(canAddManualComplianceLog('supervisor', { compliance: 'write' })).toBe(true);
        expect(canAddManualComplianceLog('employee', { compliance: 'edit' })).toBe(false);
    });

    it('fails closed on a malformed matrix', () => {
        expect(canAddManualComplianceLog('custom', null)).toBe(false);
        expect(canAddManualComplianceLog('custom', { compliance: 'admin' } as any)).toBe(false);
        expect(canAddManualComplianceLog(undefined, undefined)).toBe(false);
    });
});

// ── What a valid entry is ────────────────────────────────────────────────────

describe('checkManualEntry', () => {
    const at = (msAgo: number) => new Date(NOW.getTime() - msAgo).toISOString();

    it('accepts a past time with a reason, trimming the reason', () => {
        const r = checkManualEntry({ recorded_at: at(3 * 60 * 60 * 1000), reason: '  Paper sheet  ' }, NOW);
        expect(r).toEqual({ ok: true, recordedAt: at(3 * 60 * 60 * 1000), reason: 'Paper sheet' });
    });

    it('requires a reason', () => {
        expect(checkManualEntry({ recorded_at: at(0), reason: '   ' }, NOW).ok).toBe(false);
        expect(checkManualEntry({ recorded_at: at(0) }, NOW).ok).toBe(false);
    });

    it('rejects a reason over the limit', () => {
        expect(checkManualEntry({ recorded_at: at(0), reason: 'x'.repeat(501) }, NOW).ok).toBe(false);
    });

    it('requires a valid time', () => {
        expect(checkManualEntry({ reason: 'r' }, NOW).ok).toBe(false);
        expect(checkManualEntry({ recorded_at: 'not a date', reason: 'r' }, NOW).ok).toBe(false);
        expect(checkManualEntry({ recorded_at: 12345, reason: 'r' }, NOW).ok).toBe(false);
    });

    it('refuses a future time, allowing a few minutes of clock drift', () => {
        expect(checkManualEntry({ recorded_at: at(-2 * 60 * 1000), reason: 'r' }, NOW).ok).toBe(true);
        expect(checkManualEntry({ recorded_at: at(-60 * 60 * 1000), reason: 'r' }, NOW).ok).toBe(false);
    });

    it(`refuses anything older than ${MANUAL_MAX_AGE_DAYS} days`, () => {
        const day = 24 * 60 * 60 * 1000;
        expect(checkManualEntry({ recorded_at: at((MANUAL_MAX_AGE_DAYS - 1) * day), reason: 'r' }, NOW).ok).toBe(true);
        expect(checkManualEntry({ recorded_at: at((MANUAL_MAX_AGE_DAYS + 1) * day), reason: 'r' }, NOW).ok).toBe(false);
    });
});

describe('toDateTimeLocalValue', () => {
    it('formats in local time, as a datetime-local input expects', () => {
        expect(toDateTimeLocalValue(new Date(2026, 0, 5, 7, 3))).toBe('2026-01-05T07:03');
    });
});

// ── The route ────────────────────────────────────────────────────────────────

describe('POST /api/compliance-reports/manual', () => {
    it('refuses someone not signed in', async () => {
        expect((await post(validBody())).status).toBe(401);
        expect(submitSpy).not.toHaveBeenCalled();
    });

    it('refuses a custom role with only Add & edit on Compliance', async () => {
        authUser = user('custom', { compliance: 'edit' });
        expect((await post(validBody())).status).toBe(401);
        expect(submitSpy).not.toHaveBeenCalled();
    });

    it('refuses supervisors without a Full-access add-on', async () => {
        authUser = user('supervisor');
        expect((await post(validBody())).status).toBe(401);
        expect(submitSpy).not.toHaveBeenCalled();
    });

    it('lets a custom role with Full access on Compliance add a log', async () => {
        authUser = user('custom', { compliance: 'write' });
        const res = await post(validBody());
        expect(res.status).toBe(201);
        expect(submitSpy).toHaveBeenCalledTimes(1);
    });

    it('lets a supervisor holding a Full-access add-on add a log', async () => {
        authUser = user('supervisor', { compliance: 'write' });
        expect((await post(validBody())).status).toBe(201);
    });

    it('passes the manual details to the engine, never linked to a shift', async () => {
        authUser = user('manager');
        const body = { ...validBody(), recorded_for: 'staff-1' };
        expect((await post(body)).status).toBe(201);

        const params = submitSpy.mock.calls[0][0];
        expect(params).toMatchObject({
            template_id: 'tpl-1',
            user_id: 'staff-1',
            business_id: BIZ,
            shift_id: null,
            checklist_item_id: null,
            manual: { entered_by: 'me-1', recorded_at: body.recorded_at, reason: body.reason },
        });
    });

    it('tells the owners a log was added manually, as a form submission does', async () => {
        authUser = user('manager');
        await post({ ...validBody(), recorded_for: 'staff-1' });

        expect(notifySpy).toHaveBeenCalledTimes(1);
        expect(notifySpy.mock.calls[0][0]).toMatchObject({
            businessId: BIZ,
            actorUserId: 'me-1',
            submissionId: 'sub-1',
            outOfRange: 0,
            manual: expect.any(Object),
        });
    });

    it('still saves the log when the owner notification fails', async () => {
        authUser = user('owner');
        notifySpy.mockRejectedValueOnce(new Error('push service down'));
        expect((await post(validBody())).status).toBe(201);
    });

    it('records the reading as the caller’s own when no one else is named', async () => {
        authUser = user('owner');
        await post(validBody());
        expect(submitSpy.mock.calls[0][0].user_id).toBe('me-1');
    });

    it('requires a reason and a sensible time', async () => {
        authUser = user('owner');
        expect((await post({ ...validBody(), reason: '' })).status).toBe(400);
        expect((await post({ ...validBody(), recorded_at: new Date(Date.now() + 86_400_000).toISOString() })).status).toBe(400);
        expect((await post({ ...validBody(), values: [] })).status).toBe(400);
        expect(submitSpy).not.toHaveBeenCalled();
    });

    it('refuses a template or a person from another business', async () => {
        authUser = user('owner');
        expect((await post({ ...validBody(), template_id: 'tpl-other' })).status).toBe(403);
        expect((await post({ ...validBody(), recorded_for: 'staff-other' })).status).toBe(403);
        expect(submitSpy).not.toHaveBeenCalled();
    });

    it('reports the engine’s refusal, such as a missing signature, as an error', async () => {
        authUser = user('owner');
        submitSpy.mockRejectedValueOnce(new Error('This compliance log requires your signature before it can be submitted.'));
        const res = await post(validBody());
        expect(res.status).toBe(500);
        expect(res.body.error).toMatch(/signature/);
    });
});

describe('GET /api/compliance-reports/manual', () => {
    it('is gated the same way as POST', async () => {
        authUser = user('custom', { compliance: 'edit' });
        expect((await GET()).status).toBe(401);

        authUser = user('custom', { compliance: 'write' });
        expect((await GET()).status).toBe(200);
    });
});

// ── Staff: their own reading, today only ─────────────────────────────────────
// NOW is 21:00 on Fri 16 Oct in Sydney (AEDT, UTC+11). Sydney midnight that
// morning was 2026-10-15T13:00Z.

describe('manualComplianceScope', () => {
    it('gives owners, managers and Compliance Full access the any-person scope', () => {
        expect(manualComplianceScope('owner', undefined)).toBe('any');
        expect(manualComplianceScope('manager', undefined)).toBe('any');
        expect(manualComplianceScope('custom', { compliance: 'write' })).toBe('any');
        expect(manualComplianceScope('employee', { compliance: 'write' })).toBe('any');
    });

    it('gives plain staff their own scope', () => {
        expect(manualComplianceScope('employee', undefined)).toBe('own');
        expect(manualComplianceScope('employee', { compliance: 'edit' })).toBe('own');
    });

    it('gives supervisors and partial custom roles nothing', () => {
        expect(manualComplianceScope('supervisor', undefined)).toBeNull();
        expect(manualComplianceScope('custom', { compliance: 'edit' })).toBeNull();
        expect(manualComplianceScope(undefined, undefined)).toBeNull();
    });
});

describe('checkManualEntry — today only', () => {
    const TZ = 'Australia/Sydney';

    it('accepts any time since midnight in the business timezone', () => {
        expect(checkManualEntry({ recorded_at: '2026-10-15T13:30:00.000Z', reason: 'r' }, NOW, { todayOnlyIn: TZ }).ok).toBe(true);
    });

    it('refuses yesterday by the business clock, even within 24 hours', () => {
        const r = checkManualEntry({ recorded_at: '2026-10-15T12:30:00.000Z', reason: 'r' }, NOW, { todayOnlyIn: TZ });
        expect(r.ok).toBe(false);
        // The same time is fine without the option: managers keep 90 days.
        expect(checkManualEntry({ recorded_at: '2026-10-15T12:30:00.000Z', reason: 'r' }, NOW).ok).toBe(true);
    });

    it('compares dates in the business timezone, not UTC', () => {
        expect(isSameBusinessDay('2026-10-15T14:00:00.000Z', NOW, TZ)).toBe(true);
        expect(isSameBusinessDay('2026-10-15T14:00:00.000Z', NOW, 'UTC')).toBe(false);
    });
});

describe('manualLogEditProblem', () => {
    const TZ = 'Australia/Sydney';
    const mine = (over: Record<string, unknown> = {}) => ({
        is_manual: true,
        status: 'completed',
        user_id: 'me-1',
        entered_by: 'me-1',
        entered_at: '2026-10-16T08:00:00.000Z',
        approvals: [],
        ...over,
    });

    it('lets staff correct their own manual log on the day they entered it', () => {
        expect(manualLogEditProblem(mine(), 'me-1', 'own', TZ, NOW)).toBeNull();
        expect(manualLogEditProblem(mine({ status: 'pending_approval' }), 'me-1', 'own', TZ, NOW)).toBeNull();
    });

    it('never edits a log submitted from a shift', () => {
        expect(manualLogEditProblem(mine({ is_manual: false }), 'me-1', 'any', TZ, NOW)).toMatch(/manually entered/);
    });

    it('locks a log once a manager has reviewed it, for everyone', () => {
        expect(manualLogEditProblem(mine({ approvals: [{ approval_id: 'a-1' }] }), 'me-1', 'own', TZ, NOW)).toMatch(/reviewed/);
        expect(manualLogEditProblem(mine({ status: 'approved' }), 'me-1', 'any', TZ, NOW)).toMatch(/reviewed/);
        expect(manualLogEditProblem(mine({ status: 'rejected' }), 'me-1', 'any', TZ, NOW)).toMatch(/reviewed/);
    });

    it('keeps staff to logs they entered for themselves', () => {
        expect(manualLogEditProblem(mine({ entered_by: 'mgr-1' }), 'me-1', 'own', TZ, NOW)).toMatch(/entered for yourself/);
        expect(manualLogEditProblem(mine({ user_id: 'staff-1' }), 'me-1', 'own', TZ, NOW)).toMatch(/entered for yourself/);
    });

    it('keeps staff to the day of entry, by the business clock', () => {
        // 23:30 the evening before, Sydney time.
        expect(manualLogEditProblem(mine({ entered_at: '2026-10-15T12:30:00.000Z' }), 'me-1', 'own', TZ, NOW)).toMatch(/day it was entered/);
    });

    it('lets the any scope correct anyone’s unreviewed manual log, of any age', () => {
        expect(manualLogEditProblem(mine({ user_id: 'staff-1', entered_by: 'staff-1', entered_at: '2026-10-01T00:00:00.000Z' }), 'mgr-1', 'any', TZ, NOW)).toBeNull();
    });
});

describe('POST /api/compliance-reports/manual — staff', () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(NOW);
    });
    afterEach(() => vi.useRealTimers());

    const todayBody = () => ({ ...validBody(), recorded_at: '2026-10-16T06:00:00.000Z' });

    it('lets staff add their own reading taken today', async () => {
        authUser = user('employee');
        const res = await post(todayBody());
        expect(res.status).toBe(201);
        expect(submitSpy.mock.calls[0][0]).toMatchObject({
            user_id: 'me-1',
            shift_id: null,
            checklist_item_id: null,
            manual: { entered_by: 'me-1' },
        });
    });

    it('refuses staff recording someone else’s reading', async () => {
        authUser = user('employee');
        expect((await post({ ...todayBody(), recorded_for: 'staff-1' })).status).toBe(403);
        expect(submitSpy).not.toHaveBeenCalled();
    });

    it('accepts staff naming themselves explicitly', async () => {
        authUser = user('employee');
        expect((await post({ ...todayBody(), recorded_for: 'me-1' })).status).toBe(201);
    });

    it('refuses staff dating a reading yesterday', async () => {
        authUser = user('employee');
        const res = await post({ ...todayBody(), recorded_at: '2026-10-15T12:30:00.000Z' });
        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/today/);
        expect(submitSpy).not.toHaveBeenCalled();
    });

    it('still lets a manager date one yesterday', async () => {
        authUser = user('manager');
        expect((await post({ ...todayBody(), recorded_at: '2026-10-15T12:30:00.000Z' })).status).toBe(201);
    });
});

describe('GET /api/compliance-reports/manual — staff', () => {
    it('lists only the caller, with the own scope', async () => {
        authUser = user('employee');
        const res = await GET();
        expect(res.status).toBe(200);
        const body = (await res.json()) as any;
        expect(body.data.scope).toBe('own');
        expect(body.data.people).toEqual([{ user_id: 'me-1', name: 'Sam Lee', role: 'employee' }]);
    });

    it('refuses supervisors', async () => {
        authUser = user('supervisor');
        expect((await GET()).status).toBe(401);
    });
});

// ── Correcting a manual log ──────────────────────────────────────────────────

describe('PATCH /api/compliance-reports/manual/[id]', () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(NOW);
        submissions = {
            'sub-mine': {
                submission_id: 'sub-mine', template_id: 'tpl-1', business_id: BIZ, user_id: 'me-1',
                status: 'completed', submitted_at: '2026-10-16T05:00:00.000Z', manual_reason: 'Paper sheet', notes: null,
                is_manual: true, entered_by: 'me-1', entered_at: '2026-10-16T05:05:00.000Z', approvals: [],
            },
            'sub-staff-old': {
                submission_id: 'sub-staff-old', template_id: 'tpl-1', business_id: BIZ, user_id: 'staff-1',
                status: 'pending_approval', submitted_at: '2026-10-06T05:00:00.000Z', manual_reason: 'Paper', notes: null,
                is_manual: true, entered_by: 'staff-1', entered_at: '2026-10-06T05:05:00.000Z', approvals: [],
            },
            'sub-reviewed': {
                submission_id: 'sub-reviewed', template_id: 'tpl-1', business_id: BIZ, user_id: 'me-1',
                status: 'approved', submitted_at: '2026-10-16T05:00:00.000Z', manual_reason: 'Paper', notes: null,
                is_manual: true, entered_by: 'me-1', entered_at: '2026-10-16T05:05:00.000Z', approvals: [{ approval_id: 'a-1' }],
            },
            'sub-shift': {
                submission_id: 'sub-shift', template_id: 'tpl-1', business_id: BIZ, user_id: 'me-1',
                status: 'completed', submitted_at: '2026-10-16T05:00:00.000Z', manual_reason: null, notes: null,
                is_manual: false, entered_by: null, entered_at: null, approvals: [],
            },
            'sub-other-biz': {
                submission_id: 'sub-other-biz', template_id: 'tpl-other', business_id: 'biz-2', user_id: 'me-1',
                status: 'completed', submitted_at: '2026-10-16T05:00:00.000Z', manual_reason: 'x', notes: null,
                is_manual: true, entered_by: 'me-1', entered_at: '2026-10-16T05:05:00.000Z', approvals: [],
            },
        };
    });
    afterEach(() => vi.useRealTimers());

    const editBody = (over: Record<string, unknown> = {}) => ({
        values: [{ field_id: 'f-temp', value_text: '4' }],
        recorded_at: '2026-10-16T05:00:00.000Z',
        reason: 'Typed 40 instead of 4',
        ...over,
    });

    async function patch(id: string, body: Record<string, unknown>) {
        const req = { json: async () => body } as unknown as NextRequest;
        const res = await PATCH(req, { params: Promise.resolve({ id }) });
        return { status: res.status, body: (await res.json()) as any };
    }

    it('lets staff correct their own manual log entered today', async () => {
        authUser = user('employee');
        const res = await patch('sub-mine', editBody());
        expect(res.status).toBe(200);
        expect(updateSpy).toHaveBeenCalledTimes(1);
        expect(updateSpy.mock.calls[0][0]).toMatchObject({
            submission: { submission_id: 'sub-mine' },
            edited_by: 'me-1',
            recorded_at: '2026-10-16T05:00:00.000Z',
            reason: 'Typed 40 instead of 4',
        });
    });

    it('refuses staff correcting someone else’s log', async () => {
        authUser = user('employee');
        expect((await patch('sub-staff-old', editBody())).status).toBe(403);
        expect(updateSpy).not.toHaveBeenCalled();
    });

    it('refuses a log a manager has already reviewed', async () => {
        authUser = user('manager');
        const res = await patch('sub-reviewed', editBody());
        expect(res.status).toBe(403);
        expect(res.body.error).toMatch(/reviewed/);
        expect(updateSpy).not.toHaveBeenCalled();
    });

    it('refuses a log submitted from a shift, so no shift task can change', async () => {
        authUser = user('owner');
        expect((await patch('sub-shift', editBody())).status).toBe(403);
        expect(updateSpy).not.toHaveBeenCalled();
    });

    it('answers 404 for a log in another business', async () => {
        authUser = user('owner');
        expect((await patch('sub-other-biz', editBody())).status).toBe(404);
    });

    it('refuses staff moving the reading to yesterday', async () => {
        authUser = user('employee');
        expect((await patch('sub-mine', editBody({ recorded_at: '2026-10-15T12:00:00.000Z' }))).status).toBe(400);
        expect(updateSpy).not.toHaveBeenCalled();
    });

    it('lets a manager correct a staff member’s older manual log', async () => {
        authUser = user('manager');
        const res = await patch('sub-staff-old', editBody({ recorded_at: '2026-10-06T05:00:00.000Z' }));
        expect(res.status).toBe(200);
        expect(updateSpy.mock.calls[0][0].edited_by).toBe('me-1');
    });

    it('refuses supervisors and requires readings', async () => {
        authUser = user('supervisor');
        expect((await patch('sub-mine', editBody())).status).toBe(401);
        authUser = user('employee');
        expect((await patch('sub-mine', editBody({ values: [] }))).status).toBe(400);
        expect(updateSpy).not.toHaveBeenCalled();
    });
});
