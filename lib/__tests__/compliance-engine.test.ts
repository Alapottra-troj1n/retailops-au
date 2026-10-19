import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Engine-level tests for submitComplianceLog.
 *
 * Covers plan items 1.5 (an out-of-range reading must not complete the checklist
 * task unless a corrective action was recorded) and 1.7 (a failed child insert
 * must not leave an orphaned submission header).
 *
 * Supabase is faked with a chainable query builder — enough to assert which
 * writes the engine issues, without a live database.
 */

type Result = { data?: any; error?: any };
type Op = { table: string; op: string; payload?: any };

function makeQuery(result: Result, record: (op: Omit<Op, 'table'>) => void) {
    const q: any = {
        select: () => q,
        insert: (payload: any) => { record({ op: 'insert', payload }); return q; },
        update: (payload: any) => { record({ op: 'update', payload }); return q; },
        delete: () => { record({ op: 'delete' }); return q; },
        eq: () => q,
        neq: () => q,
        is: () => q,
        in: () => q,
        gt: () => q,
        gte: () => q,
        order: () => q,
        limit: () => q,
        range: () => q,
        single: () => Promise.resolve(result),
        maybeSingle: () => Promise.resolve(result),
        then: (res: any, rej: any) => Promise.resolve(result).then(res, rej),
    };
    return q;
}

function makeClient(results: Record<string, Result>, log: Op[]) {
    return {
        from: (table: string) =>
            makeQuery(results[table] ?? { data: [], error: null }, (op) => log.push({ table, ...op })),
    } as any;
}

const adminLog: Op[] = [];
let adminResults: Record<string, Result> = {};

vi.mock('@/lib/supabase/admin', () => ({
    createAdminClient: () => makeClient(adminResults, adminLog),
}));

vi.mock('../notifications', () => ({
    createNotification: vi.fn().mockResolvedValue(undefined),
}));

import { submitComplianceLog } from '@/lib/compliance-engine';

const TEMPLATE = {
    template_id: 'tpl-1',
    business_id: 'biz-1',
    name: 'Fridge Temperature Log',
    manager_approval_required: false,
};

const TEMP_FIELD = {
    field_id: 'f-temp',
    template_id: 'tpl-1',
    label: 'Fridge Temp',
    field_type: 'temperature',
    is_required: false,
    sort_order: 0,
    grid_columns_json: null,
};

/** Safe range 0–5 °C; anything above 5 is out of range. */
const TEMP_VALIDATION = {
    validation_id: 'v-temp',
    field_id: 'f-temp',
    min_value: null,
    max_value: null,
    accepted_range_start: 0,
    accepted_range_end: 5,
    regex_pattern: null,
    duplicate_hours_window: null,
    conditional_field_id: null,
    conditional_value: null,
};

function baseResults(overrides: Record<string, Result> = {}): Record<string, Result> {
    return {
        ComplianceLogTemplate: { data: TEMPLATE, error: null },
        ComplianceField: { data: [TEMP_FIELD], error: null },
        ComplianceFieldValidation: { data: [TEMP_VALIDATION], error: null },
        ComplianceSubmission: { data: { submission_id: 'sub-1' }, error: null },
        ComplianceSubmissionValue: { data: null, error: null },
        CorrectiveAction: { data: null, error: null },
        DigitalSignature: { data: null, error: null },
        User: { data: [], error: null },
        ...overrides,
    };
}

function submit(params: Partial<Parameters<typeof submitComplianceLog>[0]>, results = baseResults()) {
    const log: Op[] = [];
    const client = makeClient(results, log);
    return {
        log,
        promise: submitComplianceLog(
            {
                template_id: 'tpl-1',
                shift_id: 'shift-1',
                user_id: 'user-1',
                business_id: 'biz-1',
                values: [{ field_id: 'f-temp', value_text: '3' }],
                ...params,
            } as Parameters<typeof submitComplianceLog>[0],
            client
        ),
    };
}

/** The status the engine wrote onto the linked ShiftChecklistItem. */
function checklistUpdate() {
    return adminLog.find(o => o.table === 'ShiftChecklistItem' && o.op === 'update')?.payload;
}

beforeEach(() => {
    adminLog.length = 0;
    adminResults = { ShiftChecklistItem: { data: [{ checklist_item_id: 'ci-1' }], error: null } };
});

describe('1.5 — out-of-range readings must not silently complete the task', () => {
    it('completes the task for an in-range reading', async () => {
        const result = await submit({ values: [{ field_id: 'f-temp', value_text: '3' }] }).promise;

        expect(result.isValid).toBe(true);
        expect(result.status).toBe('completed');
        expect(result.completesTask).toBe(true);
        expect(checklistUpdate()).toMatchObject({ status: 'done', completed_by: 'user-1' });
    });

    it('leaves the task PENDING when out of range with no corrective action', async () => {
        const result = await submit({ values: [{ field_id: 'f-temp', value_text: '99' }] }).promise;

        expect(result.isValid).toBe(false);
        expect(result.status).toBe('pending_approval');
        expect(result.completesTask).toBe(false);

        const update = checklistUpdate();
        expect(update).toMatchObject({ status: 'pending', completed_by: null, completed_at: null });
        // The submission is still linked so the UI can show what was entered.
        expect(update.compliance_submission_id).toBe('sub-1');
    });

    it('completes the task when out of range AND a corrective action was recorded', async () => {
        const result = await submit({
            values: [{ field_id: 'f-temp', value_text: '99' }],
            corrective_action: 'Moved stock to backup fridge, called technician.',
        }).promise;

        expect(result.isValid).toBe(false);
        expect(result.status).toBe('pending_approval');
        expect(result.completesTask).toBe(true);
        expect(checklistUpdate()).toMatchObject({ status: 'done' });
    });

    it('still completes the task when only manager approval is outstanding', async () => {
        const results = baseResults({
            ComplianceLogTemplate: {
                data: { ...TEMPLATE, manager_approval_required: true },
                error: null,
            },
        });
        const result = await submit({ values: [{ field_id: 'f-temp', value_text: '3' }] }, results).promise;

        expect(result.status).toBe('pending_approval');
        expect(result.completesTask).toBe(true);
        expect(checklistUpdate()).toMatchObject({ status: 'done' });
    });
});

describe('1.7 — no orphaned submission headers', () => {
    it('rolls back the header when the values insert fails', async () => {
        const results = baseResults({
            ComplianceSubmissionValue: { data: null, error: { message: 'insert exploded' } },
        });
        const { log, promise } = submit({}, results);

        await expect(promise).rejects.toMatchObject({ message: 'insert exploded' });

        const deleted = log.filter(o => o.op === 'delete').map(o => o.table);
        expect(deleted).toContain('ComplianceSubmissionValue');
        expect(deleted).toContain('CorrectiveAction');
        expect(deleted).toContain('DigitalSignature');
        expect(deleted).toContain('ComplianceSubmission');
    });

    it('rolls back when an out-of-range corrective action fails to save', async () => {
        // The corrective action is what licenses task completion, so losing it
        // must not leave a submission behind that looks compliant.
        const results = baseResults({
            CorrectiveAction: { data: null, error: { message: 'corrective action failed' } },
        });
        const { log, promise } = submit(
            {
                values: [{ field_id: 'f-temp', value_text: '99' }],
                corrective_action: 'Moved stock.',
            },
            results
        );

        await expect(promise).rejects.toMatchObject({ message: 'corrective action failed' });
        expect(log.filter(o => o.op === 'delete').map(o => o.table)).toContain('ComplianceSubmission');
    });

    it('does not roll back on a successful submission', async () => {
        const { log, promise } = submit({});
        await promise;
        expect(log.filter(o => o.op === 'delete')).toHaveLength(0);
    });
});

describe('tenant isolation', () => {
    it('rejects a template that does not resolve within the caller business', async () => {
        const results = baseResults({
            ComplianceLogTemplate: { data: null, error: { message: 'not found' } },
        });
        await expect(submit({}, results).promise).rejects.toThrow('Compliance template not found.');
    });
});

describe('manual logs (migration 047)', () => {
    const MANUAL = { entered_by: 'mgr-1', recorded_at: '2026-10-15T21:30:00.000Z', reason: 'Paper sheet from the morning delivery' };

    const header = (log: Op[]) => log.find(o => o.table === 'ComplianceSubmission' && o.op === 'insert')?.payload;

    it('dates the log when the reading was taken and records who entered it, when and why', async () => {
        const { log, promise } = submit({ shift_id: null, user_id: 'staff-1', manual: MANUAL });
        await promise;

        const h = header(log);
        expect(h).toMatchObject({
            user_id: 'staff-1',
            submitted_at: MANUAL.recorded_at,
            is_manual: true,
            entered_by: 'mgr-1',
            manual_reason: MANUAL.reason,
        });
        expect(typeof h.entered_at).toBe('string');
    });

    it('attributes the signature and corrective action to the person who typed it in', async () => {
        const { log, promise } = submit({
            shift_id: null,
            user_id: 'staff-1',
            values: [{ field_id: 'f-temp', value_text: '99' }],
            corrective_action: 'Moved stock to backup fridge',
            employee_signature_url: 'https://example.test/sig.png',
            manual: MANUAL,
        });
        await promise;

        expect(log.find(o => o.table === 'CorrectiveAction' && o.op === 'insert')?.payload.user_id).toBe('mgr-1');
        expect(log.find(o => o.table === 'DigitalSignature' && o.op === 'insert')?.payload.user_id).toBe('mgr-1');
    });

    it('still flags an out-of-range manual reading for sign-off', async () => {
        const result = await submit({
            shift_id: null,
            values: [{ field_id: 'f-temp', value_text: '99' }],
            manual: MANUAL,
        }).promise;

        expect(result.isValid).toBe(false);
        expect(result.status).toBe('pending_approval');
    });

    it('leaves a form submission exactly as before: no manual columns, dated by the database', async () => {
        const { log, promise } = submit({});
        await promise;

        const h = header(log);
        expect(h).not.toHaveProperty('is_manual');
        expect(h).not.toHaveProperty('submitted_at');
        expect(h).not.toHaveProperty('entered_by');
    });
});

describe('alert wording says what actually went wrong', () => {
    const PHOTO_FIELD = { ...TEMP_FIELD, field_id: 'f-photo', label: 'Proof photo', field_type: 'photo', is_required: true, sort_order: 1 };

    async function alertFor(params: Partial<Parameters<typeof submitComplianceLog>[0]>) {
        const { createNotification } = await import('../notifications');
        const mocked = vi.mocked(createNotification);
        mocked.mockClear();
        const results = baseResults({
            ComplianceField: { data: [TEMP_FIELD, PHOTO_FIELD], error: null },
            User: { data: [{ user_id: 'mgr-9' }], error: null },
        });
        const result = await submit(params, results).promise;
        return { result, alert: mocked.mock.calls[0]?.[0] as any };
    }

    it('tags a blank required field as missing, not out of range', async () => {
        const { result } = await alertFor({ values: [{ field_id: 'f-temp', value_text: '3' }] });
        expect(result.errors).toEqual([expect.objectContaining({ field_id: 'f-photo', kind: 'missing' })]);
    });

    it('calls a blank required field an incomplete log, naming it', async () => {
        const { alert } = await alertFor({ shift_id: null, values: [{ field_id: 'f-temp', value_text: '3' }] });
        expect(alert.title).toMatch(/Incomplete Log/);
        expect(alert.message).toMatch(/left blank: Proof photo/);
        expect(alert.message).not.toMatch(/safe bounds/);
        expect(alert.message).not.toMatch(/task/i);
    });

    it('still calls an out-of-range reading a compliance failure, and mentions anything blank too', async () => {
        const { alert, result } = await alertFor({ shift_id: null, values: [{ field_id: 'f-temp', value_text: '99' }] });
        expect(result.errors.map((e: any) => e.kind).sort()).toEqual(['missing', 'out_of_range']);
        expect(alert.title).toMatch(/Compliance Failure/);
        expect(alert.message).toMatch(/safe bounds/);
        expect(alert.message).toMatch(/Also left blank: Proof photo/);
    });

    it('only says the task remains incomplete when the log came from a shift task', async () => {
        const fromShift = await alertFor({ shift_id: 'shift-1', values: [{ field_id: 'f-temp', value_text: '99' }, { field_id: 'f-photo', value_text: 'https://x/p.png' }] });
        expect(fromShift.alert.message).toMatch(/task remains incomplete/);

        const noShift = await alertFor({ shift_id: null, values: [{ field_id: 'f-temp', value_text: '99' }, { field_id: 'f-photo', value_text: 'https://x/p.png' }] });
        expect(noShift.alert.message).not.toMatch(/task/i);
    });
});

describe('field validation is stored low to high', () => {
    it('swaps a range and a min/max typed in reverse', async () => {
        const { syncComplianceFields } = await import('@/lib/compliance-engine');
        // The existing-fields lookup reads a list; the insert reads back one row.
        const log: Op[] = [];
        const client = {
            from: (table: string) => {
                const q: any = makeQuery({ data: [], error: null }, (op) => log.push({ table, ...op }));
                q.single = () => Promise.resolve({ data: { field_id: 'f-new' }, error: null });
                return q;
            },
        } as any;

        await syncComplianceFields(client, 'tpl-1', [{
            label: 'Freezer', field_type: 'temperature', is_required: true,
            validation: { min_value: -5, max_value: -25, accepted_range_start: -10, accepted_range_end: -20 },
        } as any]);

        const row = log.find(o => o.table === 'ComplianceFieldValidation' && o.op === 'insert')?.payload;
        expect(row).toMatchObject({ min_value: -25, max_value: -5, accepted_range_start: -20, accepted_range_end: -10 });
    });
});

describe('correcting a manual log (updateManualComplianceLog)', () => {
    const SUBMISSION = {
        submission_id: 'sub-1',
        template_id: 'tpl-1',
        business_id: 'biz-1',
        user_id: 'staff-1',
        status: 'completed',
        submitted_at: '2026-10-16T05:00:00.000Z',
        manual_reason: 'Paper sheet',
        notes: null,
    };
    const OLD_VALUE = { value_id: 'old-1', field_id: 'f-temp', row_index: 0, value_text: '3' };

    async function correct(params: Record<string, unknown>, results = baseResults({
        ComplianceSubmissionValue: { data: [OLD_VALUE], error: null },
    }), client?: any) {
        const { updateManualComplianceLog } = await import('@/lib/compliance-engine');
        const log: Op[] = [];
        adminLog.length = 0;
        const result = await updateManualComplianceLog({
            submission: SUBMISSION,
            edited_by: 'staff-1',
            values: [{ field_id: 'f-temp', value_text: '4' }],
            recorded_at: '2026-10-16T05:30:00.000Z',
            reason: 'Typed the wrong fridge',
            ...params,
        } as any, client ?? makeClient(results, log));
        return { log, result };
    }

    it('re-validates the corrected readings and replaces the old ones', async () => {
        const { log, result } = await correct({});
        expect(result.status).toBe('completed');

        const header = log.find(o => o.table === 'ComplianceSubmission' && o.op === 'update')?.payload;
        expect(header).toMatchObject({ status: 'completed', submitted_at: '2026-10-16T05:30:00.000Z', manual_reason: 'Typed the wrong fridge' });

        const ops = log.filter(o => o.table === 'ComplianceSubmissionValue').map(o => o.op);
        // New readings go in before the old ones come out.
        expect(ops.indexOf('insert')).toBeLessThan(ops.indexOf('delete'));
        expect(log.find(o => o.table === 'ComplianceSubmissionValue' && o.op === 'insert')?.payload[0]).toMatchObject({
            submission_id: 'sub-1', value_text: '4', is_valid: true,
        });
    });

    it('sends an out-of-range correction for sign-off and keeps its corrective action', async () => {
        const { log, result } = await correct({
            values: [{ field_id: 'f-temp', value_text: '9' }],
            corrective_action: 'Moved stock to the backup fridge',
        });
        expect(result.status).toBe('pending_approval');
        expect(log.find(o => o.table === 'CorrectiveAction' && o.op === 'insert')?.payload).toMatchObject({
            submission_id: 'sub-1', action_taken: 'Moved stock to the backup fridge', user_id: 'staff-1',
        });
    });

    it('drops a stale corrective action once the reading is back in range', async () => {
        const { log } = await correct({ corrective_action: 'No longer relevant' });
        expect(log.some(o => o.table === 'CorrectiveAction' && o.op === 'delete')).toBe(true);
        expect(log.some(o => o.table === 'CorrectiveAction' && o.op === 'insert')).toBe(false);
    });

    it('records what the log said before in the audit trail', async () => {
        await correct({});
        const audit = adminLog.find(o => o.table === 'AuditLog' && o.op === 'insert')?.payload;
        expect(audit).toMatchObject({
            table_name: 'ComplianceSubmission',
            record_id: 'sub-1',
            action: 'UPDATE',
            changed_by: 'staff-1',
            before_value: { status: 'completed', recorded_at: SUBMISSION.submitted_at, reason: 'Paper sheet' },
            after_value: { recorded_at: '2026-10-16T05:30:00.000Z', reason: 'Typed the wrong fridge' },
        });
        expect(audit.before_value.values).toEqual([{ field_id: 'f-temp', row_index: 0, value_text: '3' }]);
    });

    it('never touches a shift task', async () => {
        const { log } = await correct({ values: [{ field_id: 'f-temp', value_text: '9' }] });
        expect(log.some(o => o.table === 'ShiftChecklistItem')).toBe(false);
        expect(adminLog.some(o => o.table === 'ShiftChecklistItem')).toBe(false);
    });

    it('puts the header back when the new readings cannot be saved', async () => {
        const log: Op[] = [];
        const results = baseResults({ ComplianceSubmissionValue: { data: [OLD_VALUE], error: null } });
        const client = {
            from: (table: string) => {
                const q = makeQuery(results[table] ?? { data: [], error: null }, (op) => log.push({ table, ...op }));
                if (table === 'ComplianceSubmissionValue') {
                    q.insert = (payload: any) => {
                        log.push({ table, op: 'insert', payload });
                        return makeQuery({ data: null, error: { message: 'insert exploded' } }, () => {});
                    };
                }
                return q;
            },
        } as any;

        await expect(correct({}, results, client)).rejects.toMatchObject({ message: 'insert exploded' });

        const headerWrites = log.filter(o => o.table === 'ComplianceSubmission' && o.op === 'update').map(o => o.payload);
        expect(headerWrites).toHaveLength(2);
        expect(headerWrites[1]).toMatchObject({ status: 'completed', submitted_at: SUBMISSION.submitted_at, manual_reason: 'Paper sheet' });
        // The old readings were never removed.
        expect(log.some(o => o.table === 'ComplianceSubmissionValue' && o.op === 'delete')).toBe(false);
    });

    it('holds the template’s signature rule on a correction too', async () => {
        const results = baseResults({
            ComplianceLogTemplate: { data: { ...TEMPLATE, employee_signature_required: true }, error: null },
        });
        await expect(correct({}, results)).rejects.toThrow(/signature/);
    });
});
