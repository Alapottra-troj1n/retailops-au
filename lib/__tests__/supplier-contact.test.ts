import { describe, it, expect } from 'vitest';
import { telHref } from '@/components/order-guide/supplier-contact';

describe('supplier Call link', () => {
    it('keeps digits and a leading +, drops spaces, dashes and brackets, dials letters as keypad digits', () => {
        expect(telHref('(03) 9123 4567')).toBe('tel:0391234567');
        expect(telHref(' +61 412-345-678 ')).toBe('tel:+61412345678');
        expect(telHref('1300 FRESH 1')).toBe('tel:1300373741');
    });
});
