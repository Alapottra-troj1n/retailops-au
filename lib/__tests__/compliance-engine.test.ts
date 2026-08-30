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
