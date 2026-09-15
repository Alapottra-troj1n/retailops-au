/* ============================================
   Compliance units — what a number on a log means

   The form builder offers "Temperature (°C)" and "Weight (kg)", but the value
   was captured and shown as a bare number: a reviewer read "3" on a cool-room
   log with nothing to say it was degrees, and "-18" could not be entered at
   all from a phone keypad, which has no minus key. This is the single place
   that knows which field types carry a unit, which may go below zero, and how
   a stored value reads back.
   ============================================ */

/** The unit a numeric field type is measured in, as it is written after the figure. */
export const UNIT_BY_FIELD_TYPE: Record<string, string> = {
    temperature: '°C',
    weight: 'kg',
    currency: '$',
};

/** Units written BEFORE the figure ("$12.50"), not after ("3 kg"). */
const PREFIX_UNITS = new Set(['currency']);

/** Field and grid-column types that store a number. */
export const NUMERIC_FIELD_TYPES = ['number', 'decimal', 'temperature', 'weight', 'currency'] as const;

/**
 * Which numeric types may be negative. A freezer is −18 °C; a weight, a
 * dollar amount, a count are not below zero on any log this app keeps.
 */
export const SIGNED_FIELD_TYPES = new Set<string>(['temperature', 'number', 'decimal']);

export function isNumericFieldType(fieldType: string | null | undefined): boolean {
    return !!fieldType && (NUMERIC_FIELD_TYPES as readonly string[]).includes(fieldType);
}

export function unitFor(fieldType: string | null | undefined): string | null {
    return fieldType ? UNIT_BY_FIELD_TYPE[fieldType] ?? null : null;
}

export function allowsNegative(fieldType: string | null | undefined): boolean {
    return !!fieldType && SIGNED_FIELD_TYPES.has(fieldType);
}

/**
 * A typed number as the engine should see it.
 *
 * People type "−18" with the typographic minus the phone keyboard offers,
 * "‐18" with a hyphen, "+3", or " 3.5 " — none of which `Number()` reads the
 * way they meant. Normalise to an ASCII sign and no padding; anything that is
 * still not a number is returned untouched so validation can say so.
 */
export function normaliseSignedNumber(raw: string | null | undefined): string {
    if (raw == null) return '';
    const cleaned = String(raw)
        .trim()
        .replace(/^[−‐‑‒–—]/, '-') // typographic minus / dashes
        .replace(/^\+/, '')
        .replace(/,/g, '');
    if (cleaned === '' || cleaned === '-') return cleaned;
    const n = Number(cleaned);
    return Number.isFinite(n) ? cleaned : String(raw).trim();
}

/**
 * A stored value as a reviewer reads it: the figure with its unit.
 * Non-numeric types, blanks and unparseable values come back unchanged.
 */
export function formatComplianceValue(fieldType: string | null | undefined, value: string | null | undefined): string {
    if (value == null || value === '') return value ?? '';
    if (!isNumericFieldType(fieldType)) return value;

    const normalised = normaliseSignedNumber(value);
    const n = Number(normalised);
    if (normalised === '' || !Number.isFinite(n)) return value;

    const unit = unitFor(fieldType);
    // The typographic minus reads as a sign at a glance; a hyphen reads as a dash.
    const figure = (n < 0 ? '−' : '') + String(Math.abs(n));
    if (!unit) return figure;
    return PREFIX_UNITS.has(fieldType!) ? `${unit}${figure}` : `${figure} ${unit}`;
}

/** One grid column as the builder stores it — only the two fields read here. */
export type GridColumnLike = { name: string; type?: string | null };

/**
 * A grid row rendered as "Column: value, Column: value", each cell carrying
 * its column's unit. Falls back to the plain value for a column the template
 * no longer describes.
 */
export function formatGridRow(row: Record<string, unknown>, columns?: GridColumnLike[] | null): string {
    const typeByName = new Map((columns ?? []).map(c => [c.name, c.type ?? null]));
    return Object.entries(row)
        .map(([name, value]) => `${name}: ${formatComplianceValue(typeByName.get(name), value == null ? '' : String(value))}`)
        .join(', ');
}
