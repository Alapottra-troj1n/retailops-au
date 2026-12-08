import { describe, it, expect, afterEach } from 'vitest';
import { normaliseVisitorExtraction, getVisitorExtractor } from '@/lib/visitor-extract';
import { validateAttachmentPaths, MAX_VISITOR_ATTACHMENTS } from '@/lib/visitor-utils';

const read = (raw: Record<string, unknown>) => normaliseVisitorExtraction(raw, 'test', null);

describe('normaliseVisitorExtraction — what fills the Record a visitor form', () => {
    it('a delivery docket: driver, supplier, phone digits, purpose', () => {
        const r = read({
            document_kind: 'delivery_docket',
            visitors: [{
                visitor_name: '  Sam   Driver ',
                visitor_company: 'Fresh Produce Co',
                visitor_phone: '+61 (0)412-345-678',
                visitor_type: 'delivery',
                visit_purpose: 'Delivery: fruit and veg (INV 4471)',
                arrived_time: '7.05',
            }],
        });
        expect(r.status).toBe('ok');
        expect(r.visitors).toEqual([{
            visitor_name: 'Sam Driver',
            visitor_company: 'Fresh Produce Co',
            visitor_phone: '0412345678',
            visitor_type: 'delivery',
            visit_purpose: 'Delivery: fruit and veg (INV 4471)',
            notes: null,
            arrived_time: '07:05',
        }]);
    });

    it('a supplier with no driver name still fills the company, and asks for the name', () => {
        const r = read({ document_kind: 'delivery_docket', visitors: [{ visitor_name: null, visitor_company: 'Lactalis' }] });
        expect(r.status).toBe('ok');
        expect(r.visitors[0].visitor_company).toBe('Lactalis');
        expect(r.warnings[0]).toMatch(/Type the name in/);
    });

    it('an ID card gives the NAME ONLY, whatever else the model returned', () => {
        const r = read({
            document_kind: 'id_card',
            visitors: [{
                visitor_name: 'Alex Citizen',
                visitor_company: 'NSW Licence',
                visitor_phone: '0400111222',
                visit_purpose: 'Licence no 12345678',
                notes: 'DOB 01/02/1990, 1 Main St',
            }],
        });
        expect(r.visitors).toEqual([{
            visitor_name: 'Alex Citizen',
            visitor_company: null,
            visitor_phone: null,
            visitor_type: null,
            visit_purpose: null,
            notes: null,
            arrived_time: null,
        }]);
    });

    it('drops ID details from free text on any document', () => {
        const r = read({ document_kind: 'business_card', visitors: [{ visitor_name: 'Jo Rep', notes: 'Licence number 998877' }] });
        expect(r.visitors[0].notes).toBeNull();
    });

    it('a visitor book page: one visitor per line, in order, with times', () => {
        const r = read({
            document_kind: 'visitor_book',
            visitors: [
                { visitor_name: 'A One', visitor_company: 'Coates', arrived_time: '09:10', visitor_type: 'contractor' },
                { visitor_name: 'B Two', arrived_time: '13:45' },
                { visitor_name: '', visitor_company: '' },          // empty line: skipped
                { visitor_name: 'C Three', arrived_time: '25:99' },  // bad time: null
            ],
        });
        expect(r.visitors.map(v => [v.visitor_name, v.arrived_time])).toEqual([
            ['A One', '09:10'], ['B Two', '13:45'], ['C Three', null],
        ]);
    });

    it('an unknown visitor type or kind becomes null rather than a wrong value', () => {
        const r = read({ document_kind: 'passport', visitors: [{ visitor_name: 'X', visitor_type: 'plumber' }] });
        expect(r.document_kind).toBeNull();
        expect(r.visitors[0].visitor_type).toBeNull();
    });

    it('nothing usable is unreadable, with a message to fill in by hand', () => {
        for (const raw of [{}, { visitors: 'x' }, { visitors: [{ visitor_name: 'null' }, null, 3] }]) {
            const r = read(raw as Record<string, unknown>);
            expect(r.status).toBe('unreadable');
            expect(r.visitors).toEqual([]);
            expect(r.warnings[0]).toMatch(/by hand/);
        }
    });

    it('a phone too short to be one is dropped', () => {
        expect(read({ visitors: [{ visitor_name: 'Y', visitor_phone: '123' }] }).visitors[0].visitor_phone).toBeNull();
    });
});

describe('the stub reader (no key) still fills the form', () => {
    const before = process.env.RECEIPT_EXTRACT_PROVIDER;
    afterEach(() => { process.env.RECEIPT_EXTRACT_PROVIDER = before; });

    it('returns a delivery driver', async () => {
        process.env.RECEIPT_EXTRACT_PROVIDER = 'stub';
        const r = await getVisitorExtractor().extract({ photos: [], timezone: 'Australia/Sydney' });
        expect(r.status).toBe('ok');
        expect(r.visitors[0]).toMatchObject({ visitor_type: 'delivery', visitor_phone: '0412345678' });
    });
});

describe('validateAttachmentPaths — only this business’s own uploads', () => {
    const biz = '11111111-1111-1111-1111-111111111111';

    it('accepts paths in the business folder, de-duplicated', () => {
        expect(validateAttachmentPaths([`${biz}/a.jpg`, `${biz}/a.jpg`, `${biz}/b.jpg`], biz)).toEqual({ paths: [`${biz}/a.jpg`, `${biz}/b.jpg`] });
    });

    it('no photos is fine', () => {
        expect(validateAttachmentPaths(undefined, biz)).toEqual({ paths: [] });
        expect(validateAttachmentPaths(null, biz)).toEqual({ paths: [] });
    });

    it('refuses another business, a URL, traversal, a non-list, and too many', () => {
        expect(validateAttachmentPaths(['22222222-2222-2222-2222-222222222222/a.jpg'], biz)).toHaveProperty('error');
        expect(validateAttachmentPaths(['https://evil.example/a.jpg'], biz)).toHaveProperty('error');
        expect(validateAttachmentPaths([`${biz}/../other/a.jpg`], biz)).toHaveProperty('error');
        expect(validateAttachmentPaths(`${biz}/a.jpg`, biz)).toHaveProperty('error');
        const many = Array.from({ length: MAX_VISITOR_ATTACHMENTS + 1 }, (_, i) => `${biz}/${i}.jpg`);
        expect(validateAttachmentPaths(many, biz)).toHaveProperty('error');
    });
});
