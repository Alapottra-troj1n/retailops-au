import { describe, it, expect } from 'vitest';
import { validateValue, FieldValueInput, orderedPair, templateSetupProblem } from '@/lib/compliance-validation';
import { ComplianceField, ComplianceFieldValidation } from '@/types/database';

/**
 * Characterisation tests for the compliance form validator.
 *
 * Phase 1.3 of REMEDIATION_PLAN.md changes this file: the conditional-mandatory
 * branch is currently unreachable dead code. Tests that document the CURRENT
 * broken behaviour are tagged `BUG(1.3)` — when the fix lands, invert them.
 */

function field(overrides: Partial<ComplianceField> = {}): ComplianceField {
    return {
        field_id: 'f1',
        template_id: 't1',
        label: 'Fridge Temp',
        field_type: 'temperature',
        instructions: null,
        is_required: false,
        sort_order: 0,
        grid_columns_json: null,
        options_json: null,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        ...overrides,
    };
}

function validation(
    overrides: Partial<ComplianceFieldValidation> = {}
): ComplianceFieldValidation {
    return {
        validation_id: 'v1',
        field_id: 'f1',
        min_value: null,
        max_value: null,
        accepted_range_start: null,
        accepted_range_end: null,
        regex_pattern: null,
        duplicate_hours_window: null,
        conditional_field_id: null,
        conditional_value: null,
        created_at: '2026-01-01T00:00:00Z',
        ...overrides,
    };
}

describe('validateValue — mandatory', () => {
    it('rejects an empty value on a required field', () => {
        expect(validateValue('', field({ is_required: true }), null)).toBe('Fridge Temp is required.');
    });

    it('treats whitespace-only as empty', () => {
        expect(validateValue('   ', field({ is_required: true }), null)).toBe('Fridge Temp is required.');
    });

    it('accepts an empty value on an optional field', () => {
        expect(validateValue('', field({ is_required: false }), null)).toBeNull();
    });

    it('tolerates a null value without throwing', () => {
        expect(validateValue(null as unknown as string, field(), null)).toBeNull();
    });

    it('enforces that a required checkbox must be explicitly checked (true)', () => {
        const checkboxField = field({ field_type: 'checkbox', is_required: true, label: 'Safety Confirmed' });
        expect(validateValue('false', checkboxField, null)).toBe('Safety Confirmed must be checked.');
        expect(validateValue('', checkboxField, null)).toBe('Safety Confirmed must be checked.');
        expect(validateValue('true', checkboxField, null)).toBeNull();
    });

    it('allows an optional checkbox to be false or empty', () => {
        const checkboxField = field({ field_type: 'checkbox', is_required: false, label: 'Safety Confirmed' });
        expect(validateValue('false', checkboxField, null)).toBeNull();
        expect(validateValue('', checkboxField, null)).toBeNull();
        expect(validateValue('true', checkboxField, null)).toBeNull();
    });
});

describe('validateValue — numeric types', () => {
    it.each(['number', 'decimal', 'temperature', 'weight', 'currency'])(
        'rejects non-numeric input for field_type=%s',
        (fieldType) => {
            expect(validateValue('abc', field({ field_type: fieldType }), null)).toBe(
                'Fridge Temp must be a number.'
            );
        }
    );

    it('does not apply numeric rules to a text field', () => {
        expect(validateValue('abc', field({ field_type: 'text' }), null)).toBeNull();
    });

    it('enforces min_value', () => {
        const err = validateValue('1', field(), validation({ min_value: 2 }));
        expect(err).toBe('Fridge Temp cannot be less than 2.');
    });

    it('enforces max_value', () => {
        const err = validateValue('9', field(), validation({ max_value: 5 }));
        expect(err).toBe('Fridge Temp cannot be greater than 5.');
    });

    it('accepts a value exactly on the min boundary', () => {
        expect(validateValue('2', field(), validation({ min_value: 2 }))).toBeNull();
    });

    it('accepts a value exactly on the max boundary', () => {
        expect(validateValue('5', field(), validation({ max_value: 5 }))).toBeNull();
    });

    it('treats min_value of 0 as a real bound, not as absent', () => {
        // Guards against a `!validation.min_value` style falsy check regressing here.
        expect(validateValue('-1', field(), validation({ min_value: 0 }))).toBe(
            'Fridge Temp cannot be less than 0.'
        );
    });

    it('flags a reading below the accepted safe range', () => {
        const err = validateValue('1', field(), validation({ accepted_range_start: 2 }));
        expect(err).toBe('Fridge Temp is below the safe range of 2.');
    });

    it('flags a reading above the accepted safe range', () => {
        const err = validateValue('9', field(), validation({ accepted_range_end: 5 }));
        expect(err).toBe('Fridge Temp is above the safe range of 5.');
    });

    it('accepts a reading inside the safe range', () => {
        const err = validateValue(
            '3',
            field(),
            validation({ accepted_range_start: 2, accepted_range_end: 5 })
        );
        expect(err).toBeNull();
    });

    it('accepts negative readings when within range (freezer temps)', () => {
        const err = validateValue(
            '-18',
            field(),
            validation({ accepted_range_start: -22, accepted_range_end: -15 })
        );
        expect(err).toBeNull();
    });

    it('handles inverted freezer safe range when entered start > end (e.g. -15 to -22)', () => {
        const val = validation({ accepted_range_start: -15, accepted_range_end: -22 });
        // Reading within -22 to -15
        expect(validateValue('-18', field(), val)).toBeNull();
        expect(validateValue('-22', field(), val)).toBeNull();
        expect(validateValue('-15', field(), val)).toBeNull();

        // Reading too warm (-10°C is > -15°C)
        expect(validateValue('-10', field(), val)).toBe(
            'Fridge Temp is above the safe range of -15.'
        );

        // Reading too cold (-25°C is < -22°C)
        expect(validateValue('-25', field(), val)).toBe(
            'Fridge Temp is below the safe range of -22.'
        );
    });

    it('handles inverted min and max values safely', () => {
        const val = validation({ min_value: 10, max_value: 2 });
        expect(validateValue('5', field(), val)).toBeNull();
        expect(validateValue('1', field(), val)).toBe(
            'Fridge Temp cannot be less than 2.'
        );
        expect(validateValue('15', field(), val)).toBe(
            'Fridge Temp cannot be greater than 10.'
        );
    });

    it('enforces zero boundary accurately in safe ranges', () => {
        const val = validation({ accepted_range_start: 0, accepted_range_end: 5 });
        expect(validateValue('0', field(), val)).toBeNull();
        expect(validateValue('5', field(), val)).toBeNull();
        expect(validateValue('-1', field(), val)).toBe(
            'Fridge Temp is below the safe range of 0.'
        );
        expect(validateValue('6', field(), val)).toBe(
            'Fridge Temp is above the safe range of 5.'
        );
    });
});

describe('validateValue — regex', () => {
    it('rejects a value that does not match the pattern', () => {
        const err = validateValue(
            'abc',
            field({ field_type: 'text' }),
            validation({ regex_pattern: '^[0-9]+$' })
        );
        expect(err).toBe('Fridge Temp does not match the required pattern.');
    });

    it('accepts a value that matches the pattern', () => {
        const err = validateValue(
            '123',
            field({ field_type: 'text' }),
            validation({ regex_pattern: '^[0-9]+$' })
        );
        expect(err).toBeNull();
    });

    it('fails open on an invalid regex rather than throwing', () => {
        const err = validateValue(
            'anything',
            field({ field_type: 'text' }),
            validation({ regex_pattern: '([unclosed' })
        );
        expect(err).toBeNull();
    });
});

describe('validateValue — conditional mandatory', () => {
    const conditional = validation({
        conditional_field_id: 'trigger',
        conditional_value: 'yes',
    });
    const siblings: FieldValueInput[] = [{ field_id: 'trigger', value_text: 'yes' }];

    it('enforces a conditional requirement on an empty value (fixed in 1.3)', () => {
        const err = validateValue('', field({ is_required: false }), conditional, siblings);
        expect(err).toBe('Fridge Temp is required under this condition.');
    });

    it('treats whitespace-only as empty for the conditional check', () => {
        const err = validateValue('   ', field({ is_required: false }), conditional, siblings);
        expect(err).toBe('Fridge Temp is required under this condition.');
    });

    it('does not flag a conditional field when the condition is not met', () => {
        const err = validateValue('', field({ is_required: false }), conditional, [
            { field_id: 'trigger', value_text: 'no' },
        ]);
        expect(err).toBeNull();
    });

    it('does not flag a conditional field when the trigger field is absent entirely', () => {
        const err = validateValue('', field({ is_required: false }), conditional, []);
        expect(err).toBeNull();
    });

    it('reports the unconditional message when a field is both required and conditional', () => {
        const err = validateValue('', field({ is_required: true }), conditional, siblings);
        expect(err).toBe('Fridge Temp is required.');
    });

    it('passes when the condition is met and a value was supplied', () => {
        const err = validateValue('3', field({ is_required: false }), conditional, siblings);
        expect(err).toBeNull();
    });

    it('still applies other rules when a conditional field is filled in', () => {
        const err = validateValue(
            '99',
            field(),
            validation({
                conditional_field_id: 'trigger',
                conditional_value: 'yes',
                max_value: 5,
            }),
            siblings
        );
        expect(err).toBe('Fridge Temp cannot be greater than 5.');
    });

    it('enforces that a conditionally required checkbox must be true when condition is met', () => {
        const checkboxField = field({ field_type: 'checkbox', is_required: false, label: 'Secondary Check' });
        expect(validateValue('false', checkboxField, conditional, siblings)).toBe(
            'Secondary Check must be checked under this condition.'
        );
        expect(validateValue('true', checkboxField, conditional, siblings)).toBeNull();
    });
});

describe('validateValue — readings below zero', () => {
    it('accepts a negative temperature against a negative floor', () => {
        expect(validateValue('-18', field(), validation({ min_value: -20, max_value: -5 }))).toBeNull();
    });

    it('rejects a reading below a negative floor with the floor in the message', () => {
        expect(validateValue('-25', field(), validation({ min_value: -20 }))).toBe('Fridge Temp cannot be less than -20.');
    });

    it('reads the typographic minus a phone keyboard types as a sign', () => {
        expect(validateValue('−18', field(), validation({ min_value: -20 }))).toBeNull();
    });

    // A "Numbers Only" text preset (^d+$) chosen before the field became a
    // temperature used to fail every reading below zero. Numeric fields are
    // proven numbers and range-checked; a text pattern is ignored for them.
    it('ignores a leftover text pattern on a numeric field', () => {
        expect(validateValue('-18', field(), validation({ regex_pattern: '^\d+$' }))).toBeNull();
        expect(validateValue('-18', field({ field_type: 'number' }), validation({ regex_pattern: '^\d+$' }))).toBeNull();
    });

    it('still applies a pattern to a text field', () => {
        expect(validateValue('-18', field({ field_type: 'text' }), validation({ regex_pattern: '^\d+$' })))
            .toBe('Fridge Temp does not match the required pattern.');
    });
});


describe('orderedPair — a range stored low to high', () => {
    it('swaps a pair typed high-to-low, as on a freezer', () => {
        expect(orderedPair(-10, -20)).toEqual([-20, -10]);
        expect(orderedPair('5', '-5')).toEqual(['-5', '5']);
    });

    it('leaves a pair already in order, or equal, alone', () => {
        expect(orderedPair(-20, -10)).toEqual([-20, -10]);
        expect(orderedPair(3, 3)).toEqual([3, 3]);
    });

    it('leaves a half-set or non-numeric pair alone', () => {
        expect(orderedPair(null, -5)).toEqual([null, -5]);
        expect(orderedPair(10, null)).toEqual([10, null]);
        expect(orderedPair('', '4')).toEqual(['', '4']);
        expect(orderedPair('abc', '1')).toEqual(['abc', '1']);
    });
});

describe('templateSetupProblem — a template nobody could ever submit', () => {
    it('refuses "Photo required" on a template with no photo field', () => {
        expect(templateSetupProblem(true, [{ field_type: 'temperature' }])).toMatch(/no photo field/);
        expect(templateSetupProblem(true, [])).toMatch(/no photo field/);
        expect(templateSetupProblem(true, null)).toMatch(/no photo field/);
    });

    it('accepts it once a photo field exists, and always when it is off', () => {
        expect(templateSetupProblem(true, [{ field_type: 'temperature' }, { field_type: 'photo' }])).toBeNull();
        expect(templateSetupProblem(false, [{ field_type: 'temperature' }])).toBeNull();
        expect(templateSetupProblem(undefined, [])).toBeNull();
    });
});
