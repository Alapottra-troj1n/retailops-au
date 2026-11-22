import { describe, it, expect, vi, beforeEach } from 'vitest';

/*
 * The owner's Edit / Delete on a sent-back Sales Entry (2026-11-13).
 *   Edit & approve — corrects figures and approves only the sent-back clerks.
 *   Delete — removes only the sent-back clerks; the task goes back to the employee.
 */

type Row = Record<string, any>;
const { state } = vi.hoisted(() => ({
    state: {
        rows: [] as Row[],
        item: null as Row | null,
        updates: [] as Array<{ table: string; row: Row; filters: Array<[string, unknown]> }>,
        deletes: [] as Array<{ table: string; filters: Array<[string, unknown]> }>,
        notes: [] as Row[],
        synced: 0,
    },
}));

vi.mock('@/lib/supabase/admin', () => ({
    createAdminClient: () => ({
        from: (table: string) => {
            const filters: Array<[string, unknown]> = [];
            let op: 'select' | 'update' | 'delete' = 'select';
            let payload: Row = {};
            const q: Row = {
                select: () => q,
                update: (r: Row) => { op = 'update'; payload = r; return q; },
                delete: () => { op = 'delete'; return q; },
                eq: (c: string, v: unknown) => { filters.push([c, v]); return q; },
                in: (c: string, v: unknown) => { filters.push([`in:${c}`, v]); return q; },
                is: () => q,
                maybeSingle: () => q,
                then: (res: (v: unknown) => unknown) => {
                    if (op === 'update') { state.updates.push({ table, row: payload, filters }); return Promise.resolve({ error: null }).then(res); }
                    if (op === 'delete') { state.deletes.push({ table, filters }); return Promise.resolve({ error: null }).then(res); }
                    if (table === 'ShiftChecklistItem') return Promise.resolve({ data: state.item, error: null }).then(res);
                    if (table === 'Employee') return Promise.resolve({ data: { user_id: 'u-emp' }, error: null }).then(res);
                    return Promise.resolve({ data: null, error: null }).then(res);
                },
            };
            return q;
        },
    }),
}));
vi.mock('@/lib/sales-entry-server', () => ({
    shiftClerkRows: async () => state.rows,
    getSalesVarianceThreshold: async () => 2,
    syncSalesTaskStatus: async () => { state.synced++; return { done: false, missing: 1 }; },
}));
vi.mock('@/lib/notifications', () => ({ createNotification: async (n: Row) => { state.notes.push(n); return { success: true }; } }));
vi.mock('@/lib/audit', () => ({ logAudit: async () => {} }));
vi.mock('@/lib/sales-rollup', () => ({ syncDailySalesForDates: async () => [] }));
vi.mock('@/lib/storage', () => ({ deleteFile: async () => {} }));

import { ownerDiscardSentBack, ownerFixAndApprove } from '@/lib/sales-approval-server';

const owner = { user_id: 'u-owner', business_id: 'b1', role: 'owner' } as never;
const base = { business_id: 'b1', shift_id: 's1', trading_date: '2026-11-08', entered_by: null, entered_by_employee_id: 'e1' };

beforeEach(() => {
    state.item = { checklist_item_id: 'i1', shift_id: 's1', item_type: 'sales_entry' };
    state.rows = [
        // Clerk 1: approved, keeps its state.
        { ...base, shift_sale_id: 'r1', checklist_item_id: 'i1', operator_label: 'Clerk 1', cash_sales: 100, eftpos_sales: 50, approval_status: 'approved', image_path: 'p/a.jpg' },
        // Clerk 2: sent back. Docket read: POS 26.55, drop 23.55 (dv 3).
        { ...base, shift_sale_id: 'r2', checklist_item_id: null, operator_label: 'Clerk 2', cash_sales: 23.55, safe_drop_total: 23.55, drawer_variance: 3, eftpos_sales: 316.65, approval_status: 'rejected', rejection_reason: 'Clerk 1 image required', image_path: 'p/b.jpg' },
    ];
    state.updates = []; state.deletes = []; state.notes = []; state.synced = 0;
});

describe('ownerFixAndApprove', () => {
    it('corrects and approves only the sent-back clerk, re-checking the safe drop against POS', async () => {
        const result = await ownerFixAndApprove({ authUser: owner, shiftId: 's1', itemId: 'i1', clerks: [{ shift_sale_id: 'r2', cash_sales: '26.55', eftpos_sales: '316.65' }] });
        expect(result).toEqual({ ok: true, rows: 1 });
        const sale = state.updates.find((u) => u.table === 'ShiftSale')!;
        expect(sale.filters).toContainEqual(['shift_sale_id', 'r2']);
        expect(sale.row).toMatchObject({ cash_sales: 26.55, safe_drop_total: 26.55, drawer_variance: 0, variance_flagged: false, approval_status: 'approved', rejection_reason: null });
        expect(state.synced).toBe(1);
        expect(state.notes[0]).toMatchObject({ type: 'SALES_APPROVED', user_ids: ['u-emp'] });
    });

    it('records a real correction, with the employee\'s original figures', async () => {
        await ownerFixAndApprove({ authUser: owner, shiftId: 's1', itemId: 'i1', clerks: [{ shift_sale_id: 'r2', cash_sales: '26.55', eftpos_sales: '316.65' }] });
        const sale = state.updates.find((u) => u.table === 'ShiftSale')!;
        expect(sale.row).toMatchObject({ corrected_by: 'u-owner', corrected_from: { cash_sales: 23.55, eftpos_sales: 316.65 } });
        expect(typeof sale.row.corrected_at).toBe('string');
    });

    it('does not mark it corrected when the owner approves the figures unchanged', async () => {
        await ownerFixAndApprove({ authUser: owner, shiftId: 's1', itemId: 'i1', clerks: [{ shift_sale_id: 'r2', cash_sales: '23.55', eftpos_sales: '316.65' }] });
        const sale = state.updates.find((u) => u.table === 'ShiftSale')!;
        expect(sale.row).not.toHaveProperty('corrected_by');
        expect(sale.row.approval_status).toBe('approved');
    });

    it('refuses a clerk that is not sent back, and empty figures', async () => {
        expect(await ownerFixAndApprove({ authUser: owner, shiftId: 's1', itemId: 'i1', clerks: [{ shift_sale_id: 'r1', cash_sales: 1, eftpos_sales: 1 }] }))
            .toMatchObject({ ok: false, status: 400 });
        expect(await ownerFixAndApprove({ authUser: owner, shiftId: 's1', itemId: 'i1', clerks: [{ shift_sale_id: 'r2', cash_sales: '', eftpos_sales: '' }] }))
            .toMatchObject({ ok: false, status: 400 });
        expect(state.updates.filter((u) => u.table === 'ShiftSale')).toHaveLength(0);
    });
});

describe('Edit before approving a WAITING entry (2026-11-22)', () => {
    beforeEach(() => {
        // Clerk 1 approved, Clerk 2 waiting.
        state.rows[1] = { ...state.rows[1], approval_status: 'pending', rejection_reason: null };
    });

    it('corrects and approves the waiting clerk, records the correction, and only touches waiting rows', async () => {
        const result = await ownerFixAndApprove({ authUser: owner, shiftId: 's1', itemId: 'i1', from: 'pending', clerks: [{ shift_sale_id: 'r2', cash_sales: '26.55', eftpos_sales: '300' }] });
        expect(result).toEqual({ ok: true, rows: 1 });
        const sale = state.updates.find((u) => u.table === 'ShiftSale')!;
        expect(sale.filters).toContainEqual(['shift_sale_id', 'r2']);
        // Guarded on the state it was read in: a clerk resubmitted or decided meanwhile is left alone.
        expect(sale.filters).toContainEqual(['approval_status', 'pending']);
        expect(sale.row).toMatchObject({ cash_sales: 26.55, eftpos_sales: 300, approval_status: 'approved', corrected_by: 'u-owner', corrected_from: { cash_sales: 23.55, eftpos_sales: 316.65 } });
        expect(state.notes[0]).toMatchObject({ type: 'SALES_APPROVED', title: '✅ Sales corrected and approved' });
    });

    it('unchanged figures are a plain approval: no correction, and the employee is told "approved"', async () => {
        await ownerFixAndApprove({ authUser: owner, shiftId: 's1', itemId: 'i1', from: 'pending', clerks: [{ shift_sale_id: 'r2', cash_sales: '23.55', eftpos_sales: '316.65' }] });
        const sale = state.updates.find((u) => u.table === 'ShiftSale')!;
        expect(sale.row).not.toHaveProperty('corrected_by');
        expect(state.notes[0]).toMatchObject({ title: '✅ Sales approved' });
        expect(state.notes[0].message).toMatch(/were approved\./);
    });

    it('will not edit an approved clerk, and says so when nothing is waiting', async () => {
        expect(await ownerFixAndApprove({ authUser: owner, shiftId: 's1', itemId: 'i1', from: 'pending', clerks: [{ shift_sale_id: 'r1', cash_sales: 1, eftpos_sales: 1 }] }))
            .toMatchObject({ ok: false, status: 400 });
        state.rows[1] = { ...state.rows[1], approval_status: 'approved' };
        expect(await ownerFixAndApprove({ authUser: owner, shiftId: 's1', itemId: 'i1', from: 'pending', clerks: [{ shift_sale_id: 'r2', cash_sales: 1, eftpos_sales: 1 }] }))
            .toMatchObject({ ok: false, status: 409 });
        expect(state.updates.filter((u) => u.table === 'ShiftSale')).toHaveLength(0);
    });

    it('the sent-back Fix & approve does not act on a waiting clerk', async () => {
        expect(await ownerFixAndApprove({ authUser: owner, shiftId: 's1', itemId: 'i1', clerks: [{ shift_sale_id: 'r2', cash_sales: 1, eftpos_sales: 1 }] }))
            .toMatchObject({ ok: false, status: 409 });
    });
});

describe('ownerDiscardSentBack', () => {
    it('removes only the sent-back clerk and sends the task back', async () => {
        const result = await ownerDiscardSentBack({ authUser: owner, shiftId: 's1', itemId: 'i1' });
        expect(result).toEqual({ ok: true, rows: 1 });
        const del = state.deletes.find((d) => d.table === 'ShiftSale')!;
        expect(del.filters).toContainEqual(['in:shift_sale_id', ['r2']]);
        expect(state.synced).toBe(1);
        expect(state.notes[0]).toMatchObject({ type: 'SALES_REJECTED', title: '🧾 Please enter your sales again' });
    });

    it('hands the task link to a surviving clerk when the task\'s own row is the one sent back', async () => {
        state.rows = [
            { ...base, shift_sale_id: 'r1', checklist_item_id: 'i1', operator_label: 'Clerk 1', approval_status: 'rejected' },
            { ...base, shift_sale_id: 'r2', checklist_item_id: null, operator_label: 'Clerk 2', approval_status: 'approved' },
        ];
        await ownerDiscardSentBack({ authUser: owner, shiftId: 's1', itemId: 'i1' });
        const sales = state.updates.filter((u) => u.table === 'ShiftSale');
        expect(sales[0]).toMatchObject({ row: { checklist_item_id: null }, filters: [['shift_sale_id', 'r1']] });
        expect(sales[1]).toMatchObject({ row: { checklist_item_id: 'i1' }, filters: [['shift_sale_id', 'r2']] });
    });

    it('refuses when nothing is sent back', async () => {
        state.rows = state.rows.map((r) => ({ ...r, approval_status: 'approved' }));
        expect(await ownerDiscardSentBack({ authUser: owner, shiftId: 's1', itemId: 'i1' })).toMatchObject({ ok: false, status: 409 });
    });
});
