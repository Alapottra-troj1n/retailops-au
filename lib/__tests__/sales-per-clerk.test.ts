import { describe, it, expect, vi, beforeEach } from 'vitest';

/*
 * Sales Entry, one clerk at a time (2026-11-07). A supermarket closes its two
 * registers at different times: clerk 1 is entered and approved, then clerk 2
 * is entered later and waits on its own. Also: the owner's default number of
 * clerk rows, and a new photo's reading merged into the rows already on screen
 * (photos already read are never sent to the AI again).
 */

let tables: Record<string, any[]> = {};
let updates: Array<{ table: string; row: any; filters: Array<[string, unknown]> }> = [];

function query(table: string) {
    const filters: Array<[string, unknown]> = [];
    let update: any = null;
    let single = false;
    const rows = () => (tables[table] ?? []).filter((r) => filters.every(([c, v]) =>
        c.startsWith('in:') ? (v as unknown[]).includes(r[c.slice(3)])
            : c.startsWith('is:') ? (r[c.slice(3)] ?? null) === v
                : c === 'business_id' ? true : r[c] === v));
    const q: any = {
        select: () => q,
        update: (r: any) => { update = r; return q; },
        eq: (c: string, v: unknown) => { filters.push([c, v]); return q; },
        in: (c: string, v: unknown) => { filters.push([`in:${c}`, v]); return q; },
        is: (c: string, v: unknown) => { filters.push([`is:${c}`, v]); return q; },
        maybeSingle: () => { single = true; return q; },
        then: (res: any, rej: any) => {
            if (update) {
                const hit = rows();
                updates.push({ table, row: update, filters });
                hit.forEach((r) => Object.assign(r, update));
                return Promise.resolve({ data: hit, error: null }).then(res, rej);
            }
            const data = rows();
            return Promise.resolve({ data: single ? (data[0] ?? null) : data, error: null }).then(res, rej);
        },
    };
    return q;
}

vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ from: query }) }));
vi.mock('@/lib/notifications', () => ({ createNotification: vi.fn(async () => ({ success: true })) }));
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn(async () => undefined) }));
vi.mock('@/lib/sales-rollup', () => ({ syncDailySalesForDates: vi.fn(async () => []) }));

import { decideSalesEntry } from '../sales-approval-server';
import { entryApprovalStatus, salesTaskProgress } from '../sales-approval';
import {
    SALES_DEFAULT_CLERKS,
    mergeReadClerks,
    normaliseDefaultClerks,
    validateDefaultClerks,
    type MergeableClerkRow,
} from '../sales-entry';

const owner: any = { user_id: 'owner-1', business_id: 'biz-1', role: 'owner' };

describe('entryApprovalStatus', () => {
    it('reads the entry from its clerks: sent back, else waiting, else approved', () => {
        expect(entryApprovalStatus([])).toBeNull();
        expect(entryApprovalStatus([{ approval_status: 'approved' }, { approval_status: 'approved' }])).toBe('approved');
        expect(entryApprovalStatus([{ approval_status: 'approved' }, { approval_status: 'pending' }])).toBe('pending');
        expect(entryApprovalStatus([{ approval_status: 'pending' }, { approval_status: 'rejected' }])).toBe('rejected');
        // No status (before 054, or the owner's own entry) counts as approved.
        expect(entryApprovalStatus([{ approval_status: null }])).toBe('approved');
    });
});

describe('salesTaskProgress (2026-11-08)', () => {
    const r = (approval_status: string) => ({ approval_status });

    it('needs every clerk entered before clock-out, and every clerk approved before done', () => {
        expect(salesTaskProgress([], 2)).toMatchObject({ missing: 2, canClockOut: false, done: false });
        expect(salesTaskProgress([r('approved')], 2)).toMatchObject({ entered: 1, missing: 1, canClockOut: false, done: false });
        expect(salesTaskProgress([r('approved'), r('pending')], 2)).toMatchObject({ missing: 0, waiting: 1, canClockOut: true, done: false });
        expect(salesTaskProgress([r('approved'), r('approved')], 2)).toMatchObject({ canClockOut: true, done: true });
    });

    it('a clerk sent back blocks both', () => {
        expect(salesTaskProgress([r('approved'), r('rejected')], 2)).toMatchObject({ rejected: 1, canClockOut: false, done: false });
    });

    it('follows the owner setting, and more clerks than the setting is fine', () => {
        expect(salesTaskProgress([r('approved')], 1)).toMatchObject({ done: true });
        expect(salesTaskProgress([r('approved'), r('approved'), r('approved')], 2)).toMatchObject({ missing: 0, done: true });
    });
});

describe('default clerks per entry', () => {
    it('defaults to two and keeps a valid owner setting', () => {
        expect(SALES_DEFAULT_CLERKS).toBe(2);
        expect(normaliseDefaultClerks(undefined)).toBe(2);
        expect(normaliseDefaultClerks(4)).toBe(4);
        expect(normaliseDefaultClerks(0)).toBe(2);
        expect(normaliseDefaultClerks(11)).toBe(2);
    });

    it('accepts 1 to 10 whole clerks only', () => {
        expect(validateDefaultClerks(3)).toEqual({ value: 3 });
        expect(validateDefaultClerks('5')).toEqual({ value: 5 });
        expect(validateDefaultClerks(0)).toHaveProperty('error');
        expect(validateDefaultClerks(2.5)).toHaveProperty('error');
        expect(validateDefaultClerks(11)).toHaveProperty('error');
    });
});

describe('mergeReadClerks (only new photos are read)', () => {
    const row = (over: Partial<MergeableClerkRow>): MergeableClerkRow => ({
        operator_label: 'Clerk 1', cash_sales: '', eftpos_sales: '', notes: '', pos_cash: '', noteAuto: true, ...over,
    });
    const make = (i: number) => row({ operator_label: `Clerk ${i + 1}` });
    const read = (over: Record<string, string>) => ({ operator_label: 'Clerk 1', cash_sales: '', eftpos_sales: '', notes: '', pos_cash_sales: '', ...over });

    it('fills the next blank row with the new clerk and leaves the approved one alone', () => {
        const rows = [
            row({ operator_label: 'Clerk 1', cash_sales: '100', eftpos_sales: '200', locked: true }),
            row({ operator_label: 'Clerk 2' }),
        ];
        const out = mergeReadClerks(rows, [read({ operator_label: 'Clerk 2', cash_sales: '50', eftpos_sales: '70' })], make);
        expect(out).toHaveLength(2);
        expect(out[0]).toEqual(rows[0]);
        expect(out[1]).toMatchObject({ operator_label: 'Clerk 2', cash_sales: '50', eftpos_sales: '70' });
    });

    it("completes a clerk already on screen from a second photo, without overwriting what was there", () => {
        // Docket first (POS cash, card), then the safe-drop slip on its own.
        const rows = [row({ operator_label: 'Mia', cash_sales: '', eftpos_sales: '372.30', pos_cash: '33.65' })];
        const out = mergeReadClerks(rows, [read({ operator_label: 'mia', cash_sales: '32.65', eftpos_sales: '999' })], make);
        expect(out).toHaveLength(1);
        expect(out[0]).toMatchObject({ operator_label: 'Mia', cash_sales: '32.65', eftpos_sales: '372.30', pos_cash: '33.65' });
        expect(out[0].notes).toMatch(/short/i);
    });

    it('adds a row when there is no blank one, and never touches a locked row with the same name', () => {
        const rows = [row({ operator_label: 'Clerk 1', cash_sales: '10', locked: true })];
        const out = mergeReadClerks(rows, [read({ operator_label: 'Clerk 1', cash_sales: '20' })], make);
        expect(out).toHaveLength(2);
        expect(out[0].cash_sales).toBe('10');
        expect(out[1].cash_sales).toBe('20');
    });

    it("keeps a note the person wrote themselves", () => {
        const rows = [row({ operator_label: 'Clerk 1', notes: 'till jammed', noteAuto: false })];
        const out = mergeReadClerks(rows, [read({ cash_sales: '20', pos_cash_sales: '25', notes: 'auto' })], make);
        expect(out[0].notes).toBe('till jammed');
    });
});

describe('decideSalesEntry — the owner decides the clerks waiting', () => {
    beforeEach(() => {
        updates = [];
        tables = {
            ShiftChecklistItem: [{ checklist_item_id: 'item-1', shift_id: 'shift-1', business_id: 'biz-1', item_type: 'sales_entry', task_text: 'Sales' }],
            ShiftSale: [
                { shift_sale_id: 'c1', checklist_item_id: 'item-1', shift_id: 'shift-1', business_id: 'biz-1', approval_status: 'approved', trading_date: '2026-11-06', operator_label: 'Clerk 1', entered_by: 'emp-user' },
                { shift_sale_id: 'c2', checklist_item_id: null, shift_id: 'shift-1', business_id: 'biz-1', approval_status: 'pending', trading_date: '2026-11-06', operator_label: 'Clerk 2' },
            ],
            Employee: [],
        };
    });

    it('approves clerk 2 on its own, although clerk 1 (the task row) was approved earlier', async () => {
        const result = await decideSalesEntry({ authUser: owner, shiftId: 'shift-1', itemId: 'item-1', decision: 'approve', reason: null });
        expect(result).toEqual({ ok: true, status: 'approved', rows: 1 });
        const saleUpdate = updates.find((u) => u.table === 'ShiftSale')!;
        expect(saleUpdate.filters).toContainEqual(['in:shift_sale_id', ['c2']]);
        expect(tables.ShiftSale.find((r) => r.shift_sale_id === 'c2')!.approval_status).toBe('approved');
    });

    it('sends back only the waiting clerk; the approved one stays approved', async () => {
        const result = await decideSalesEntry({ authUser: owner, shiftId: 'shift-1', itemId: 'item-1', decision: 'reject', reason: 'Clerk 2 card total is off' });
        expect(result).toMatchObject({ ok: true, status: 'rejected', rows: 1 });
        expect(tables.ShiftSale.find((r) => r.shift_sale_id === 'c1')!.approval_status).toBe('approved');
        expect(tables.ShiftSale.find((r) => r.shift_sale_id === 'c2')!.approval_status).toBe('rejected');
    });

    it('says so when nothing is waiting', async () => {
        tables.ShiftSale[1].approval_status = 'approved';
        const result = await decideSalesEntry({ authUser: owner, shiftId: 'shift-1', itemId: 'item-1', decision: 'approve', reason: null });
        expect(result).toMatchObject({ ok: false, status: 409 });
    });
});
