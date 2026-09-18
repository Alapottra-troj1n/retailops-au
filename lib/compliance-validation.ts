import { ComplianceField, ComplianceFieldValidation } from '@/types/database';

export interface FieldValueInput {
    field_id: string;
    value_text: string;
    row_index?: number;
}

/**
 * A 'checklist' answer is several choices at once, so it travels as a JSON
 * array inside the single value_text column every other field type uses. This
 * is the one place that shape is decoded, so a hand-edited or legacy value
 * (plain text, or the comma-joined form) degrades to a single choice rather
 * than throwing.
 */
export function parseChecklistValue(value: string): string[] {
    const trimmed = (value ?? '').trim();
    if (trimmed === '') return [];

    try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
            return parsed.filter((v): v is string => typeof v === 'string');
        }
    } catch {
        // Not JSON — fall through to the single-value reading below.
    }
    return [trimmed];
}

/** How a checklist answer is stored. Kept next to the parser so they cannot drift. */
export function serialiseChecklistValue(selected: string[]): string {
    return selected.length > 0 ? JSON.stringify(selected) : '';
}

/**
 * Validates a single value against field validation rules.
 */
import { normaliseSignedNumber } from '@/lib/compliance-units';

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

    // 3a. Choice fields must answer with one of the configured options.
    //
    // Without this a stale answer stayed valid after the option was renamed or
    // removed from the template, and a value never offered by the form at all
    // could be posted straight to the API. The check is skipped when the field
    // has no options configured, so a half-built template does not reject every
    // submission against it.
    const options = Array.isArray(field.options_json) ? field.options_json : null;

    if (field.field_type === 'dropdown' && options && options.length > 0) {
        if (!options.includes(trimmed)) {
            return `${field.label} must be one of the listed options.`;
        }
    }

    if (field.field_type === 'checklist') {
        const selected = parseChecklistValue(trimmed);
        if (field.is_required && selected.length === 0) {
            return `${field.label} is required.`;
        }
        if (options && options.length > 0) {
            const unknown = selected.find((choice) => !options.includes(choice));
            if (unknown) {
                return `${field.label} contains an option that is no longer on this form: "${unknown}".`;
            }
        }
        // A checklist carries no numeric, regex or range meaning.
        return null;
    }

    // 3. Type-Specific Validation
    const numericTypes = ['number', 'decimal', 'temperature', 'weight', 'currency'];
    if (numericTypes.includes(field.field_type)) {
        // "−18" with the keyboard's typographic minus is still −18.
        const num = Number(normaliseSignedNumber(trimmed));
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

    // 4. Regex Checks — text fields only.
    //
    // The builder offers its pattern presets ("Numbers Only" is ^d+$) for
    // text fields and hides them for numeric ones, but a pattern chosen while
    // a field was text survived the switch to Temperature, and then failed
    // every reading below zero: "-18" does not match ^d+$. A numeric field
    // is already proven a number and range-checked above; a text pattern has
    // nothing left to say about it.
    if (validation?.regex_pattern && trimmed !== '' && !numericTypes.includes(field.field_type)) {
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
