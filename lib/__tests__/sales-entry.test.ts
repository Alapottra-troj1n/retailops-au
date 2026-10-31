/**
 * Tests for lib/sales-entry.ts — the Sales Entry task's safe-drop rule.
 *
 * The fixture is the real docket the owner supplied: SHIFT REPORT #1871,
 * Clerk 2, 23/08/2026, with its separate SAFE DROP slip (Value 32.65).
 *
 *     Opening float 350.00 + CASH Sales 33.65 - SAFE DROP 32.65 = 351.00
 *
 * $1.00 left above the float — under the $2.00 threshold, so no alert.
 */

import { describe, it, expect } from 'vitest';
import {
    computeSalesVariance,
    isSalesEntryEditable,
    isSalesEntryTask,
    normaliseThreshold,
    validateSalesThreshold,
    validateSalesReminderSettings,
    normaliseSalesReminderSettings,
    describeLead,
    isOrderCategoryItem,
    SALES_VARIANCE_DEFAULT_THRESHOLD,
} from '@/lib/sales-entry';

const DOCKET_1871 = { cash_sales: 33.65, safe_drop_total: 32.65, safe_drop_slip_total: 32.65 };

describe('computeSalesVariance — the real docket', () => {
    it('reads $1.00 left in the drawer and does not flag it', () => {
        const v = computeSalesVariance(DOCKET_1871);
        expect(v.drawer_variance).toBe(1);
        expect(v.slip_difference).toBe(0);
        expect(v.flagged).toBe(false);
        expect(v.reasons).toEqual([]);
    });
});

describe('computeSalesVariance — the $2.00 threshold', () => {
    it('defaults to $2.00', () => {
        expect(SALES_VARIANCE_DEFAULT_THRESHOLD).toBe(2);
    });

    it('flags exactly $2.00', () => {
        const v = computeSalesVariance({ cash_sales: 34.65, safe_drop_total: 32.65 });
        expect(v.drawer_variance).toBe(2);
        expect(v.flagged).toBe(true);
    });

    it('does not flag $1.99', () => {
        const v = computeSalesVariance({ cash_sales: 34.64, safe_drop_total: 32.65 });
        expect(v.drawer_variance).toBe(1.99);
        expect(v.flagged).toBe(false);
    });

    it('is not fooled by float noise at the boundary', () => {
        // 0.1 + 0.2 style drift must not turn $2.00 into $1.9999999.
        const v = computeSalesVariance({ cash_sales: 2.3, safe_drop_total: 0.3 });
        expect(v.flagged).toBe(true);
    });

    it('flags a drawer short of the float — the "should be 350, left 347" case', () => {
        // Dropped $3 more than was taken in cash: the drawer is $3 under the float.
        const v = computeSalesVariance({ cash_sales: 100, safe_drop_total: 103 });
        expect(v.drawer_variance).toBe(-3);
        expect(v.flagged).toBe(true);
        expect(v.reasons[0]).toMatch(/under the float/);
    });

    it('flags cash left over in the drawer', () => {
        const v = computeSalesVariance({ cash_sales: 50, safe_drop_total: 45 });
        expect(v.drawer_variance).toBe(5);
        expect(v.reasons[0]).toMatch(/left in the drawer/);
    });

    it('honours a business threshold other than $2', () => {
        expect(computeSalesVariance({ cash_sales: 50, safe_drop_total: 45 }, 10).flagged).toBe(false);
        expect(computeSalesVariance({ cash_sales: 50, safe_drop_total: 49.5 }, 0.5).flagged).toBe(true);
    });
});

describe('computeSalesVariance — the safe-drop slip', () => {
    it('flags a slip that disagrees with the docket by the threshold', () => {
        const v = computeSalesVariance({ ...DOCKET_1871, safe_drop_slip_total: 30.65 });
        expect(v.slip_difference).toBe(-2);
        expect(v.flagged).toBe(true);
        expect(v.reasons.some((r) => /slip/.test(r))).toBe(true);
    });

    it('ignores a missing slip', () => {
        const v = computeSalesVariance({ cash_sales: 33.65, safe_drop_total: 32.65, safe_drop_slip_total: null });
        expect(v.slip_difference).toBeNull();
        expect(v.flagged).toBe(false);
    });
});

describe('normaliseThreshold', () => {
    it('falls back to $2 for nonsense', () => {
        expect(normaliseThreshold(null)).toBe(2);
        expect(normaliseThreshold('abc')).toBe(2);
        expect(normaliseThreshold(0)).toBe(2);
        expect(normaliseThreshold(-1)).toBe(2);
    });

    it('accepts a numeric string from Postgres', () => {
        expect(normaliseThreshold('2.00')).toBe(2);
        expect(normaliseThreshold('5.50')).toBe(5.5);
    });
});

describe('isSalesEntryEditable', () => {
    it('is editable before clock-out while the task window is open', () => {
        expect(isSalesEntryEditable(null, true)).toBe(true);
        expect(isSalesEntryEditable({ locked_at: null }, true)).toBe(true);
    });

    it('locks at clock-out', () => {
        expect(isSalesEntryEditable({ locked_at: '2026-08-23T10:08:00Z' }, true)).toBe(false);
    });

    it('locks once the task window has closed', () => {
        expect(isSalesEntryEditable(null, false)).toBe(false);
    });
});

describe('isSalesEntryTask', () => {
    it('recognises the item type', () => {
        expect(isSalesEntryTask({ item_type: 'sales_entry' })).toBe(true);
        expect(isSalesEntryTask({ item_type: 'task' })).toBe(false);
        expect(isSalesEntryTask(null)).toBe(false);
    });
});

describe('validateSalesThreshold — the owner\'s limit', () => {
    it('accepts dollars as a number or text, with or without $', () => {
        expect(validateSalesThreshold(5)).toEqual({ value: 5 });
        expect(validateSalesThreshold('2.50')).toEqual({ value: 2.5 });
        expect(validateSalesThreshold('$10')).toEqual({ value: 10 });
    });

    it('rounds to whole cents', () => {
        expect(validateSalesThreshold(2.005)).toEqual({ value: 2.01 });
    });

    it('refuses blanks, nonsense and out-of-range amounts', () => {
        expect('error' in validateSalesThreshold('')).toBe(true);
        expect('error' in validateSalesThreshold('abc')).toBe(true);
        expect('error' in validateSalesThreshold(0)).toBe(true);
        expect('error' in validateSalesThreshold(0.49)).toBe(true);
        expect('error' in validateSalesThreshold(1000.01)).toBe(true);
    });

    it('a $5 limit lets the $3 short drawer through and still catches $5', () => {
        expect(computeSalesVariance({ cash_sales: 100, safe_drop_total: 103 }, 5).flagged).toBe(false);
        expect(computeSalesVariance({ cash_sales: 100, safe_drop_total: 105 }, 5).flagged).toBe(true);
    });
});

describe('sales reminder settings', () => {
    it('defaults to on, 30 minutes — also before migration 051', () => {
        expect(normaliseSalesReminderSettings(null)).toEqual({ sales_reminder_enabled: true, sales_reminder_lead_minutes: 30 });
    });

    it('keeps a stored choice and repairs an out-of-range one', () => {
        expect(normaliseSalesReminderSettings({ sales_reminder_enabled: false, sales_reminder_lead_minutes: 60 }))
            .toEqual({ sales_reminder_enabled: false, sales_reminder_lead_minutes: 60 });
        expect(normaliseSalesReminderSettings({ sales_reminder_lead_minutes: 5 }).sales_reminder_lead_minutes).toBe(30);
    });

    it('validates only the keys sent', () => {
        expect(validateSalesReminderSettings({ sales_reminder_lead_minutes: 45 })).toEqual({ updates: { sales_reminder_lead_minutes: 45 } });
        expect(validateSalesReminderSettings({ sales_reminder_enabled: false })).toEqual({ updates: { sales_reminder_enabled: false } });
        expect(validateSalesReminderSettings({})).toEqual({ updates: {} });
    });

    it('refuses a lead outside 10 minutes – 4 hours, or a non-boolean switch', () => {
        expect('error' in validateSalesReminderSettings({ sales_reminder_lead_minutes: 5 })).toBe(true);
        expect('error' in validateSalesReminderSettings({ sales_reminder_lead_minutes: 241 })).toBe(true);
        expect('error' in validateSalesReminderSettings({ sales_reminder_lead_minutes: 30.5 })).toBe(true);
        expect('error' in validateSalesReminderSettings({ sales_reminder_enabled: 'yes' })).toBe(true);
    });

    it('describes the lead in words', () => {
        expect(describeLead(30)).toBe('30 minutes');
        expect(describeLead(60)).toBe('1 hour');
        expect(describeLead(90)).toBe('1 hour 30 minutes');
    });
});

describe('order templates take order categories only', () => {
    it('recognises an order-category row by its marker', () => {
        expect(isOrderCategoryItem('Complete product order checklist tasks for Dairy. [category_id:4f1c-22]')).toBe(true);
    });

    it('treats anything else — a plain task, a sales entry — as not a category row', () => {
        expect(isOrderCategoryItem('Photograph the end-of-shift report')).toBe(false);
        expect(isOrderCategoryItem(null)).toBe(false);
        expect(isOrderCategoryItem(undefined)).toBe(false);
        expect(isOrderCategoryItem('category_id: but no brackets')).toBe(false);
    });
});
