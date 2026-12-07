import { describe, it, expect } from 'vitest';
import { salePhotos, dayPhotos } from '@/components/sales/sales-day-sheet';
import type { ShiftRecord } from '@/components/sales/shift-form-panel';

const rec = (over: Partial<ShiftRecord>): ShiftRecord => ({
    shift_sale_id: 's1',
    trading_date: '2026-12-07',
    operator_label: 'Clerk 1',
    notes: null,
    ...over,
});

describe('salePhotos — every receipt of an approved sale', () => {
    it('lists all image_paths, each served by its index', () => {
        const photos = salePhotos(rec({ image_path: 'a.jpg', image_paths: ['a.jpg', 'b.jpg', 'c.jpg'] }));
        expect(photos.map(p => p.url)).toEqual([
            '/api/sales/shifts/s1/image?i=0',
            '/api/sales/shifts/s1/image?i=1',
            '/api/sales/shifts/s1/image?i=2',
        ]);
    });

    it('falls back to the single image_path of older entries', () => {
        expect(salePhotos(rec({ image_path: 'old.jpg', image_paths: null })).map(p => p.path)).toEqual(['old.jpg']);
    });

    it('shows nothing once the photos were purged, or when there are none', () => {
        expect(salePhotos(rec({ image_paths: ['a.jpg'], image_purged_at: '2026-12-01T00:00:00Z' }))).toEqual([]);
        expect(salePhotos(rec({}))).toEqual([]);
    });
});

describe('dayPhotos — the day once', () => {
    it('shows receipts shared by two clerks of one staff entry only once', () => {
        const day = [
            rec({ shift_sale_id: 's1', operator_label: 'Clerk 1', image_paths: ['a.jpg', 'b.jpg'] }),
            rec({ shift_sale_id: 's2', operator_label: 'Clerk 2', image_paths: ['a.jpg', 'b.jpg', 'c.jpg'] }),
        ];
        const photos = dayPhotos(day);
        expect(photos.map(p => p.path)).toEqual(['a.jpg', 'b.jpg', 'c.jpg']);
        expect(photos[2].url).toBe('/api/sales/shifts/s2/image?i=2');
    });
});
