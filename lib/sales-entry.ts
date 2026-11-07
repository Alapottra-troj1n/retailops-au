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

/* ── Per clerk: POS cash vs the SAFE DROP actually picked up ─────────────── */

/**
 * One clerk's docket. The "Less SAFE DROP" is the cash really picked up from
 * that clerk, so it is what counts as their cash sales; the POS CASH Sales
 * figure is kept only to check it against.
 */
export interface ClerkSafeDropInput {
    operator_label: string;
    /** POS CASH Sales as printed, or null when not entered. */
    pos_cash_sales: number | null;
    /** Less SAFE DROP (cash picked up), or null when not entered. */
    safe_drop_total: number | null;
}

export interface ClerkSafeDropCheck {
    operator_label: string;
    /** The cash that counts toward sales: the safe drop, else the POS cash. */
    counted_cash: number;
    /** pos_cash_sales - safe_drop_total. Positive: the drop was short. Null when either is missing. */
    difference: number | null;
    flagged: boolean;
}

export function checkClerkSafeDrop(
    input: ClerkSafeDropInput,
    threshold: number = SALES_VARIANCE_DEFAULT_THRESHOLD,
): ClerkSafeDropCheck {
    const pos = input.pos_cash_sales;
    const drop = input.safe_drop_total;
    const difference = pos !== null && drop !== null ? roundMoney(pos - drop) : null;
    return {
        operator_label: input.operator_label,
        counted_cash: roundMoney(drop ?? pos ?? 0),
        difference,
        flagged: difference !== null && atLeast(difference, normaliseThreshold(threshold)),
    };
}

/**
 * A stored ShiftSale row back into POS cash and safe drop.
 *
 * Rows saved since the per-clerk rule hold cash_sales = safe drop and
 * drawer_variance = POS cash - safe drop. Older rows held cash_sales = POS
 * cash beside safe_drop_total; they are told apart by cash_sales equalling
 * the safe drop.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function clerkFiguresFromRow(row: Record<string, any>): { pos_cash_sales: number | null; safe_drop_total: number | null } {
    const num = (v: unknown) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
    const cash = num(row.cash_sales);
    const drop = num(row.safe_drop_total);
    const dv = num(row.drawer_variance);
    if (dv === null) {
        // Typed by hand (cash sales = safe drop, nothing read to check it against).
        if (cash !== null && drop !== null && drop !== 0 && Math.abs(cash - drop) < 0.005) {
            return { pos_cash_sales: null, safe_drop_total: drop };
        }
        return { pos_cash_sales: cash, safe_drop_total: null };
    }
    if (cash !== null && drop !== null && Math.abs(cash - drop) < 0.005) {
        return { pos_cash_sales: roundMoney(cash + dv), safe_drop_total: drop };
    }
    return { pos_cash_sales: cash, safe_drop_total: drop };
}

/**
 * The note written for the clerk automatically. The person may change it;
 * the dialog stops rewriting it once they do.
 */
export function autoSafeDropNote(pos: number | null, drop: number | null): string {
    if (pos === null || drop === null) return '';
    const difference = roundMoney(pos - drop);
    const figures = `(POS cash $${pos.toFixed(2)}, safe drop $${drop.toFixed(2)})`;
    if (difference === 0) return `Safe drop matches cash sales ${figures}.`;
    return difference > 0
        ? `Safe drop was short by ${money(difference)} ${figures}.`
        : `Safe drop was over by ${money(difference)} ${figures}.`;
}

/* ── AI reading → form rows (employee Sales Entry and owner Add daily sales) ── */

type ReadField = { value: string | number | null } | undefined;

/** One clerk row as both sales forms hold it: Clerk, Cash sales, Card sales, Notes. */
export interface ReadClerkRow {
    operator_label: string;
    /** What counts as cash sales: the SAFE DROP picked up (else the slip, else POS cash). */
    cash_sales: string;
    eftpos_sales: string;
    notes: string;
    /** POS CASH Sales as printed, kept out of sight to check the safe drop against. "" when not read. */
    pos_cash_sales: string;
}

function readText(field: ReadField): string {
    return field?.value === null || field?.value === undefined ? '' : String(field.value);
}

/**
 * Turns the AI's clerk dockets into form rows. The cash a clerk handed over
 * (the safe drop) is the cash sales figure; the POS cash only feeds the
 * mismatch check and the note.
 */
export function clerkRowsFromReading(
    clerks: Array<Record<string, ReadField>> | undefined,
    fallback?: Record<string, ReadField>,
): ReadClerkRow[] {
    const list = clerks && clerks.length > 0 ? clerks : fallback ? [fallback] : [];
    return list.map((c, i) => {
        const pos = readText(c.cash_sales);
        const drop = readText(c.safe_drop_total) || readText(c.safe_drop_slip_total);
        const toNum = (s: string) => (s.trim() === '' || !Number.isFinite(Number(s)) ? null : Number(s));
        return {
            operator_label: readText(c.operator_label) || `Clerk ${i + 1}`,
            cash_sales: drop || pos,
            eftpos_sales: readText(c.eftpos_sales),
            notes: drop ? autoSafeDropNote(toNum(pos), toNum(drop)) : '',
            pos_cash_sales: drop ? pos : '',
        };
    });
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

/* ── How many clerk rows the form starts with (migration 057) ──────────────
 * A supermarket usually runs two registers, so two clerk rows by default; the
 * owner sets their own number in Settings. Blank rows are never submitted,
 * so an unused row costs nothing.
 */
export const SALES_DEFAULT_CLERKS = 2;
export const SALES_MIN_CLERKS = 1;
export const SALES_MAX_CLERKS = 10;

export function normaliseDefaultClerks(raw: unknown): number {
    const n = Number(raw);
    return Number.isInteger(n) && n >= SALES_MIN_CLERKS && n <= SALES_MAX_CLERKS ? n : SALES_DEFAULT_CLERKS;
}

export function validateDefaultClerks(raw: unknown): { value: number } | { error: string } {
    const n = typeof raw === 'string' ? Number(raw.trim()) : Number(raw);
    if (!Number.isInteger(n) || n < SALES_MIN_CLERKS || n > SALES_MAX_CLERKS) {
        return { error: `Choose between ${SALES_MIN_CLERKS} and ${SALES_MAX_CLERKS} clerks.` };
    }
    return { value: n };
}

/* ── Folding a new photo's reading into the rows already on screen ─────────
 * Only NEW photos are sent to the AI (a photo already read is never paid for
 * twice). Its reading is merged into the form:
 *   - a clerk with the same name as an open row fills that row's empty
 *     fields (a safe-drop slip photographed after the docket completes it);
 *   - otherwise it takes the first blank open row, else a new row.
 * Rows that are locked (approved by the owner, or closed for editing) are
 * never touched, and nothing the person typed is overwritten.
 */
export interface MergeableClerkRow {
    operator_label: string;
    cash_sales: string;
    eftpos_sales: string;
    notes: string;
    pos_cash: string;
    noteAuto: boolean;
    /** Approved or otherwise closed: the reading must not change it. */
    locked?: boolean;
}

function isBlankMergeRow(r: MergeableClerkRow): boolean {
    return r.cash_sales.trim() === '' && r.eftpos_sales.trim() === '' && (r.noteAuto || r.notes.trim() === '');
}

const sameClerk = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase() && a.trim() !== '';

export function mergeReadClerks<T extends MergeableClerkRow>(
    rows: T[],
    read: ReadClerkRow[],
    makeRow: (index: number) => T,
): T[] {
    const out = rows.map((r) => ({ ...r }));
    const fill = (r: T, c: ReadClerkRow): T => {
        const cash = r.cash_sales.trim() === '' ? c.cash_sales : r.cash_sales;
        const pos = r.pos_cash.trim() === '' ? c.pos_cash_sales : r.pos_cash;
        const keepNote = !r.noteAuto && r.notes.trim() !== '';
        const toNum = (s: string) => (s.trim() === '' || !Number.isFinite(Number(s)) ? null : Number(s));
        return {
            ...r,
            operator_label: r.operator_label.trim() === '' || /^Clerk \d+$/.test(r.operator_label.trim()) ? c.operator_label : r.operator_label,
            cash_sales: cash,
            eftpos_sales: r.eftpos_sales.trim() === '' ? c.eftpos_sales : r.eftpos_sales,
            pos_cash: pos,
            notes: keepNote ? r.notes : (pos && cash ? autoSafeDropNote(toNum(pos), toNum(cash)) : c.notes),
            noteAuto: !keepNote,
        };
    };
    for (const c of read) {
        const named = out.findIndex((r) => !r.locked && sameClerk(r.operator_label, c.operator_label));
        if (named >= 0) {
            out[named] = fill(out[named], c);
            continue;
        }
        const blank = out.findIndex((r) => !r.locked && isBlankMergeRow(r));
        if (blank >= 0) {
            out[blank] = fill(out[blank], c);
            continue;
        }
        out.push(fill(makeRow(out.length), c));
    }
    return out;
}
