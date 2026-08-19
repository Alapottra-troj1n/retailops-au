import { describe, it, expect, vi, beforeEach } from 'vitest';

type Result = { data?: any; error?: any };
type Op = { table: string; op: string; payload?: any; filters?: Array<[string, any]> };

function makeQuery(result: Result, record: (op: Omit<Op, 'table'>) => void) {
    let op = 'select';
    let payload: any;
    const q: any = {
        select: () => q,
        insert: (p: any) => { op = 'insert'; payload = p; record({ op, payload }); return Promise.resolve(result); },
        update: (p: any) => { op = 'update'; payload = p; record({ op, payload }); return Promise.resolve(result); },
        delete: () => { op = 'delete'; record({ op }); return Promise.resolve(result); },
        eq: () => q,
        in: () => q,
        order: () => q,
        single: () => Promise.resolve(result),
        maybeSingle: () => Promise.resolve(result),
        then: (res: any, rej: any) => {
            record({ op, payload });
            return Promise.resolve(result).then(res, rej);
        },
    };
    return q;
}

function makeClient(results: Record<string, Result>, log: Op[]) {
    return {
        from: (table: string) =>
            makeQuery(results[table] ?? { data: [], error: null }, (o) => log.push({ table, ...o })),
    } as any;
}

vi.mock('../notifications', () => ({
    createNotification: vi.fn().mockResolvedValue(undefined),
}));

import { duplicateChecklistsBulk } from '@/lib/checklist-engine';

describe('duplicateChecklistsBulk', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('directly clones all checklist tasks with reset pending status and clears completion metadata', async () => {
        const sourceItems = [
            {
                checklist_item_id: 'ci-1',
                shift_id: 'shift-source-1',
                business_id: 'biz-1',
                task_text: 'Open Store Checklist',
                instructions: 'Follow opening standard',
                is_required: true,
                proof_image_required: true,
                sort_order: 0,
                status: 'done',
                reason: 'Completed on time',
                completed_by: 'user-1',
                completed_at: '2026-08-01T08:00:00Z',
                source_template_id: 'tpl-open',
                source_item_id: 'item-1',
                item_type: 'task',
                compliance_template_id: null,
                order_category_id: null
            },
            {
                checklist_item_id: 'ci-2',
                shift_id: 'shift-source-1',
                business_id: 'biz-1',
                task_text: 'Order Fruit & Veg',
                instructions: 'Check produce [category_id:cat-1]',
                is_required: true,
                proof_image_required: false,
                sort_order: 1,
                status: 'done',
                reason: null,
                completed_by: 'user-2',
                completed_at: '2026-08-01T09:00:00Z',
                source_template_id: 'tpl-order',
                source_item_id: null,
                item_type: 'order',
                compliance_template_id: null,
                order_category_id: 'cat-1'
            }
        ];

        const log: Op[] = [];
        const client = makeClient({
            ShiftChecklistItem: { data: sourceItems, error: null }
        }, log);

        const mappings = [
            { sourceShiftId: 'shift-source-1', targetShiftId: 'shift-target-1' }
        ];

        await duplicateChecklistsBulk(mappings, 'biz-1', client);

        const inserts = log.filter(o => o.table === 'ShiftChecklistItem' && o.op === 'insert');
        expect(inserts.length).toBe(1);

        const insertedPayload = inserts[0].payload;
        expect(insertedPayload.length).toBe(2);

        // First task checks
        expect(insertedPayload[0]).toMatchObject({
            shift_id: 'shift-target-1',
            business_id: 'biz-1',
            task_text: 'Open Store Checklist',
            instructions: 'Follow opening standard',
            is_required: true,
            proof_image_required: true,
            sort_order: 0,
            status: 'pending',
            reason: null,
            completed_by: null,
            completed_at: null,
            source_template_id: 'tpl-open',
            source_item_id: 'item-1',
            item_type: 'task',
            order_category_id: null
        });

        // Second task checks (Ordering category durability)
        expect(insertedPayload[1]).toMatchObject({
            shift_id: 'shift-target-1',
            business_id: 'biz-1',
            task_text: 'Order Fruit & Veg',
            is_required: true,
            status: 'pending',
            reason: null,
            completed_by: null,
            completed_at: null,
            order_category_id: 'cat-1'
        });
    });

    it('returns early when mappings list is empty without querying database', async () => {
        const log: Op[] = [];
        const client = makeClient({}, log);

        await duplicateChecklistsBulk([], 'biz-1', client);
        expect(log.length).toBe(0);
    });

    it('handles multiple shifts correctly mapping tasks to their corresponding target shifts', async () => {
        const sourceItems = [
            {
                checklist_item_id: 'ci-1',
                shift_id: 'shift-source-1',
                task_text: 'Task for Shift 1',
                status: 'done'
            },
            {
                checklist_item_id: 'ci-2',
                shift_id: 'shift-source-2',
                task_text: 'Task for Shift 2',
                status: 'done'
            }
        ];

        const log: Op[] = [];
        const client = makeClient({
            ShiftChecklistItem: { data: sourceItems, error: null }
        }, log);

        const mappings = [
            { sourceShiftId: 'shift-source-1', targetShiftId: 'shift-target-1' },
            { sourceShiftId: 'shift-source-2', targetShiftId: 'shift-target-2' }
        ];

        await duplicateChecklistsBulk(mappings, 'biz-1', client);

        const insert = log.find(o => o.table === 'ShiftChecklistItem' && o.op === 'insert');
        expect(insert).toBeDefined();
        const payload = insert!.payload;
        expect(payload).toHaveLength(2);
        expect(payload[0].shift_id).toBe('shift-target-1');
        expect(payload[0].task_text).toBe('Task for Shift 1');
        expect(payload[1].shift_id).toBe('shift-target-2');
        expect(payload[1].task_text).toBe('Task for Shift 2');
    });
});
