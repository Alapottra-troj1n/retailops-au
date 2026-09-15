import { describe, it, expect } from 'vitest';
import {
    formatComplianceValue, formatGridRow, normaliseSignedNumber, allowsNegative, unitFor,
} from '@/lib/compliance-units';

describe('compliance units', () => {
    it('knows which types carry a unit and which may be negative', () => {
        expect(unitFor('temperature')).toBe('°C');
        expect(unitFor('weight')).toBe('kg');
        expect(unitFor('currency')).toBe('$');
        expect(unitFor('number')).toBeNull();
        expect(allowsNegative('temperature')).toBe(true);
        expect(allowsNegative('weight')).toBe(false);
        expect(allowsNegative('currency')).toBe(false);
    });

    it('formats a reading with its unit, minus as a proper minus', () => {
        expect(formatComplianceValue('temperature', '-18')).toBe('−18 °C');
        expect(formatComplianceValue('temperature', '3.5')).toBe('3.5 °C');
        expect(formatComplianceValue('weight', '12')).toBe('12 kg');
        expect(formatComplianceValue('currency', '12.5')).toBe('$12.5');
        expect(formatComplianceValue('number', '4')).toBe('4');
    });

    it('leaves non-numeric types, blanks and junk alone', () => {
        expect(formatComplianceValue('text', 'ok')).toBe('ok');
        expect(formatComplianceValue('temperature', '')).toBe('');
        expect(formatComplianceValue('temperature', 'n/a')).toBe('n/a');
        expect(formatComplianceValue('temperature', null)).toBe('');
    });

    it('normalises the signs a phone keyboard produces', () => {
        expect(normaliseSignedNumber('−18')).toBe('-18');     // U+2212
        expect(normaliseSignedNumber('–4')).toBe('-4');       // en dash
        expect(normaliseSignedNumber('+3')).toBe('3');
        expect(normaliseSignedNumber(' 3.5 ')).toBe('3.5');
        expect(normaliseSignedNumber('1,250')).toBe('1250');
        expect(normaliseSignedNumber('-')).toBe('-');
        expect(normaliseSignedNumber('abc')).toBe('abc');
    });

    it('formats a grid row cell by cell from its column types', () => {
        const columns = [{ name: 'Cabinet 1', type: 'temperature' }, { name: 'Checked', type: 'yesno' }];
        expect(formatGridRow({ 'Cabinet 1': '-2', Checked: 'Yes' }, columns)).toBe('Cabinet 1: −2 °C, Checked: Yes');
        expect(formatGridRow({ 'Cabinet 1': '-2' }, null)).toBe('Cabinet 1: -2');
    });
});
