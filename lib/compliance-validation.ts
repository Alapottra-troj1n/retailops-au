import { ComplianceField, ComplianceFieldValidation } from '@/types/database';
import { normaliseSignedNumber } from '@/lib/compliance-units';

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
export function validateValue(
    value: string,
    field: ComplianceField,
    validation: ComplianceFieldValidation | null,
    siblingValues: FieldValueInput[] = []
): string | null {
    const trimmed = (value ?? '').trim();

    // 1. Mandatory Check
    if (field.is_required) {
        if (field.field_type === 'checkbox') {
            if (trimmed !== 'true') {
                return `${field.label} must be checked.`;
            }
        } else if (trimmed === '') {
            return `${field.label} is required.`;
        }
    }

    // 2. Conditional Mandatory Check
    //
    // This MUST run before the empty-value early return below. It only ever fires
    // for an unsatisfied value, so placing it after that return made it unreachable —
    // conditional requirements were silently never enforced.
    if (validation?.conditional_field_id) {
        const sibling = siblingValues.find(v => v.field_id === validation.conditional_field_id);
        const conditionMet = !!sibling && sibling.value_text === validation.conditional_value;
        if (conditionMet) {
            if (field.field_type === 'checkbox') {
                if (trimmed !== 'true') {
                    return `${field.label} must be checked under this condition.`;
                }
            } else if (trimmed === '') {
                return `${field.label} is required under this condition.`;
            }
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
        const hasMin = validation?.min_value !== null && validation?.min_value !== undefined;
        const hasMax = validation?.max_value !== null && validation?.max_value !== undefined;
        if (hasMin && hasMax) {
            const lowerMinMax = Math.min(Number(validation!.min_value), Number(validation!.max_value));
            const upperMinMax = Math.max(Number(validation!.min_value), Number(validation!.max_value));
            if (num < lowerMinMax) {
                return `${field.label} cannot be less than ${lowerMinMax}.`;
            }
            if (num > upperMinMax) {
                return `${field.label} cannot be greater than ${upperMinMax}.`;
            }
        } else if (hasMin && num < Number(validation!.min_value)) {
            return `${field.label} cannot be less than ${validation!.min_value}.`;
        } else if (hasMax && num > Number(validation!.max_value)) {
            return `${field.label} cannot be greater than ${validation!.max_value}.`;
        }

        // Range Checks
        const hasRangeStart = validation?.accepted_range_start !== null && validation?.accepted_range_start !== undefined;
        const hasRangeEnd = validation?.accepted_range_end !== null && validation?.accepted_range_end !== undefined;
        if (hasRangeStart && hasRangeEnd) {
            const startVal = Number(validation!.accepted_range_start);
            const endVal = Number(validation!.accepted_range_end);
            const safeFloor = Math.min(startVal, endVal);
            const safeCeiling = Math.max(startVal, endVal);
            if (num < safeFloor) {
                return `${field.label} is below the safe range of ${safeFloor}.`;
            }
            if (num > safeCeiling) {
                return `${field.label} is above the safe range of ${safeCeiling}.`;
            }
        } else if (hasRangeStart && num < Number(validation!.accepted_range_start)) {
            return `${field.label} is below the safe range of ${validation!.accepted_range_start}.`;
        } else if (hasRangeEnd && num > Number(validation!.accepted_range_end)) {
            return `${field.label} is above the safe range of ${validation!.accepted_range_end}.`;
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

/**
 * A low/high pair in the right order.
 *
 * The builder takes two free-typed boxes, and on a freezer it is natural to
 * type the colder number second: "-10" then "-20". validateValue copes with
 * either order, but the template then stores and shows a range from -10 "up
 * to" -20, which reads as a mistake to everyone who opens it. Stored low-high
 * so the template says what it means. Either side may be absent.
 */
export function orderedPair<T extends string | number | null | undefined>(low: T, high: T): [T, T] {
    const isSet = (v: T) => v !== null && v !== undefined && String(v).trim() !== '';
    if (!isSet(low) || !isSet(high)) return [low, high];
    const a = Number(low);
    const b = Number(high);
    if (Number.isNaN(a) || Number.isNaN(b) || a <= b) return [low, high];
    return [high, low];
}

/**
 * A template's own settings that contradict its fields, so it could never be
 * submitted. Returns what to tell the author, or null when it is coherent.
 *
 * "Photo required" with no photo field is the one that bites: the engine
 * refuses every submission for want of a photo, and the form offers nowhere
 * to add one, so the log is dead on arrival.
 */
export function templateSetupProblem(
    photoRequired: boolean | null | undefined,
    fields: Array<{ field_type?: string | null }> | null | undefined
): string | null {
    if (photoRequired && !(fields ?? []).some((f) => f?.field_type === 'photo')) {
        return '"Photo required" is on, but this template has no photo field, so it could never be submitted. Add a photo field, or turn "Photo required" off.';
    }
    return null;
}
