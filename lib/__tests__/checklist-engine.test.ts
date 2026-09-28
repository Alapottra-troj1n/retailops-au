import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Tests for autoUpdateChecklistStatus (plan 2.1 / 2.2).
 *
 * Two behaviours are locked in here:
 *   2.1 — the query no longer filters on the non-existent `is_active` column, so
 *         the function actually runs; and it never demotes a task a person
 *         completed by hand.
 *   2.2 — failures are returned as `{ ok: false }` rather than swallowed.
 */

type Result = { data?: any; error?: any };
type Op = { table: string; op: string; payload?: any; filters: Array<[string, any]> };

function makeQuery(result: Result, record: (op: Omit<Op, 'table'>) => void) {
    const filters: Array<[string, any]> = [];
    let op = 'select';
    let payload: any;

    const q: any = {
        select: () => q,
        insert: (p: any) => { op = 'insert'; payload = p; return q; },
        update: (p: any) => { op = 'update'; payload = p; return q; },
        delete: () => { op = 'delete'; return q; },
        eq: (col: string, val: any) => { filters.push([col, val]); return q; },
        in: () => q,
        gt: () => q,
        single: () => { record({ op, payload, filters }); return Promise.resolve(result); },
        maybeSingle: () => { record({ op, payload, filters }); return Promise.resolve(result); },
        then: (res: any, rej: any) => {
            record({ op, payload, filters });
            return Promise.resolve(result).then(res, rej);
        },
    };
    return q;
}

function makeClient(results: Record<string, Result | Result[]>, log: Op[]) {
    const counters: Record<string, number> = {};
    return {
        from: (table: string) => {
            const entry = results[table];
            let result: Result;
            if (Array.isArray(entry)) {
                const i = counters[table] ?? 0;
                counters[table] = i + 1;
                result = entry[Math.min(i, entry.length - 1)] ?? { data: null, error: null };
            } else {
                result = entry ?? { data: null, error: null };
            }
            return makeQuery(result, (o) => log.push({ table, ...o }));
        },
    } as any;
}

vi.mock('../notifications', () => ({
    createNotification: vi.fn().mockResolvedValue(undefined),
}));

import { autoUpdateChecklistStatus, verifyOrderingTaskCompleteness } from '@/lib/checklist-engine';

const CATEGORY = { category_name: 'Fruit & Veg' };
const SHIFT = { shift_date: '2026-08-06', business_id: 'biz-1' };

/** An OrderReport row marking the category ordered for this shift+date. */
const REPORT = {
    data: [{ category_id: 'cat-1', order_date: '2026-08-06', shift_id: 'shift-1' }],
    error: null,
};
const NO_REPORT = { data: [], error: null };

function run(opts: {
    report?: Result;
    item?: Result;
    updateResult?: Result;
}) {
    const log: Op[] = [];
    const client = makeClient(
        {
            OrderCategory: { data: CATEGORY, error: null },
            Shift: { data: SHIFT, error: null },
            OrderReport: opts.report ?? REPORT,
            // First ShiftChecklistItem call is the lookup; second is the update.
            ShiftChecklistItem: [
                opts.item ?? { data: { checklist_item_id: 'ci-1', status: 'pending', completed_by: null }, error: null },
                opts.updateResult ?? { data: null, error: null },
            ],
        },
        log
    );
    return { log, promise: autoUpdateChecklistStatus('shift-1', 'cat-1', client) };
}

const updateOp = (log: Op[]) => log.find(o => o.table === 'ShiftChecklistItem' && o.op === 'update');

beforeEach(() => vi.clearAllMocks());

describe('2.1 — the query actually runs', () => {
    it('does not filter ShiftChecklistItem on the non-existent is_active column', async () => {
        const { log, promise } = run({});
        await promise;

        const lookup = log.find(o => o.table === 'ShiftChecklistItem' && o.op === 'select');
        expect(lookup).toBeDefined();
        expect(lookup!.filters.map(([col]) => col)).not.toContain('is_active');
    });

    it('promotes a pending task to done once the order is reported', async () => {
        const { log, promise } = run({ report: REPORT });
        const result = await promise;

        expect(result).toMatchObject({ ok: true, changed: true, status: 'done' });
        expect(updateOp(log)!.payload).toMatchObject({ status: 'done' });
        expect(updateOp(log)!.payload.completed_at).toEqual(expect.any(String));
    });

    it('3.3 — looks the task up by order_category_id, not by task text', async () => {
        // Was: rebuilt `Order ${category_name}` and matched on text, which broke
        // silently whenever a category was renamed or a task named freely.
        const { log, promise } = run({});
        await promise;

        const lookup = log.find(o => o.table === 'ShiftChecklistItem' && o.op === 'select');
        expect(lookup!.filters).toContainEqual(['order_category_id', 'cat-1']);
        expect(lookup!.filters.map(([col]) => col)).not.toContain('task_text');
    });

    it('3.3 — falls back to task text for pre-migration rows', async () => {
        // Rows created before migration 002 have a null order_category_id, so the
        // foreign-key lookup misses and the legacy path has to pick them up.
        const log: Op[] = [];
        const client = makeClient(
            {
                OrderCategory: { data: CATEGORY, error: null },
                Shift: { data: SHIFT, error: null },
                OrderReport: REPORT,
                ShiftChecklistItem: [
                    { data: null, error: null },                       // FK lookup misses
                    { data: { checklist_item_id: 'ci-1', status: 'pending', completed_by: null }, error: null },
                    { data: null, error: null },                       // the update
                ],
            },
            log
        );

        const result = await autoUpdateChecklistStatus('shift-1', 'cat-1', client);

        expect(result).toMatchObject({ ok: true, changed: true, status: 'done' });
        const selects = log.filter(o => o.table === 'ShiftChecklistItem' && o.op === 'select');
        expect(selects[1].filters).toContainEqual(['task_text', 'Order Fruit & Veg']);
    });

    it('is a no-op when the status already matches', async () => {
        const { log, promise } = run({
            report: REPORT,
            item: { data: { checklist_item_id: 'ci-1', status: 'done', completed_by: null }, error: null },
        });
        const result = await promise;

        expect(result).toMatchObject({ ok: true, changed: false, status: 'done' });
        expect(updateOp(log)).toBeUndefined();
    });

    it('is a no-op when no matching checklist item exists', async () => {
        const { log, promise } = run({ item: { data: null, error: null } });
        const result = await promise;

        expect(result).toMatchObject({ ok: true, changed: false });
        expect(updateOp(log)).toBeUndefined();
    });
});

describe('2.1 — demotion guard', () => {
    it('demotes an auto-completed task when the order is no longer reported', async () => {
        // completed_by === null => this task was completed by the system, so the
        // system may take it back.
        const { log, promise } = run({
            report: NO_REPORT,
            item: { data: { checklist_item_id: 'ci-1', status: 'done', completed_by: null }, error: null },
        });
        const result = await promise;

        expect(result).toMatchObject({ ok: true, changed: true, status: 'pending' });
        expect(updateOp(log)!.payload).toMatchObject({ status: 'pending', completed_at: null });
    });

    it('NEVER demotes a task a person completed by hand', async () => {
        // This is the regression the `is_active` fix would otherwise have
        // introduced: saving a draft without finalising used to be harmless
        // because the query always errored. Now it runs, so it must not clobber
        // a manual completion.
        const { log, promise } = run({
            report: NO_REPORT,
            item: { data: { checklist_item_id: 'ci-1', status: 'done', completed_by: 'user-7' }, error: null },
        });
        const result = await promise;

        expect(result).toMatchObject({
            ok: true,
            changed: false,
            status: 'done',
            skippedManualDemotion: true,
        });
        expect(updateOp(log)).toBeUndefined();
    });

    it('still promotes a manually-pending task (the guard is one-directional)', async () => {
        const { log, promise } = run({
            report: REPORT,
            item: { data: { checklist_item_id: 'ci-1', status: 'pending', completed_by: 'user-7' }, error: null },
        });
        const result = await promise;

        expect(result).toMatchObject({ ok: true, changed: true, status: 'done' });
        expect(updateOp(log)).toBeDefined();
    });
});

describe('3.3 — verifyOrderingTaskCompleteness resolves by foreign key', () => {
    const item = (over: Record<string, any> = {}) => ({
        task_text: 'Order Fruit & Veg',
        source_template_id: 'tpl-1',
        business_id: 'biz-1',
        shift_id: 'shift-1',
        current_status: 'pending',
        ...over,
    });

    const client = (results: Record<string, Result | Result[]>) => makeClient(results, []);

    it('allows completion when a report exists for the linked category', async () => {
        const res = await verifyOrderingTaskCompleteness(
            item({ order_category_id: 'cat-1' }),
            client({
                Shift: { data: SHIFT, error: null },
                OrderReport: REPORT,
            })
        );
        expect(res.allowed).toBe(true);
    });

    it('blocks completion when no report exists', async () => {
        const res = await verifyOrderingTaskCompleteness(
            item({ order_category_id: 'cat-1' }),
            client({
                Shift: { data: SHIFT, error: null },
                OrderReport: NO_REPORT,
            })
        );
        expect(res.allowed).toBe(false);
        expect(res.message).toMatch(/pending items/i);
    });

    it('uses the foreign key even when the task name matches nothing', async () => {
        // The exact case that used to switch the gate off: a freely-named task.
        // "Produce order — morning" never starts with "Order ", so the old code
        // returned allowed:true without checking anything.
        const res = await verifyOrderingTaskCompleteness(
            item({ task_text: 'Produce order — morning', order_category_id: 'cat-1' }),
            client({
                Shift: { data: SHIFT, error: null },
                OrderReport: NO_REPORT,
            })
        );
        expect(res.allowed).toBe(false);
    });

    it('falls back to the [category_id:] tag, so a renamed category does not lock anyone out', async () => {
        // Manually attached order tasks were saved without the foreign key
        // (ROSTER_AUDIT.md 8.5). Their name no longer matches after a rename,
        // but the tag the "Go to Orders" link already uses still resolves.
        const tagged = (report: Result) => verifyOrderingTaskCompleteness(
            item({
                task_text: 'Order Bega',
                order_category_id: null,
                instructions: 'Order dairy before 2pm [category_id:11111111-2222-3333-4444-555555555555]',
            }),
            client({
                OrderCategory: { data: null, error: null }, // the old name finds nothing
                Shift: { data: SHIFT, error: null },
                OrderReport: report,
            })
        );
        expect((await tagged(REPORT)).allowed).toBe(true);
        expect((await tagged(NO_REPORT)).message).not.toMatch(/not linked to an order category/i);
    });

    it('FAILS CLOSED for an ordering task with no resolvable category', async () => {
        // Previously `return { allowed: true }` — the silent bypass.
        const res = await verifyOrderingTaskCompleteness(
            item({ task_text: 'Order Bega - Dairy Products', order_category_id: null }),
            client({
                OrderCategory: { data: null, error: null },
                Shift: { data: SHIFT, error: null },
                OrderReport: NO_REPORT,
            })
        );
        expect(res.allowed).toBe(false);
        expect(res.message).toMatch(/not linked to an order category/i);
    });

    it('leaves genuinely non-ordering tasks alone', async () => {
        const res = await verifyOrderingTaskCompleteness(
            item({ task_text: 'Wipe down the counters', order_category_id: null, source_template_id: null }),
            client({})
        );
        expect(res.allowed).toBe(true);
    });

    it('short-circuits when the task is already done', async () => {
        const res = await verifyOrderingTaskCompleteness(
            item({ order_category_id: 'cat-1', current_status: 'done' }),
            client({})
        );
        expect(res.allowed).toBe(true);
    });

    it('falls back to name matching for pre-migration rows', async () => {
        const res = await verifyOrderingTaskCompleteness(
            item({ order_category_id: null }),
            client({
                OrderCategory: { data: { category_id: 'cat-1' }, error: null },
                Shift: { data: SHIFT, error: null },
                OrderReport: REPORT,
            })
        );
        expect(res.allowed).toBe(true);
    });
});

describe('2.2 — failures are reported, not swallowed', () => {
    it('returns ok:false when the lookup fails', async () => {
        const result = await run({
            item: { data: null, error: { message: 'column does not exist' } },
        }).promise;

        expect(result.ok).toBe(false);
        expect(result.error).toBe('column does not exist');
        expect(result.changed).toBe(false);
    });

    it('returns ok:false when the update fails', async () => {
        const result = await run({
            report: REPORT,
            updateResult: { data: null, error: { message: 'update rejected' } },
        }).promise;

        expect(result.ok).toBe(false);
        expect(result.error).toBe('update rejected');
    });
});
