import { describe, it, expect } from 'vitest';
import { parseReviewSave, planReviewSave, type ReviewSaveInput } from '@/lib/sales-review';

/*
 * The owner's full edit of a staff Sales Entry (2026-11-26): Save draft and
 * Save & approve, add / remove clerks, photos, and the stale-edit guard.
 */

type Row = Record<string, any>;
const T1 = '2026-11-25T09:00:00+00:00';
const clerk1: Row = {
    shift_sale_id: 'c1', checklist_item_id: 'item1', operator_label: 'Clerk 1', cash_sales: 100, eftpos_sales: 50,
    safe_drop_total: 100, drawer_variance: null, notes: null, approval_status: 'pending', entered_by: 'u-emp',
    image_paths: ['b1/sales-task/a.jpg'], updated_at: T1, edit_count: 0,
};
const clerk2: Row = {
    shift_sale_id: 'c2', checklist_item_id: null, operator_label: 'Clerk 2', cash_sales: 80, eftpos_sales: 20,
    safe_drop_total: 80, drawer_variance: null, notes: null, approval_status: 'pending', entered_by: 'u-emp',
    image_paths: ['b1/sales-task/a.jpg'], updated_at: T1, edit_count: 0,
};
const send = (r: Row, over: Row = {}) => ({
    shift_sale_id: r.shift_sale_id, updated_at: r.updated_at, operator_label: r.operator_label,
    safe_drop_total: String(r.cash_sales), pos_cash_sales: '', eftpos_sales: String(r.eftpos_sales), notes: r.notes, ...over,
});
const plan = (input: Partial<ReviewSaveInput>, rows: Row[] = [clerk1, clerk2]) => planReviewSave({
    rows,
    input: { clerks: [], loaded_ids: ['c1', 'c2'], image_paths: ['b1/sales-task/a.jpg'], approve: false, ...input },
    itemId: 'item1',
    threshold: 2,
    reviewerId: 'u-owner',
    now: '2026-11-26T01:00:00.000Z',
    insertBase: { business_id: 'b1', shift_id: 's1', trading_date: '2026-11-25', entered_by_employee_id: 'e1' },
});

describe('planReviewSave', () => {
    it('Save draft changes one clerk and approves nothing', () => {
        const p = plan({ clerks: [send(clerk1, { safe_drop_total: '105' }), send(clerk2)] });
        expect(p.ok).toBe(true);
        if (!p.ok) return;
        expect(p.updates).toHaveLength(1);
        expect(p.updates[0].id).toBe('c1');
        expect(p.updates[0].patch.cash_sales).toBe(105);
        expect(p.updates[0].patch.approval_status).toBeUndefined();
        expect(p.updates[0].patch.corrected_from).toEqual({ cash_sales: 100, eftpos_sales: 50 });
        expect(p.approvedLabels).toEqual([]);
    });

    it('Save & approve approves every clerk shown, changed or not', () => {
        const p = plan({ approve: true, clerks: [send(clerk1, { safe_drop_total: '105' }), send(clerk2)] });
        if (!p.ok) throw new Error(p.error);
        expect(p.updates.map((u) => [u.id, u.patch.approval_status])).toEqual([['c1', 'approved'], ['c2', 'approved']]);
        expect(p.updates[1].patch.cash_sales).toBeUndefined();
        expect(p.approvedLabels).toEqual(['Clerk 1', 'Clerk 2']);
    });

    it('keeps the employee\'s original figures across a second draft', () => {
        const drafted = { ...clerk1, cash_sales: 105, safe_drop_total: 105, corrected_from: { cash_sales: 100, eftpos_sales: 50 }, corrected_by: 'u-owner' };
        const p = plan({ clerks: [send(drafted, { safe_drop_total: '110' }), send(clerk2)] }, [drafted, clerk2]);
        if (!p.ok) throw new Error(p.error);
        expect(p.updates[0].patch.corrected_from).toEqual({ cash_sales: 100, eftpos_sales: 50 });
    });

    it('adds another clerk with the photos on screen', () => {
        const p = plan({ approve: false, clerks: [send(clerk1), send(clerk2), { operator_label: 'Clerk 3', safe_drop_total: '40', eftpos_sales: '' }] });
        if (!p.ok) throw new Error(p.error);
        expect(p.inserts).toHaveLength(1);
        expect(p.inserts[0]).toMatchObject({ operator_label: 'Clerk 3', cash_sales: 40, approval_status: 'pending', checklist_item_id: null, shift_id: 's1', entered_by: 'u-owner', image_paths: ['b1/sales-task/a.jpg'] });
    });

    it('skips a blank new row', () => {
        const p = plan({ approve: true, clerks: [send(clerk1), send(clerk2), { operator_label: 'Clerk 3', safe_drop_total: '', eftpos_sales: '' }] });
        if (!p.ok) throw new Error(p.error);
        expect(p.inserts).toHaveLength(0);
    });

    it('removing clerk 1 hands the task to the next clerk', () => {
        const p = plan({ clerks: [send(clerk2)] });
        if (!p.ok) throw new Error(p.error);
        expect(p.deletes).toEqual(['c1']);
        expect(p.unlinkPrimary).toBe('c1');
        expect(p.updates).toEqual([expect.objectContaining({ id: 'c2', patch: expect.objectContaining({ checklist_item_id: 'item1' }) })]);
    });

    it('refuses to remove every clerk', () => {
        const p = plan({ clerks: [] });
        expect(p).toMatchObject({ ok: false, status: 400 });
    });

    it('refuses a clerk changed since the form loaded', () => {
        const p = plan({ clerks: [send(clerk1, { updated_at: '2026-11-24T00:00:00+00:00' }), send(clerk2)] });
        expect(p).toMatchObject({ ok: false, status: 409 });
    });

    it('leaves a clerk the employee added meanwhile alone, photos included', () => {
        const late: Row = { ...clerk2, shift_sale_id: 'c9', image_paths: ['b1/sales-task/late.jpg'] };
        const p = plan({ approve: true, image_paths: ['b1/sales-task/new.jpg'], clerks: [send(clerk1), send(clerk2)] }, [clerk1, clerk2, late]);
        if (!p.ok) throw new Error(p.error);
        expect(p.updates.map((u) => u.id)).toEqual(['c1', 'c2']);
        expect(p.photosToDelete).toEqual(['b1/sales-task/a.jpg']);
        expect(p.updates[0].patch.image_paths).toEqual(['b1/sales-task/new.jpg']);
    });

    it('re-checks the safe drop against the docket POS cash', () => {
        const p = plan({ clerks: [send(clerk1, { safe_drop_total: '95', pos_cash_sales: '100' }), send(clerk2)] });
        if (!p.ok) throw new Error(p.error);
        expect(p.updates[0].patch).toMatchObject({ cash_sales: 95, drawer_variance: 5, variance_flagged: true });
    });

    it('a draft with nothing changed is refused; an approve is not', () => {
        expect(plan({ clerks: [send(clerk1), send(clerk2)] })).toMatchObject({ ok: false, status: 400 });
        expect(plan({ approve: true, clerks: [send(clerk1), send(clerk2)] }).ok).toBe(true);
    });

    it('rejects a negative amount', () => {
        expect(plan({ clerks: [send(clerk1, { safe_drop_total: '-1' }), send(clerk2)] })).toMatchObject({ ok: false, status: 400 });
    });
});

describe('parseReviewSave', () => {
    it('needs a clerks array and reads approve strictly', () => {
        expect(parseReviewSave({})).toBeNull();
        expect(parseReviewSave({ clerks: [], approve: 'yes' })).toMatchObject({ approve: false, loaded_ids: [], image_paths: [] });
        expect(parseReviewSave({ clerks: [], approve: true, image_paths: ['a', 'a', ''] })).toMatchObject({ approve: true, image_paths: ['a'] });
    });
});
