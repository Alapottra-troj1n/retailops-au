import { ComplianceField, ComplianceFieldValidation } from '@/types/database';

export interface FieldValueInput {
    field_id: string;
    value_text: string;
    row_index?: number;
}

/**
 * Validates a single value against field validation rules.
 */
export function validateValue(
    value: string,
    field: ComplianceField,
    validation: ComplianceFieldValidation | null,
    siblingValues: FieldValueInput[] = []
): string | null {
    const trimmed = (value ?? '').trim();

    // 1. Mandatory Check
    if (field.is_required && trimmed === '') {
        return `${field.label} is required.`;
    }

    // 2. Conditional Mandatory Check
    //
    // This MUST run before the empty-value early return below. It only ever fires
    // for an empty value, so placing it after that return made it unreachable —
    // conditional requirements were silently never enforced.
    if (trimmed === '' && validation?.conditional_field_id) {
        const sibling = siblingValues.find(v => v.field_id === validation.conditional_field_id);
        const conditionMet = !!sibling && sibling.value_text === validation.conditional_value;
        if (conditionMet) {
            return `${field.label} is required under this condition.`;
        }
    }

    // If empty — and neither unconditionally nor conditionally required — pass
    if (trimmed === '') {
        return null;
    }

    // 3. Type-Specific Validation
    const numericTypes = ['number', 'decimal', 'temperature', 'weight', 'currency'];
    if (numericTypes.includes(field.field_type)) {
        const num = Number(trimmed);
        if (isNaN(num)) {
            return `${field.label} must be a number.`;
        }

        // Min / Max Checks
        if (validation?.min_value !== null && validation?.min_value !== undefined && num < Number(validation.min_value)) {
            return `${field.label} cannot be less than ${validation.min_value}.`;
        }
        if (validation?.max_value !== null && validation?.max_value !== undefined && num > Number(validation.max_value)) {
            return `${field.label} cannot be greater than ${validation.max_value}.`;
        }

        // Range Checks
        if (validation?.accepted_range_start !== null && validation?.accepted_range_start !== undefined) {
            if (num < Number(validation.accepted_range_start)) {
                return `${field.label} is below the safe range of ${validation.accepted_range_start}.`;
            }
        }
        if (validation?.accepted_range_end !== null && validation?.accepted_range_end !== undefined) {
            if (num > Number(validation.accepted_range_end)) {
                return `${field.label} is above the safe range of ${validation.accepted_range_end}.`;
            }
        }
    }

    // 4. Regex Checks
    if (validation?.regex_pattern && trimmed !== '') {
        try {
            const rx = new RegExp(validation.regex_pattern);
            if (!rx.test(trimmed)) {
                return `${field.label} does not match the required pattern.`;
            }
        } catch (e) {
            console.error('[ComplianceValidation] Invalid regex pattern:', validation.regex_pattern);
        }
    }

    return null;
}
