/* ============================================
   Timesheet settings — one business-level record of how hours become pay

   Owner-configurable rules that the timesheet engine, the payroll engine and
   both timesheet pages all read. They live on the Business row (migration 036)
   so every business has a value and a new one starts on the defaults below.

   Kept free of server-only imports: the settings card and the timesheet pages
   import the types, defaults and pure helpers from here, and only
   `loadTimesheetSettings` touches the database — through whatever client the
   caller already holds.
   ============================================ */

export type RoundingMode = 'up' | 'nearest';

export const GENERATION_FREQUENCIES = ['daily', 'weekly', 'fortnightly', 'monthly'] as const;
export type GenerationFrequency = (typeof GENERATION_FREQUENCIES)[number];

export interface TimesheetSettings {
    /**
     * Whether the scheduled run generates this business's timesheets at all.
     * Off leaves everything to the Generate dialog.
     */
    timesheet_auto_generate: boolean;
    /** How often the scheduled run fires. A run covers every day since the last one. */
    timesheet_generation_frequency: GenerationFrequency;
    /**
     * weekly / fortnightly: the weekday it fires on, 0 = Sunday … 6 = Saturday.
     * monthly: the day of the month, 1–28. daily: ignored.
     */
    timesheet_generation_day: number;
    /** Business-local time of day it fires: hour 0–23, minute 0–59. */
    timesheet_generation_hour: number;
    timesheet_generation_minute: number;
    /** Fortnightly only: a `YYYY-MM-DD` the run falls on, which fixes the week. */
    timesheet_generation_anchor: string | null;
    /**
     * The last business-local day a scheduled run (or Generate now) covered.
     * Written by the runner, never by the owner; the next run starts after it.
     */
    timesheet_generated_through: string | null;
    /** Approve a generated timesheet on the spot when it matches the roster. */
    timesheet_auto_approve: boolean;
    /**
     * How far (minutes) the worked start and end may sit from the rostered ones
     * and still count as a match. Compared AFTER the grace snap, so at 0 only a
     * snapped edge matches.
     */
    timesheet_auto_approve_tolerance_minutes: number;
    /**
     * Clock-ins and outs within this many minutes of the rostered time are
     * treated as on time and snapped to the roster. Was a hard-coded 5.
     */
    timesheet_grace_minutes: number;
    /** Worked time is rounded to this block size; 0 leaves it unrounded. */
    timesheet_rounding_minutes: number;
    /** `up` rounds in the employee's favour ("5 minutes becomes 10"). */
    timesheet_rounding_mode: RoundingMode;
    /** 0 = Sunday … 6 = Saturday. Drives "this week" everywhere. */
    pay_week_start_day: number;
    /** Superannuation guarantee, as a percentage of ordinary-time earnings. */
    super_rate: number;
}

export const TIMESHEET_SETTINGS_COLUMNS = [
    'timesheet_auto_generate',
    'timesheet_generation_frequency',
    'timesheet_generation_day',
    'timesheet_generation_hour',
    'timesheet_generation_minute',
    'timesheet_generation_anchor',
    'timesheet_generated_through',
    'timesheet_auto_approve',
    'timesheet_auto_approve_tolerance_minutes',
    'timesheet_grace_minutes',
    'timesheet_rounding_minutes',
    'timesheet_rounding_mode',
    'pay_week_start_day',
    'super_rate',
] as const satisfies ReadonlyArray<keyof TimesheetSettings>;

/**
 * Matches the column defaults in migration 036, and stands in for them on a
 * database that has not run it yet.
 *
 * Super defaults to the SG rate from 1 July 2025. Grace stays at the engine's
 * historical 5 minutes only in spirit — the owner asked for 10.
 */
export const TIMESHEET_SETTINGS_DEFAULTS: TimesheetSettings = {
    // Daily at 02:00 is what the cron always did; nothing changes until an
    // owner opens the setting.
    timesheet_auto_generate: true,
    timesheet_generation_frequency: 'daily',
    timesheet_generation_day: 1,
    timesheet_generation_hour: 2,
    timesheet_generation_minute: 0,
    timesheet_generation_anchor: null,
    timesheet_generated_through: null,
    timesheet_auto_approve: false,
    timesheet_auto_approve_tolerance_minutes: 0,
    timesheet_grace_minutes: 10,
    timesheet_rounding_minutes: 0,
    timesheet_rounding_mode: 'up',
    pay_week_start_day: 1,
    super_rate: 12,
};

/** The block sizes the settings card offers; 0 is "no rounding". */
export const ROUNDING_OPTIONS = [0, 5, 10, 15, 30] as const;

export const MAX_TOLERANCE_MINUTES = 60;
export const MAX_GRACE_MINUTES = 30;
export const MAX_SUPER_RATE = 25;

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
const WEEKDAY_LABELS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** Weekday (0 = Sunday) of a `YYYY-MM-DD`, read from its parts so no timezone shifts it. */
export function weekdayOfDateKey(dateKey: string): number {
    const [y, m, d] = dateKey.split('-').map(Number);
    return new Date(y, m - 1, d).getDay();
}

/**
 * Coerce a loose row (PostgREST JSON, a PATCH body) into a full settings
 * object, filling anything missing from the defaults. Never throws — a bad
 * value falls back to the default rather than stopping generation.
 */
export function normaliseTimesheetSettings(
    input: Partial<TimesheetSettings> | Record<string, unknown> | null | undefined
): TimesheetSettings {
    const raw = (input ?? {}) as Record<string, unknown>;
    const d = TIMESHEET_SETTINGS_DEFAULTS;
    const num = (v: unknown, fallback: number) => {
        const n = typeof v === 'string' ? Number(v) : v;
        return typeof n === 'number' && Number.isFinite(n) ? n : fallback;
    };

    const mode = raw.timesheet_rounding_mode;
    const freq = raw.timesheet_generation_frequency;
    const dateOrNull = (v: unknown): string | null =>
        typeof v === 'string' && DATE_KEY_RE.test(v.slice(0, 10)) ? v.slice(0, 10) : null;

    return {
        timesheet_auto_generate: typeof raw.timesheet_auto_generate === 'boolean'
            ? raw.timesheet_auto_generate
            : d.timesheet_auto_generate,
        timesheet_generation_frequency: (GENERATION_FREQUENCIES as ReadonlyArray<unknown>).includes(freq)
            ? (freq as GenerationFrequency)
            : d.timesheet_generation_frequency,
        timesheet_generation_day: num(raw.timesheet_generation_day, d.timesheet_generation_day),
        timesheet_generation_hour: num(raw.timesheet_generation_hour, d.timesheet_generation_hour),
        timesheet_generation_minute: num(raw.timesheet_generation_minute, d.timesheet_generation_minute),
        timesheet_generation_anchor: dateOrNull(raw.timesheet_generation_anchor),
        timesheet_generated_through: dateOrNull(raw.timesheet_generated_through),
        timesheet_auto_approve: typeof raw.timesheet_auto_approve === 'boolean'
            ? raw.timesheet_auto_approve
            : d.timesheet_auto_approve,
        timesheet_auto_approve_tolerance_minutes: num(raw.timesheet_auto_approve_tolerance_minutes, d.timesheet_auto_approve_tolerance_minutes),
        timesheet_grace_minutes: num(raw.timesheet_grace_minutes, d.timesheet_grace_minutes),
        timesheet_rounding_minutes: num(raw.timesheet_rounding_minutes, d.timesheet_rounding_minutes),
        timesheet_rounding_mode: mode === 'up' || mode === 'nearest' ? mode : d.timesheet_rounding_mode,
        pay_week_start_day: num(raw.pay_week_start_day, d.pay_week_start_day),
        super_rate: num(raw.super_rate, d.super_rate),
    };
}

/**
 * Validate a PATCH body. Returns the accepted subset, or the first problem in
 * words the settings card can show as-is.
 */
export function validateTimesheetSettings(
    body: Record<string, unknown>
): { updates: Partial<TimesheetSettings> } | { error: string } {
    const updates: Partial<TimesheetSettings> = {};

    const intIn = (key: keyof TimesheetSettings, label: string, min: number, max: number) => {
        if (!(key in body)) return null;
        const n = Number(body[key]);
        if (!Number.isInteger(n) || n < min || n > max) {
            return `${label} must be a whole number between ${min} and ${max}.`;
        }
        (updates as Record<string, unknown>)[key] = n;
        return null;
    };

    if ('timesheet_auto_approve' in body) {
        if (typeof body.timesheet_auto_approve !== 'boolean') return { error: 'Auto-approve must be on or off.' };
        updates.timesheet_auto_approve = body.timesheet_auto_approve;
    }

    if ('timesheet_auto_generate' in body) {
        if (typeof body.timesheet_auto_generate !== 'boolean') return { error: 'Automatic generation must be on or off.' };
        updates.timesheet_auto_generate = body.timesheet_auto_generate;
    }

    // The runner owns this marker. An owner cannot move it — that would
    // silently skip days or regenerate approved ones.
    if ('timesheet_generated_through' in body) {
        return { error: 'The last-generated date is set by the system and cannot be edited.' };
    }

    let frequency: GenerationFrequency | null = null;
    if ('timesheet_generation_frequency' in body) {
        const f = body.timesheet_generation_frequency;
        if (!(GENERATION_FREQUENCIES as ReadonlyArray<unknown>).includes(f)) {
            return { error: `Generation frequency must be one of ${GENERATION_FREQUENCIES.join(', ')}.` };
        }
        frequency = f as GenerationFrequency;
        updates.timesheet_generation_frequency = frequency;
    }

    // The day means different things per frequency, so its bounds follow the
    // frequency in the same request. Without one, the widest range is accepted
    // and the schedule maths clamps at run time.
    const dayLabel = frequency === 'monthly' ? 'Day of month' : 'Run day';
    const [dayMin, dayMax] =
        frequency === 'monthly' ? [1, 28]
            : frequency === 'weekly' || frequency === 'fortnightly' ? [0, 6]
                : [0, 28];

    const problems = [
        intIn('timesheet_auto_approve_tolerance_minutes', 'Auto-approve tolerance', 0, MAX_TOLERANCE_MINUTES),
        intIn('timesheet_grace_minutes', 'Grace period', 0, MAX_GRACE_MINUTES),
        intIn('pay_week_start_day', 'Pay week start day', 0, 6),
        intIn('timesheet_generation_day', dayLabel, dayMin, dayMax),
        intIn('timesheet_generation_hour', 'Run hour', 0, 23),
        intIn('timesheet_generation_minute', 'Run minute', 0, 59),
    ].filter(Boolean);
    if (problems.length > 0) return { error: problems[0] as string };

    if ('timesheet_generation_anchor' in body) {
        const a = body.timesheet_generation_anchor;
        if (a === null || a === '') {
            if (frequency === 'fortnightly') return { error: 'A fortnightly run needs a first run date.' };
            updates.timesheet_generation_anchor = null;
        } else if (typeof a !== 'string' || !DATE_KEY_RE.test(a)) {
            return { error: 'First run date must be YYYY-MM-DD.' };
        } else {
            const day = updates.timesheet_generation_day;
            if (frequency === 'fortnightly' && day !== undefined && weekdayOfDateKey(a) !== day) {
                return { error: `First run date must fall on a ${WEEKDAY_LABELS[day]}.` };
            }
            updates.timesheet_generation_anchor = a;
        }
    } else if (frequency === 'fortnightly') {
        return { error: 'A fortnightly run needs a first run date.' };
    }

    if ('timesheet_rounding_minutes' in body) {
        const n = Number(body.timesheet_rounding_minutes);
        if (!(ROUNDING_OPTIONS as ReadonlyArray<number>).includes(n)) {
            return { error: `Rounding must be one of ${ROUNDING_OPTIONS.join(', ')} minutes.` };
        }
        updates.timesheet_rounding_minutes = n;
    }

    if ('timesheet_rounding_mode' in body) {
        const m = body.timesheet_rounding_mode;
        if (m !== 'up' && m !== 'nearest') return { error: 'Rounding mode must be "up" or "nearest".' };
        updates.timesheet_rounding_mode = m;
    }

    if ('super_rate' in body) {
        const n = Number(body.super_rate);
        if (!Number.isFinite(n) || n < 0 || n > MAX_SUPER_RATE) {
            return { error: `Super rate must be between 0 and ${MAX_SUPER_RATE}%.` };
        }
        updates.super_rate = Number(n.toFixed(2));
    }

    if (Object.keys(updates).length === 0) return { error: 'No valid settings provided.' };
    return { updates };
}

/* ── Pure rules, shared by engine and tests ─────────────── */

/**
 * Round a worked duration to the configured block.
 *
 * `up` is the rule the owner described — "if it's 5 minutes make it 10" — so
 * 7h05 becomes 7h10 and 7h13 becomes 7h20. `nearest` splits the block: 7h04
 * drops to 7h00, 7h05 rises to 7h10. A 0 increment returns the input as-is,
 * and a duration already on the block is never moved.
 */
export function roundWorkedMinutes(minutes: number, increment: number, mode: RoundingMode): number {
    if (!(increment > 0) || !(minutes > 0)) return Math.max(0, minutes);
    const blocks = minutes / increment;
    const rounded = mode === 'up' ? Math.ceil(blocks - 1e-9) : Math.round(blocks);
    return rounded * increment;
}

/** Whether two instants sit within `toleranceMinutes` of each other. */
export function isWithinTolerance(actual: Date, rostered: Date, toleranceMinutes: number): boolean {
    const diffMinutes = Math.abs(actual.getTime() - rostered.getTime()) / 60_000;
    return diffMinutes <= toleranceMinutes + 1e-9;
}

/**
 * Superannuation on a gross figure, to the cent.
 *
 * Every dollar the timesheet engine prices is ordinary-time earnings — the
 * "overtime" column is hours beyond the ROSTER paid at ordinary rates, not
 * award overtime (see the engine's note) — so the whole gross is the base.
 */
export function calculateSuper(gross: number, ratePercent: number): number {
    if (!(gross > 0) || !(ratePercent > 0)) return 0;
    return Number(((gross * ratePercent) / 100).toFixed(2));
}

/** The engine's flag for a timesheet it approved itself. */
export const AUTO_APPROVED_FLAG = 'Auto-approved';

/* ── Loading ─────────────────────────────────────────────── */

/**
 * Anything with a PostgREST-shaped `from()` — the server client or the admin
 * client. Typed loosely on purpose: spelling out the builder chain here sends
 * TypeScript into the supabase generics ("type instantiation is excessively
 * deep") for no safety gained, since the one query below is fixed.
 */
type SettingsClient = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    from: (table: string) => any;
};

/**
 * Read a business's timesheet settings, falling back to the defaults on any
 * failure — including a database that has not run migration 036, where the
 * select itself errors on the unknown columns. Generation must not stop
 * because a setting could not be read.
 */
export async function loadTimesheetSettings(
    supabase: SettingsClient,
    businessId: string
): Promise<TimesheetSettings> {
    try {
        const { data, error }: { data: unknown; error: { message: string } | null } = await supabase
            .from('Business')
            .select(TIMESHEET_SETTINGS_COLUMNS.join(', '))
            .eq('business_id', businessId)
            .maybeSingle();

        if (error) {
            console.warn(`[timesheet-settings] Using defaults for ${businessId}: ${error.message}`);
            return { ...TIMESHEET_SETTINGS_DEFAULTS };
        }
        return normaliseTimesheetSettings(data as Record<string, unknown> | null);
    } catch (err) {
        console.warn(`[timesheet-settings] Using defaults for ${businessId}:`, err);
        return { ...TIMESHEET_SETTINGS_DEFAULTS };
    }
}
