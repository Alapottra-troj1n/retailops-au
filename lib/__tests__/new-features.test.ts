import { describe, it, expect } from 'vitest';
import { isNewFeature, NEW_FEATURE_DAYS } from '@/lib/new-features';

describe('NEW badges last 30 days', () => {
    it('shows from the release date for 30 days, then not', () => {
        expect(NEW_FEATURE_DAYS).toBe(30);
        expect(isNewFeature('sales_entry', new Date('2026-10-30T12:00:00Z'))).toBe(false); // before release
        expect(isNewFeature('sales_entry', new Date('2026-10-31T00:00:00Z'))).toBe(true);
        expect(isNewFeature('sales_entry', new Date('2026-11-29T23:59:00Z'))).toBe(true);  // day 30
        expect(isNewFeature('sales_entry', new Date('2026-11-30T00:00:00Z'))).toBe(false); // gone
    });

    it('the task scheduling features are new from their release', () => {
        expect(isNewFeature('timed_tasks', new Date('2026-12-20T00:00:00Z'))).toBe(true);
        expect(isNewFeature('monthly_window', new Date('2027-01-16T00:00:00Z'))).toBe(false);
    });
});
