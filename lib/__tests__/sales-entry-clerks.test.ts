import { describe, it, expect } from 'vitest';
import { autoSafeDropNote, checkClerkSafeDrop, clerkFiguresFromRow, clerkRowsFromReading } from '@/lib/sales-entry';
import { normaliseExtraction } from '@/lib/receipt-extract';

const f = (value: string | number | null, confidence = 0.95) => ({ value, confidence });

describe('checkClerkSafeDrop', () => {
    it('counts the safe drop as the cash, and flags from $2.00', () => {
        expect(checkClerkSafeDrop({ operator_label: 'Clerk 1', pos_cash_sales: 33.65, safe_drop_total: 32.65 }))
            .toEqual({ operator_label: 'Clerk 1', counted_cash: 32.65, difference: 1, flagged: false });
        expect(checkClerkSafeDrop({ operator_label: 'Clerk 2', pos_cash_sales: 100, safe_drop_total: 98 }).flagged).toBe(true);
        expect(checkClerkSafeDrop({ operator_label: 'Clerk 2', pos_cash_sales: 100, safe_drop_total: 98.01 }).flagged).toBe(false);
    });

    it('falls back to POS cash with no safe drop, and never flags', () => {
        expect(checkClerkSafeDrop({ operator_label: 'C', pos_cash_sales: 40, safe_drop_total: null }))
            .toEqual({ operator_label: 'C', counted_cash: 40, difference: null, flagged: false });
    });

    it('uses the owner limit', () => {
        expect(checkClerkSafeDrop({ operator_label: 'C', pos_cash_sales: 100, safe_drop_total: 96 }, 5).flagged).toBe(false);
    });
});

describe('autoSafeDropNote', () => {
    it('writes short / over / matches', () => {
        expect(autoSafeDropNote(33.65, 32.65)).toBe('Safe drop was short by $1.00 (POS cash $33.65, safe drop $32.65).');
        expect(autoSafeDropNote(30, 32.5)).toBe('Safe drop was over by $2.50 (POS cash $30.00, safe drop $32.50).');
        expect(autoSafeDropNote(30, 30)).toBe('Safe drop matches cash sales (POS cash $30.00, safe drop $30.00).');
        expect(autoSafeDropNote(30, null)).toBe('');
    });
});

describe('clerkFiguresFromRow', () => {
    it('reads new rows (cash = safe drop) back into POS cash', () => {
        expect(clerkFiguresFromRow({ cash_sales: 32.65, safe_drop_total: 32.65, drawer_variance: 1 }))
            .toEqual({ pos_cash_sales: 33.65, safe_drop_total: 32.65 });
    });
    it('reads older rows (cash = POS) as they are', () => {
        expect(clerkFiguresFromRow({ cash_sales: 33.65, safe_drop_total: 32.65, drawer_variance: 1 }))
            .toEqual({ pos_cash_sales: 33.65, safe_drop_total: 32.65 });
        expect(clerkFiguresFromRow({ cash_sales: 50, safe_drop_total: 0, drawer_variance: null }))
            .toEqual({ pos_cash_sales: 50, safe_drop_total: null });
    });
});

describe('normaliseExtraction — two clerk dockets in one photo', () => {
    it('returns every clerk the model listed', () => {
        const out = normaliseExtraction({
            operator_label: f('Clerk 1'), cash_sales: f(33.65), eftpos_sales: f(372.3), nett_sales: f(405.95),
            clerks: [
                { operator_label: f('Clerk 1'), cash_sales: f(33.65), eftpos_sales: f(372.3), nett_sales: f(405.95), safe_drop_total: f(32.65), safe_drop_slip_total: f(32.65) },
                { operator_label: f('Clerk 2'), cash_sales: f(120), eftpos_sales: f(80), nett_sales: f(200), safe_drop_total: f(117), safe_drop_slip_total: f(null, 0) },
            ],
        }, 'test', null, null);
        expect(out.status).not.toBe('unreadable');
        expect(out.clerks.map((c) => c.operator_label.value)).toEqual(['Clerk 1', 'Clerk 2']);
        expect(out.clerks[1].safe_drop_total.value).toBe(117);
    });

    it('falls back to the top-level docket as one clerk', () => {
        const out = normaliseExtraction({
            operator_label: f('Clerk 2'), cash_sales: f(33.65), eftpos_sales: f(372.3), nett_sales: f(405.95), safe_drop_total: f(32.65),
        }, 'test', null, null);
        expect(out.clerks).toHaveLength(1);
        expect(out.clerks[0].operator_label.value).toBe('Clerk 2');
        expect(out.clerks[0].safe_drop_total.value).toBe(32.65);
    });
});

describe('clerkRowsFromReading — the form rows both sales forms fill', () => {
    it('puts the safe drop in cash sales and writes the note', () => {
        const rows = clerkRowsFromReading([
            { operator_label: f('Clerk 1'), cash_sales: f(122), eftpos_sales: f(80), safe_drop_total: f(119), safe_drop_slip_total: f(null) },
            { operator_label: f('Clerk 2'), cash_sales: f(76.2), eftpos_sales: f(233.1), safe_drop_total: f(null), safe_drop_slip_total: f(76.3) },
        ]);
        expect(rows).toEqual([
            { operator_label: 'Clerk 1', cash_sales: '119', eftpos_sales: '80', notes: 'Safe drop was short by $3.00 (POS cash $122.00, safe drop $119.00).', pos_cash_sales: '122' },
            { operator_label: 'Clerk 2', cash_sales: '76.3', eftpos_sales: '233.1', notes: 'Safe drop was over by $0.10 (POS cash $76.20, safe drop $76.30).', pos_cash_sales: '76.2' },
        ]);
    });
    it('uses POS cash with no note when no safe drop was read', () => {
        const [row] = clerkRowsFromReading(undefined, { operator_label: f(null), cash_sales: f(40), eftpos_sales: f(10) });
        expect(row).toEqual({ operator_label: 'Clerk 1', cash_sales: '40', eftpos_sales: '10', notes: '', pos_cash_sales: '' });
    });
});

describe('clerkFiguresFromRow — typed by hand', () => {
    it('has no POS cash to check against', () => {
        expect(clerkFiguresFromRow({ cash_sales: 50, safe_drop_total: 50, drawer_variance: null }))
            .toEqual({ pos_cash_sales: null, safe_drop_total: 50 });
    });
});
