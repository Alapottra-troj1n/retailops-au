import { describe, it, expect } from 'vitest';
import { isPhotoValue } from '@/components/compliance/compliance-photo';
import { getNotificationRoute } from '@/lib/notification-routes';

/**
 * A compliance photo field stores the uploaded image's URL as its value. The
 * report surfaces rendered that value as text — a storage URL in the reading
 * box — so `isPhotoValue` is what decides a value is a picture to show.
 */
describe('isPhotoValue', () => {
    const STORAGE = 'https://proj.supabase.co/storage/v1/object/public/checklist_proofs/u-1/1-abc.jpg';

    it('treats any http(s) value on a photo field as a photo', () => {
        expect(isPhotoValue('photo', STORAGE)).toBe(true);
        expect(isPhotoValue('photo', 'https://example.com/anything')).toBe(true);
    });

    it('does not treat text typed into a photo field as a photo', () => {
        expect(isPhotoValue('photo', 'not attached')).toBe(false);
        expect(isPhotoValue('photo', '')).toBe(false);
        expect(isPhotoValue('photo', null)).toBe(false);
    });

    it('recognises a storage image URL on a field whose type is unknown (older rows)', () => {
        expect(isPhotoValue(undefined, STORAGE)).toBe(true);
        expect(isPhotoValue('text', STORAGE + '?t=1')).toBe(true);
    });

    it('never mistakes a reading or an ordinary link for a photo', () => {
        expect(isPhotoValue('number', '4.5')).toBe(false);
        expect(isPhotoValue('text', 'https://example.com/page')).toBe(false);
        expect(isPhotoValue('text', 'https://proj.supabase.co/storage/v1/object/public/documents/x.pdf')).toBe(false);
    });
});

describe('COMPLIANCE_SUBMITTED routes to the reports tab', () => {
    it('sends owners and managers to their compliance reports, nobody else anywhere', () => {
        expect(getNotificationRoute('COMPLIANCE_SUBMITTED', 'sub-1', 'owner')).toBe('/owner/compliance?tab=reports');
        expect(getNotificationRoute('COMPLIANCE_SUBMITTED', 'sub-1', 'manager')).toBe('/manager/compliance?tab=reports');
        expect(getNotificationRoute('COMPLIANCE_SUBMITTED', 'sub-1', 'employee')).toBeNull();
    });
});
