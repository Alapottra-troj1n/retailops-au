/* ============================================
   Sales Entry task — the pure rules (migration 051)

   A shift task of item_type 'sales_entry'. The person on the shift photographs
   the POS end-of-shift docket and the SAFE DROP slip, the AI reads the figures,
   they check and submit, and only then can they clock out.

   THE SAFE-DROP RULE
     The safe drop should take out every cash sale, so the drawer goes back to
     its opening float:

         Opening float    350.00
         + CASH Sales      33.65
         - SAFE DROP      -32.65
         = CASH in Drawer 351.00   -> $1.00 left over, under $2, no alert

     drawer_variance = cash_sales - safe_drop_total. When its size is the
     business threshold or more (default $2.00 — exactly $2.00 counts), the
     owner is notified. The slip photographed beside the docket must also
     agree with the docket's SAFE DROP line by the same margin.

   Client-safe: no DB, no clock. The server half is lib/sales-entry-server.ts.
   ============================================ */

import { roundMoney } from './sales-engine';

export const SALES_ENTRY_ITEM_TYPE = 'sales_entry' as const;

export const SALES_VARIANCE_DEFAULT_THRESHOLD = 2.0;
/** The owner sets the alert limit in Settings, within these bounds. */
export const SALES_VARIANCE_MIN_THRESHOLD = 0.5;
export const SALES_VARIANCE_MAX_THRESHOLD = 1000;
/** One-tap choices on the settings card; any amount in bounds can be typed. */
export const SALES_VARIANCE_PRESETS = [1, 2, 5, 10, 20] as const;

/** Shown on the task when the owner adds one with no wording of their own. */
export const SALES_ENTRY_DEFAULT_TEXT = 'Sales Entry — upload end-of-shift docket';
export const SALES_ENTRY_DEFAULT_INSTRUCTIONS =
    'Photograph the end-of-shift report and the safe-drop slip (one photo or several), check the figures, then submit. Required before clock-out.';

export interface SalesVarianceInput {
    cash_sales: number;
    safe_drop_total: number;
    /** The value printed on the separate SAFE DROP slip, when it was read. */
    safe_drop_slip_total?: number | null;
}

export interface SalesVariance {
    /** cash_sales - safe_drop_total. Positive: cash left in the drawer. */
    drawer_variance: number;
    /** slip - docket SAFE DROP line, or null when no slip was read. */
    slip_difference: number | null;
    flagged: boolean;
    /** One plain sentence per reason it was flagged. */
    reasons: string[];
}

function money(n: number): string {
    return `$${Math.abs(n).toFixed(2)}`;
}

/** Size check in whole cents, so 2.0000000001 and 1.9999999 cannot flip it. */
function atLeast(value: number, threshold: number): boolean {
    return Math.round(Math.abs(value) * 100) >= Math.round(threshold * 100);
}

export function normaliseThreshold(raw: unknown): number {
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? roundMoney(n) : SALES_VARIANCE_DEFAULT_THRESHOLD;
}

export function computeSalesVariance(
    input: SalesVarianceInput,
    threshold: number = SALES_VARIANCE_DEFAULT_THRESHOLD,
): SalesVariance {
    const limit = normaliseThreshold(threshold);
    const drawer_variance = roundMoney(input.cash_sales - input.safe_drop_total);
    const slip = input.safe_drop_slip_total;
    const slip_difference = slip === null || slip === undefined || !Number.isFinite(Number(slip))
        ? null
        : roundMoney(Number(slip) - input.safe_drop_total);

    const reasons: string[] = [];
    if (atLeast(drawer_variance, limit)) {
        reasons.push(
            drawer_variance > 0
                ? `Safe drop is ${money(drawer_variance)} less than cash sales — ${money(drawer_variance)} left in the drawer above the float.`
                : `Safe drop is ${money(drawer_variance)} more than cash sales — the drawer is ${money(drawer_variance)} under the float.`,
        );
    }
    if (slip_difference !== null && atLeast(slip_difference, limit)) {
        reasons.push(`The safe-drop slip and the docket's SAFE DROP line differ by ${money(slip_difference)}.`);
    }

    return { drawer_variance, slip_difference, flagged: reasons.length > 0, reasons };
}

/**
 * May the person on the shift still change their entry?
 * Until they clock out (locked_at), and only while the shift's task window is
 * open — the caller supplies that, since it needs the business clock.
 */
export function isSalesEntryEditable(sale: { locked_at?: string | null } | null, taskWindowOpen: boolean): boolean {
    if (!taskWindowOpen) return false;
    return !sale?.locked_at;
}

export function isSalesEntryTask(item: { item_type?: string | null } | null | undefined): boolean {
    return item?.item_type === SALES_ENTRY_ITEM_TYPE;
}

/** Validate the owner's new alert limit. Whole cents, within the bounds. */
export function validateSalesThreshold(raw: unknown): { value: number } | { error: string } {
    const text = typeof raw === 'string' ? raw.trim().replace(/^\$/, '') : raw;
    const n = typeof text === 'number' ? text : Number(text);
    if (text === '' || text === null || text === undefined || !Number.isFinite(n)) {
        return { error: 'Enter the mismatch limit as a dollar amount, e.g. 2.00.' };
    }
    const value = roundMoney(n);
    if (value < SALES_VARIANCE_MIN_THRESHOLD || value > SALES_VARIANCE_MAX_THRESHOLD) {
        return { error: `The mismatch limit must be between $${SALES_VARIANCE_MIN_THRESHOLD.toFixed(2)} and $${SALES_VARIANCE_MAX_THRESHOLD.toFixed(2)}.` };
    }
    return { value };
}

/* ── The "Enter your sales" reminder (owner settings) ───────────────────── */

export const SALES_REMINDER_DEFAULT_LEAD_MINUTES = 30;
export const SALES_REMINDER_MIN_LEAD_MINUTES = 10;
export const SALES_REMINDER_MAX_LEAD_MINUTES = 240;
/** What the settings card offers. Multiples of the cron's 5-minute tick. */
export const SALES_REMINDER_LEAD_OPTIONS = [10, 15, 20, 30, 45, 60, 90, 120, 180, 240] as const;

export interface SalesReminderSettings {
    sales_reminder_enabled: boolean;
    sales_reminder_lead_minutes: number;
}

export const SALES_REMINDER_DEFAULTS: SalesReminderSettings = {
    sales_reminder_enabled: true,
    sales_reminder_lead_minutes: SALES_REMINDER_DEFAULT_LEAD_MINUTES,
};

/** "30 minutes", "1 hour", "1 hour 30 minutes". */
export function describeLead(minutes: number): string {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    const hours = h ? `${h} hour${h === 1 ? '' : 's'}` : '';
    const mins = m ? `${m} minute${m === 1 ? '' : 's'}` : '';
    return [hours, mins].filter(Boolean).join(' ') || '0 minutes';
}

/** A stored row (or nothing, before migration 051) as settings with defaults. */
export function normaliseSalesReminderSettings(
    row: Partial<SalesReminderSettings> | null | undefined,
): SalesReminderSettings {
    const lead = Number(row?.sales_reminder_lead_minutes);
    return {
        sales_reminder_enabled: row?.sales_reminder_enabled ?? SALES_REMINDER_DEFAULTS.sales_reminder_enabled,
        sales_reminder_lead_minutes:
            Number.isInteger(lead) && lead >= SALES_REMINDER_MIN_LEAD_MINUTES && lead <= SALES_REMINDER_MAX_LEAD_MINUTES
                ? lead
                : SALES_REMINDER_DEFAULT_LEAD_MINUTES,
    };
}

/** Validate the reminder keys of a PATCH body. Only the keys present are returned. */
export function validateSalesReminderSettings(
    body: Record<string, unknown>,
): { updates: Partial<SalesReminderSettings> } | { error: string } {
    const updates: Partial<SalesReminderSettings> = {};
    if ('sales_reminder_enabled' in body) {
        if (typeof body.sales_reminder_enabled !== 'boolean') return { error: 'sales_reminder_enabled must be true or false.' };
        updates.sales_reminder_enabled = body.sales_reminder_enabled;
    }
    if ('sales_reminder_lead_minutes' in body) {
        const n = Number(body.sales_reminder_lead_minutes);
        if (!Number.isInteger(n) || n < SALES_REMINDER_MIN_LEAD_MINUTES || n > SALES_REMINDER_MAX_LEAD_MINUTES) {
            return { error: `The sales reminder must be between ${SALES_REMINDER_MIN_LEAD_MINUTES} minutes and ${SALES_REMINDER_MAX_LEAD_MINUTES / 60} hours before the shift ends.` };
        }
        updates.sales_reminder_lead_minutes = n;
    }
    return { updates };
}

/* ── Order templates ─────────────────────────────────────────────────────── */

/** True when a template item is an order category row ("… [category_id:…]"). */
export function isOrderCategoryItem(instructions: unknown): boolean {
    return typeof instructions === 'string' && /\[category_id:[^\]]+\]/.test(instructions);
}

/**
 * An order template builds its shift tasks from its order categories only
 * (buildTemplateTasks in lib/checklist-engine.ts never copies its items), so a
 * task added to one would never reach a shift. Refuse it with a reason.
 */
export const ORDER_TEMPLATE_TASK_MESSAGE =
    'Order templates only hold order categories — tasks added here never reach a shift. Add this task (including Sales Entry) to a general template instead.';
