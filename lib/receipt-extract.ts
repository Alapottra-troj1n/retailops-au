import Anthropic from '@anthropic-ai/sdk';
import { FIGURE_FIELDS, readFigures, reconcileShift } from './sales-engine';

/**
 * Reads a POS end-of-shift docket from a photograph.
 *
 * Behind a `ReceiptExtractor` interface on purpose. The provider is a detail:
 * tests use the stub, and swapping vendors should not reach into the route.
 *
 * WHAT THIS DOES NOT DO
 *   It never writes a ShiftSale row. It returns a DRAFT that pre-fills the same
 *   review form manual entry uses, and the owner confirms before anything is
 *   saved. An extracted figure nobody looked at is worse than no figure at all,
 *   because it looks like it was checked.
 *
 * WHY THE CONFIDENCE IS NOT THE MODEL'S
 *   A vision model's self-reported confidence is not calibrated — it will say
 *   0.99 about a misread digit. But a docket carries four arithmetic identities
 *   that check each other (see reconcileShift), so a figure that makes the
 *   docket balance is right whatever the model claimed, and a figure that
 *   breaks an identity is suspect however sure the model was. `applyReconcileTrust`
 *   below is where that judgement is imposed on the raw output.
 */

export type DocketMediaType = 'image/jpeg' | 'image/png' | 'image/webp';

export const ACCEPTED_MEDIA_TYPES: DocketMediaType[] = ['image/jpeg', 'image/png', 'image/webp'];

/** The Claude vision API's per-image ceiling. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** Photos one Sales Entry may carry, read together (migration 052). */
export const MAX_DOCKET_PHOTOS = 4;

/** The instruction that goes with the photos, worded for one photo or several. */
function photoInstruction(count: number, timezone: string): string {
    const what = count > 1
        ? `These ${count} photos are of ONE shift: the end-of-shift report(s) (possibly over several photos) and the safe-drop slip(s). There may be one docket per clerk. Record each clerk's docket once in clerks; never add the same docket twice.`
        : 'Transcribe this photo. It may hold more than one end-of-shift docket (one per clerk, e.g. Clerk 1 and Clerk 2 side by side) and safe-drop slips. Record EVERY docket in clerks.';
    return `${what} The store trades in ${timezone}; report trading_date as the local calendar date printed on the docket.`;
}

/** Below this overall confidence the draft is not worth pre-filling. */
const UNREADABLE_CONFIDENCE = 0.5;

/** Fewer than this many money fields read means it was not really a docket. */
const MIN_MONEY_FIELDS = 3;

/** Confidence ceiling for a field the docket's own arithmetic implicates. */
const SUSPECT_CONFIDENCE_CAP = 0.4;

export interface DocketField {
    value: string | number | null;
    /** 0..1, after reconciliation has had its say. */
    confidence: number;
}

export interface DocketExtraction {
    /**
     * ok           — pre-fill the form, everything reconciles
     * needs_review — pre-fill, but several fields want checking
     * unreadable   — do not pre-fill; drop the user into a blank form
     */
    status: 'ok' | 'needs_review' | 'unreadable';
    provider: string;
    model: string | null;
    fields: Record<string, DocketField>;
    /** Fields the docket's own arithmetic implicates. */
    suspectFields: string[];
    warnings: string[];
    usage: { input_tokens: number; output_tokens: number } | null;
    /**
     * One entry per clerk docket found across the photos, in reading order.
     * The top-level fields describe the first docket only.
     */
    clerks: ExtractedClerk[];
}

/** One clerk's docket, as read. */
export interface ExtractedClerk {
    operator_label: DocketField;
    cash_sales: DocketField;
    eftpos_sales: DocketField;
    nett_sales: DocketField;
    safe_drop_total: DocketField;
    safe_drop_slip_total: DocketField;
}

const CLERK_STRING_FIELDS = ['operator_label'] as const;
const CLERK_NUMBER_FIELDS = ['cash_sales', 'eftpos_sales', 'nett_sales', 'safe_drop_total', 'safe_drop_slip_total'] as const;

export interface ExtractInput {
    image: Buffer;
    mediaType: DocketMediaType;
    /**
     * Further photos of the same shift — the safe-drop slip shot on its own, or
     * the rest of a long report. Read together with `image` in one call.
     */
    moreImages?: Array<{ image: Buffer; mediaType: DocketMediaType }>;
    /** Business timezone, so a docket time can be read as a local trading date. */
    timezone: string;
}

export interface ReceiptExtractor {
    extract(input: ExtractInput): Promise<DocketExtraction>;
}

/** Identity fields the docket carries alongside the money. */
const IDENTITY_FIELDS = [
    'trading_date',
    'register_number',
    'shift_number',
    'shift_identifier',
    'receipt_number',
    'operator_label',
    'shift_start',
    'shift_end',
] as const;

/**
 * Read off the separate SAFE DROP slip photographed beside the docket. Not a
 * docket figure, so it stays out of FIGURE_FIELDS and readFigures; the Sales
 * Entry task compares it with the docket's SAFE DROP line (lib/sales-entry.ts).
 */
const SLIP_FIELDS = ['safe_drop_slip_total'] as const;

const MONEY_FIELDS = [
    'gross_sales', 'rounding', 'nett_sales', 'cash_sales', 'eftpos_sales',
    'opening_float', 'safe_drop_total', 'cash_in_drawer', 'eftpos_in_drawer',
    'gst_ex_sales', 'gst_inc_sales', 'gst_collected',
] as const;

function numberField(description: string) {
    return {
        type: 'object',
        additionalProperties: false,
        required: ['value', 'confidence'],
        properties: {
            value: { type: ['number', 'null'], description },
            confidence: { type: 'number', description: 'How clearly this was legible, 0 to 1.' },
        },
    };
}

function stringField(description: string) {
    return {
        type: 'object',
        additionalProperties: false,
        required: ['value', 'confidence'],
        properties: {
            value: { type: ['string', 'null'], description },
            confidence: { type: 'number', description: 'How clearly this was legible, 0 to 1.' },
        },
    };
}

/**
 * The extraction schema.
 *
 * A strict tool rather than free-text JSON: strict mode guarantees the shape
 * validates, so the route never has to defend against a half-parsed object.
 * Every leaf is `{value, confidence}` so a field the model could not read comes
 * back as an explicit null rather than being silently absent.
 */
const EXTRACTION_TOOL = {
    name: 'record_shift_report',
    description: 'Record every figure printed on a POS end-of-shift docket.',
    strict: true,
    input_schema: {
        type: 'object' as const,
        additionalProperties: false,
        required: [...IDENTITY_FIELDS, ...FIGURE_FIELDS, ...SLIP_FIELDS, 'clerks'],
        properties: {
            clerks: {
                type: 'array',
                description: 'EVERY end-of-shift docket in the photos, one entry per clerk, left to right / top to bottom. A photo with Clerk 1 and Clerk 2 dockets gives two entries.',
                items: {
                    type: 'object',
                    additionalProperties: false,
                    required: [...CLERK_STRING_FIELDS, ...CLERK_NUMBER_FIELDS],
                    properties: {
                        operator_label: stringField('Operator/clerk on THIS docket, verbatim, e.g. "Clerk 2".'),
                        cash_sales: numberField('THIS docket: NETT SALES RECONCILIATION CASH Sales amount.'),
                        eftpos_sales: numberField('THIS docket: EFTPOS Sales amount.'),
                        nett_sales: numberField('THIS docket: Nett Sales as printed.'),
                        safe_drop_total: numberField('THIS docket: CASH RECONCILIATION "Less SAFE DROP" total, as a POSITIVE number.'),
                        safe_drop_slip_total: numberField('The separate SAFE DROP slip belonging to THIS clerk ("Value"), if photographed. Null when none.'),
                    },
                },
            },
            trading_date: stringField('Trading date as YYYY-MM-DD. The docket prints DD/MM/YYYY.'),
            register_number: stringField('Register or lane, verbatim, e.g. "Lane #02".'),
            shift_number: numberField('Shift number, e.g. 1871.'),
            shift_identifier: stringField('Shift identifier hex string, if printed.'),
            receipt_number: stringField('Receipt number, if printed.'),
            operator_label: stringField('Operator/clerk verbatim, e.g. "Clerk 2".'),
            shift_start: stringField('Shift start as an ISO 8601 local time, if printed.'),
            shift_end: stringField('Shift end as an ISO 8601 local time, if printed.'),

            gross_sales: numberField('GROSS SALES RECONCILIATION: Gross Sales.'),
            rounding: numberField('GROSS SALES RECONCILIATION: Plus Rounding. May be negative.'),
            nett_sales: numberField('Nett Sales exactly AS PRINTED. Do not compute it.'),

            cash_count: numberField('NETT SALES RECONCILIATION: CASH Sales transaction count.'),
            cash_sales: numberField('NETT SALES RECONCILIATION: CASH Sales amount.'),
            eftpos_count: numberField('NETT SALES RECONCILIATION: EFTPOS Sales transaction count.'),
            eftpos_sales: numberField('NETT SALES RECONCILIATION: EFTPOS Sales amount.'),

            opening_float: numberField('CASH RECONCILIATION: Opening float.'),
            safe_drop_count: numberField('CASH RECONCILIATION: number of SAFE DROP entries.'),
            safe_drop_total: numberField('CASH RECONCILIATION: SAFE DROP total, as a POSITIVE number.'),
            cash_in_drawer: numberField('CASH RECONCILIATION: CASH in Drawer.'),

            eftpos_in_drawer: numberField('EFTPOS RECONCILIATION: EFTPOS in Drawer.'),

            gst_ex_sales: numberField('GST RECONCILIATION: GST Ex Sales.'),
            gst_inc_sales: numberField('GST RECONCILIATION: GST Inc Sales.'),
            gst_collected: numberField('GST RECONCILIATION: GST Collected.'),

            error_correct_count: numberField('SECURITY TRANSACTIONS: Error Corrects count.'),
            error_correct_total: numberField('SECURITY TRANSACTIONS: Error Corrects amount.'),
            cancel_count: numberField('SECURITY TRANSACTIONS: Cancels count.'),
            cancel_total: numberField('SECURITY TRANSACTIONS: Cancels amount.'),
            no_sale_count: numberField('SECURITY TRANSACTIONS: No Sales count.'),

            safe_drop_slip_total: numberField('The separate small SAFE DROP slip (tax-invoice style, "Value: 32.65"), if one is in the photo. Null when there is no slip.'),
        },
    },
};

const SYSTEM_PROMPT = `You transcribe Australian POS end-of-shift dockets (Z reports / clerk reports) into structured data.

The docket is printed on narrow thermal paper in these sections, in order:
  End shift header — date, time, operator, shift number, shift identifier, register, receipt number
  SHIFT REPORT — the shift window and Z report counters
  GROSS SALES RECONCILIATION — Gross Sales, Plus Rounding, Nett Sales
  NETT SALES RECONCILIATION — CASH Sales and EFTPOS Sales, each with a COUNT then an AMOUNT
  CASH RECONCILIATION — Opening float, CASH Sales, Less SAFE DROP, CASH in Drawer
  EFTPOS RECONCILIATION — EFTPOS Sales, EFTPOS in Drawer
  GST RECONCILIATION — GST Ex Sales, GST Inc Sales, GST Collected
  SECURITY TRANSACTIONS — Error Corrects, Cancels, No Sales
  CLERK PAYOUTS — individual payout lines and a total

Rules that matter:
- Transcribe what is PRINTED. Never compute a value that is missing, and never
  correct one that looks wrong — a figure that disagrees with the rest of the
  docket is a real finding and the reviewer needs to see it as printed.
- Lines like "CASH Sales 3 33.65" carry a COUNT (3) and an AMOUNT (33.65). Do
  not confuse the two.
- "Less SAFE DROP 1 -32.65" prints as negative. Report safe_drop_total as
  POSITIVE 32.65 and safe_drop_count as 1.
- Dates print as DD/MM/YYYY — Australian order. Convert to YYYY-MM-DD.
- If a field is not on the docket, return null. Do not guess.
- A separate small SAFE DROP slip may be photographed beside the docket. Its
  "Value" goes in safe_drop_slip_total; never copy the docket's SAFE DROP line
  into it. If there is no slip in the photo, return null.
- Set confidence honestly per field: low where the thermal print is faint,
  smudged, cut off, or ambiguous between digits (8/3, 5/6, 0/8).
- A photo often holds SEVERAL dockets, one per clerk (e.g. "Clerk 1" and
  "Clerk 2" side by side). Put EVERY docket in clerks, each with its own
  operator, CASH Sales, EFTPOS Sales, Nett Sales and Less SAFE DROP. Never
  merge two clerks into one entry and never skip one. The top-level fields
  describe the first docket only.
- A safe-drop slip goes with the clerk it names; if it names none, with the
  docket whose SAFE DROP line it matches.`;

/** Digits only, so "$1,234.50" and "1234.50" both parse. */
function toNumber(raw: unknown): number | null {
    if (raw === null || raw === undefined || raw === '') return null;
    const n = typeof raw === 'number' ? raw : Number(String(raw).replace(/[^0-9.-]/g, ''));
    return Number.isFinite(n) ? n : null;
}

function clampConfidence(raw: unknown): number {
    const n = Number(raw);
    if (!Number.isFinite(n)) return 0;
    return Math.min(1, Math.max(0, n));
}

/**
 * Lets the docket's own arithmetic overrule the model's confidence.
 *
 * This is the load-bearing idea of the whole image path. Reconciliation is
 * evidence; self-reported confidence is not. A field implicated by a failed
 * check is capped low no matter what the model said, which is what drives the
 * amber "check this" state in the review form.
 */
export function applyReconcileTrust(
    fields: Record<string, DocketField>,
): { fields: Record<string, DocketField>; suspectFields: string[] } {
    const figures = readFigures(
        Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, f.value])),
    );
    const { suspectFields } = reconcileShift(figures);
    const suspect = new Set<string>(suspectFields as string[]);

    const adjusted: Record<string, DocketField> = {};
    for (const [name, field] of Object.entries(fields)) {
        adjusted[name] = suspect.has(name)
            ? { ...field, confidence: Math.min(field.confidence, SUSPECT_CONFIDENCE_CAP) }
            : field;
    }

    return { fields: adjusted, suspectFields: [...suspect] };
}

/** Shapes a raw tool-call payload into a DocketExtraction. */
export function normaliseExtraction(
    raw: Record<string, any>,
    provider: string,
    model: string | null,
    usage: DocketExtraction['usage'],
): DocketExtraction {
    const warnings: string[] = [];
    const fields: Record<string, DocketField> = {};

    for (const name of [...IDENTITY_FIELDS, ...FIGURE_FIELDS, ...SLIP_FIELDS] as readonly string[]) {
        const entry = raw?.[name];
        const isNumeric = name !== 'trading_date' && !name.startsWith('register')
            && name !== 'shift_identifier' && name !== 'receipt_number'
            && name !== 'operator_label' && name !== 'shift_start' && name !== 'shift_end';

        const value = entry?.value ?? null;
        fields[name] = {
            value: isNumeric ? toNumber(value) : (value === null ? null : String(value)),
            confidence: clampConfidence(entry?.confidence),
        };
    }

    const clerks = normaliseClerks(raw?.clerks, fields);

    // A clerk docket with enough money read counts too: the top level may be
    // thin when the photo holds several dockets.
    const moneyRead = Math.max(
        MONEY_FIELDS.filter((f) => fields[f]?.value !== null).length,
        ...clerks.map((c) => CLERK_NUMBER_FIELDS.filter((n) => c[n].value !== null).length),
    );
    if (moneyRead < MIN_MONEY_FIELDS) {
        warnings.push('Too few figures were legible for this to be a shift docket.');
        return {
            status: 'unreadable', provider, model, fields, suspectFields: [], warnings, usage, clerks: [],
        };
    }

    const { fields: trusted, suspectFields } = applyReconcileTrust(fields);

    // Averaged over the money fields only. Identity fields are easy to read and
    // would flatter the average without saying anything about the figures.
    const scored = MONEY_FIELDS.filter((f) => trusted[f]?.value !== null);
    const overall = scored.length
        ? scored.reduce((sum, f) => sum + trusted[f].confidence, 0) / scored.length
        : 0;

    if (overall < UNREADABLE_CONFIDENCE) {
        warnings.push('The photograph was too unclear to read reliably.');
        return {
            status: 'unreadable', provider, model, fields: trusted, suspectFields, warnings, usage, clerks,
        };
    }

    if (suspectFields.length > 0) {
        warnings.push('Some figures do not add up against the rest of the docket.');
    }

    return {
        status: suspectFields.length > 0 ? 'needs_review' : 'ok',
        provider,
        model,
        fields: trusted,
        suspectFields,
        warnings,
        usage,
        clerks,
    };
}

/**
 * The clerk dockets the model listed. A docket with no money read is dropped.
 * When the model listed none (an older reply shape), the top-level docket
 * stands in as the only clerk, so one-docket photos still fill the form.
 */
function normaliseClerks(rawClerks: unknown, top: Record<string, DocketField>): ExtractedClerk[] {
    const list = Array.isArray(rawClerks) ? rawClerks : [];
    const clerks: ExtractedClerk[] = [];
    for (const entry of list) {
        if (typeof entry !== 'object' || entry === null) continue;
        const e = entry as Record<string, { value?: unknown; confidence?: unknown } | undefined>;
        const clerk = {} as Record<string, DocketField>;
        for (const name of CLERK_STRING_FIELDS) {
            const v = e[name]?.value;
            clerk[name] = { value: v === null || v === undefined || v === '' ? null : String(v), confidence: clampConfidence(e[name]?.confidence) };
        }
        for (const name of CLERK_NUMBER_FIELDS) {
            clerk[name] = { value: toNumber(e[name]?.value), confidence: clampConfidence(e[name]?.confidence) };
        }
        const hasMoney = CLERK_NUMBER_FIELDS.some((n) => clerk[n].value !== null);
        if (hasMoney) clerks.push(clerk as unknown as ExtractedClerk);
    }
    if (clerks.length > 0) return clerks;

    const fromTop = {} as Record<string, DocketField>;
    for (const name of [...CLERK_STRING_FIELDS, ...CLERK_NUMBER_FIELDS]) {
        fromTop[name] = top[name] ?? { value: null, confidence: 0 };
    }
    return CLERK_NUMBER_FIELDS.some((n) => fromTop[n].value !== null) ? [fromTop as unknown as ExtractedClerk] : [];
}

/** Every field null — what an unreadable image yields. */
function emptyFields(): Record<string, DocketField> {
    const fields: Record<string, DocketField> = {};
    for (const name of [...IDENTITY_FIELDS, ...FIGURE_FIELDS, ...SLIP_FIELDS] as readonly string[]) {
        fields[name] = { value: null, confidence: 0 };
    }
    return fields;
}

export function unreadable(provider: string, model: string | null, warning: string): DocketExtraction {
    return {
        status: 'unreadable',
        provider,
        model,
        fields: emptyFields(),
        suspectFields: [],
        warnings: [warning],
        usage: null,
        clerks: [],
    };
}

/** Direct-Anthropic fallback model (used only when no OpenRouter key is set). Sonnet 5.5, same as OpenRouter. */
export const EXTRACTION_MODEL = 'claude-sonnet-5-5';

class AnthropicReceiptExtractor implements ReceiptExtractor {
    async extract({ image, mediaType, timezone, moreImages = [] }: ExtractInput): Promise<DocketExtraction> {
        const client = new Anthropic();
        const photos = [{ image, mediaType }, ...moreImages];

        let response;
        try {
            response = await client.messages.create({
                model: EXTRACTION_MODEL,
                max_tokens: 4000,
                // Same request shape as the OpenRouter path, which is tested
                // live: no forced tool (Sonnet 5.5 rejects tool_choice "tool"),
                // the system prompt requires the call instead.
                system: `${SYSTEM_PROMPT}\n\nAlways answer by calling ${EXTRACTION_TOOL.name} exactly once, even when the photo is unclear (use null for anything you cannot read). Never answer in plain text.`,
                tools: [EXTRACTION_TOOL],
                tool_choice: { type: 'auto' },
                messages: [
                    {
                        role: 'user',
                        content: [
                            ...photos.map((p) => ({
                                type: 'image' as const,
                                source: { type: 'base64' as const, media_type: p.mediaType, data: p.image.toString('base64') },
                            })),
                            { type: 'text', text: photoInstruction(photos.length, timezone) },
                        ],
                    },
                ],
            });
        } catch (error) {
            // Typed chain, never message string-matching. Any provider failure
            // becomes an unreadable result rather than a 500: the owner can
            // still key the shift in by hand, which must not be blocked by a
            // vendor outage.
            if (error instanceof Anthropic.RateLimitError) {
                return unreadable('anthropic', EXTRACTION_MODEL, 'The reading service is busy. Try again shortly, or enter the shift by hand.');
            }
            if (error instanceof Anthropic.AuthenticationError) {
                console.error('[receipt-extract] ANTHROPIC_API_KEY is missing or invalid');
                return unreadable('anthropic', EXTRACTION_MODEL, 'Docket reading is not configured. Enter the shift by hand.');
            }
            if (error instanceof Anthropic.APIError) {
                console.error('[receipt-extract] API error:', error.status, error.message);
                return unreadable('anthropic', EXTRACTION_MODEL, 'The docket could not be read. Enter the shift by hand.');
            }
            throw error;
        }

        // Guard the refusal stop reason before touching content.
        if (response.stop_reason === 'refusal') {
            return unreadable('anthropic', EXTRACTION_MODEL, 'The image could not be processed. Enter the shift by hand.');
        }

        const toolUse = response.content.find(
            (block): block is Anthropic.ToolUseBlock => block.type === 'tool_use',
        );

        if (!toolUse) {
            return unreadable('anthropic', EXTRACTION_MODEL, 'No shift figures were found in that image.');
        }

        // `input` is already parsed by the SDK; guard the shape rather than the
        // JSON, and never string-match on the serialised form.
        if (typeof toolUse.input !== 'object' || toolUse.input === null) {
            return unreadable('anthropic', EXTRACTION_MODEL, 'The docket could not be read. Enter the shift by hand.');
        }

        return normaliseExtraction(
            toolUse.input as Record<string, any>,
            'anthropic',
            EXTRACTION_MODEL,
            { input_tokens: response.usage.input_tokens, output_tokens: response.usage.output_tokens },
        );
    }
}

/**
 * A deterministic extractor for tests and for local work without an API key.
 *
 * Returns the real sample docket, so a developer with no key still exercises
 * the whole review flow rather than a blank form.
 */
class StubReceiptExtractor implements ReceiptExtractor {
    async extract(): Promise<DocketExtraction> {
        const sample: Record<string, { value: string | number | null; confidence: number }> = {
            trading_date: { value: '2026-08-23', confidence: 0.97 },
            register_number: { value: 'Lane #02', confidence: 0.98 },
            shift_number: { value: 1871, confidence: 0.99 },
            shift_identifier: { value: '001000C6A2E80DE0', confidence: 0.9 },
            receipt_number: { value: '00087390', confidence: 0.95 },
            operator_label: { value: 'Clerk 2', confidence: 0.98 },
            shift_start: { value: null, confidence: 0 },
            shift_end: { value: null, confidence: 0 },
            gross_sales: { value: 405.94, confidence: 0.98 },
            rounding: { value: 0.01, confidence: 0.95 },
            nett_sales: { value: 405.95, confidence: 0.99 },
            cash_count: { value: 3, confidence: 0.97 },
            cash_sales: { value: 33.65, confidence: 0.98 },
            eftpos_count: { value: 20, confidence: 0.97 },
            eftpos_sales: { value: 372.30, confidence: 0.98 },
            opening_float: { value: 350.0, confidence: 0.97 },
            safe_drop_count: { value: 1, confidence: 0.95 },
            safe_drop_total: { value: 32.65, confidence: 0.96 },
            cash_in_drawer: { value: 351.0, confidence: 0.97 },
            eftpos_in_drawer: { value: 372.30, confidence: 0.97 },
            gst_ex_sales: { value: 118.35, confidence: 0.94 },
            gst_inc_sales: { value: 287.60, confidence: 0.94 },
            gst_collected: { value: 26.16, confidence: 0.93 },
            error_correct_count: { value: 1, confidence: 0.9 },
            error_correct_total: { value: 4.0, confidence: 0.9 },
            cancel_count: { value: 3, confidence: 0.9 },
            cancel_total: { value: 23.79, confidence: 0.9 },
            no_sale_count: { value: 1, confidence: 0.9 },
            safe_drop_slip_total: { value: 32.65, confidence: 0.95 },
        };

        return normaliseExtraction(sample, 'stub', null, null);
    }
}

/**
 * The OpenRouter key. OPENROUTER_API_KEY is OpenRouter's own spelling;
 * OPEN_ROUTER_API_KEY is accepted too, because that is how this project's
 * .env.local and Vercel settings name it.
 */
export function openRouterApiKey(): string | undefined {
    return process.env.OPENROUTER_API_KEY || process.env.OPEN_ROUTER_API_KEY || undefined;
}

/** OpenRouter model id: Claude Sonnet 5.5. Override with OPENROUTER_MODEL. */
export const OPENROUTER_DEFAULT_MODEL = 'anthropic/claude-sonnet-5.5';
/**
 * Tried once when Sonnet cannot produce a reading — a provider error, no tool
 * call, or a photo it found unreadable. Override with OPENROUTER_FALLBACK_MODEL;
 * set it to "none" to switch the second attempt off.
 */
export const OPENROUTER_FALLBACK_MODEL = 'anthropic/claude-opus-5.5';

/** The backup model, or null when it is switched off or the same as the primary. */
export function openRouterFallbackModel(primary: string): string | null {
    const raw = (process.env.OPENROUTER_FALLBACK_MODEL ?? OPENROUTER_FALLBACK_MODEL).trim();
    if (!raw || raw.toLowerCase() === 'none' || raw === primary) return null;
    return raw;
}
const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const OPENROUTER_TIMEOUT_MS = 60_000;

/** The parts of an OpenRouter chat response this reader looks at. */
interface OpenRouterResponse {
    model?: string;
    error?: { message?: string; metadata?: { provider_name?: string; raw?: string } };
    choices?: Array<{
        message?: { tool_calls?: Array<{ function?: { name?: string; arguments?: unknown } }> };
    }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
}

/**
 * Claude through OpenRouter's OpenAI-compatible chat API.
 *
 * Plain fetch, no SDK: one POST is all this needs. The same tool schema is
 * offered as a function, so the result goes through normaliseExtraction
 * exactly like the direct Anthropic path.
 *
 * Sonnet 5.5 first. If it does not produce a reading, the same photo goes once
 * to the backup model (Opus 5.5) — except when the key or the account is the
 * problem, which no other model would fix. Which model read it is returned in
 * `model` and saved on the ShiftSale as extraction_model.
 */
class OpenRouterReceiptExtractor implements ReceiptExtractor {
    private readonly model = process.env.OPENROUTER_MODEL || OPENROUTER_DEFAULT_MODEL;

    async extract(input: ExtractInput): Promise<DocketExtraction> {
        const first = await this.readWith(this.model, input);
        if (first.result.status !== 'unreadable' || !first.retryable) return first.result;

        const backup = openRouterFallbackModel(this.model);
        if (!backup) return first.result;

        console.warn(`[receipt-extract] ${this.model} could not read the docket (${first.result.warnings.join(' ')}); retrying with ${backup}`);
        const second = await this.readWith(backup, input);
        return second.result;
    }

    /**
     * One call to one model. `retryable` is false when the failure is the key
     * or the account (401/402/403): another model would fail the same way.
     */
    private async readWith(
        model: string,
        { image, mediaType, timezone, moreImages = [] }: ExtractInput,
    ): Promise<{ result: DocketExtraction; retryable: boolean }> {
        const photos = [{ image, mediaType }, ...moreImages];
        const done = (result: DocketExtraction, retryable = true) => ({ result, retryable });
        let response: Response;
        try {
            response = await fetch(OPENROUTER_URL, {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${openRouterApiKey()}`,
                    'Content-Type': 'application/json',
                    // ASCII only: fetch rejects any header byte above 255, and an em
                    // dash here once stopped every request from being sent at all.
                    'X-Title': 'RetailOps AU - docket reader',
                    ...(process.env.NEXT_PUBLIC_APP_URL ? { 'HTTP-Referer': process.env.NEXT_PUBLIC_APP_URL } : {}),
                },
                body: JSON.stringify({
                    model,
                    max_tokens: 4000,
                    temperature: 0,
                    messages: [
                        {
                            role: 'system',
                            content: `${SYSTEM_PROMPT}\n\nAlways answer by calling ${EXTRACTION_TOOL.name} exactly once, even when the photo is unclear (use null for anything you cannot read). Never answer in plain text.`,
                        },
                        {
                            role: 'user',
                            content: [
                                ...photos.map((p) => ({
                                    type: 'image_url',
                                    image_url: { url: `data:${p.mediaType};base64,${p.image.toString('base64')}` },
                                })),
                                { type: 'text', text: photoInstruction(photos.length, timezone) },
                            ],
                        },
                    ],
                    tools: [{
                        type: 'function',
                        function: {
                            name: EXTRACTION_TOOL.name,
                            description: EXTRACTION_TOOL.description,
                            parameters: EXTRACTION_TOOL.input_schema,
                        },
                    }],
                    // 'auto', not a forced call: Sonnet 5.5 rejects a forced tool
                    // ("tool_choice: type tool and any are not supported for this
                    // model" — found by the live test). The system prompt below
                    // requires the call; a reply without one is handled as unreadable.
                    tool_choice: 'auto',
                }),
                signal: AbortSignal.timeout(OPENROUTER_TIMEOUT_MS),
            });
        } catch (error) {
            // Network failure or timeout. Never a 500: the figures can still be
            // typed in by hand. Not retried on the backup model: a different
            // model cannot fix the network, and a second 60-second wait on the
            // dearer model left staff staring at "Reading" for two minutes.
            console.error('[receipt-extract] OpenRouter request failed:', error);
            return done(unreadable('openrouter', model, 'The reading service could not be reached. Try again, or enter the figures by hand.'), false);
        }

        if (response.status === 429) {
            // Busy is busy for every model; retrying on Opus only costs more.
            return done(unreadable('openrouter', model, 'The reading service is busy. Try again shortly, or enter the figures by hand.'), false);
        }
        if (response.status === 401 || response.status === 403) {
            console.error('[receipt-extract] OPENROUTER_API_KEY is missing or invalid');
            return done(unreadable('openrouter', model, 'Docket reading is not configured. Enter the figures by hand.'), false);
        }
        if (response.status === 402) {
            console.error('[receipt-extract] OpenRouter account is out of credit');
            return done(unreadable('openrouter', model, 'Docket reading is unavailable right now. Enter the figures by hand.'), false);
        }

        let payload: OpenRouterResponse;
        try {
            payload = await response.json();
        } catch {
            return done(unreadable('openrouter', model, 'The docket could not be read. Enter the figures by hand.'));
        }

        if (!response.ok || payload?.error) {
            // The upstream provider's own reason is in metadata.raw; the top-level
            // message is only ever "Provider returned error".
            console.error(
                '[receipt-extract] OpenRouter error:', model, response.status, payload?.error?.message,
                payload?.error?.metadata?.provider_name ?? '', payload?.error?.metadata?.raw ?? '',
            );
            return done(unreadable('openrouter', model, 'The docket could not be read. Enter the figures by hand.'));
        }

        const choice = payload?.choices?.[0];
        const call = choice?.message?.tool_calls?.find(
            (c) => c?.function?.name === EXTRACTION_TOOL.name,
        );
        if (!call) {
            return done(unreadable('openrouter', model, 'No shift figures were found in that image.'));
        }

        let args: unknown;
        try {
            const raw = call.function?.arguments;
            args = typeof raw === 'string' ? JSON.parse(raw) : raw;
        } catch {
            return done(unreadable('openrouter', model, 'The docket could not be read. Enter the figures by hand.'));
        }
        if (typeof args !== 'object' || args === null) {
            return done(unreadable('openrouter', model, 'The docket could not be read. Enter the figures by hand.'));
        }

        return done(normaliseExtraction(
            args as Record<string, unknown>,
            'openrouter',
            payload?.model || model,
            payload?.usage
                ? { input_tokens: payload.usage.prompt_tokens ?? 0, output_tokens: payload.usage.completion_tokens ?? 0 }
                : null,
        ));
    }
}

/**
 * The configured extractor.
 *
 * OpenRouter first (the configured production path), then a direct Anthropic
 * key, then the stub — so a developer without a key gets a working review flow
 * instead of an error they have to diagnose.
 */
export function getReceiptExtractor(): ReceiptExtractor {
    if (process.env.RECEIPT_EXTRACT_PROVIDER === 'stub') return new StubReceiptExtractor();
    if (openRouterApiKey()) return new OpenRouterReceiptExtractor();
    if (process.env.ANTHROPIC_API_KEY) return new AnthropicReceiptExtractor();
    return new StubReceiptExtractor();
}

/** True when a real provider is configured. Drives the UI's upload affordance. */
export function isExtractionConfigured(): boolean {
    return process.env.RECEIPT_EXTRACT_PROVIDER === 'stub'
        || !!openRouterApiKey()
        || !!process.env.ANTHROPIC_API_KEY;
}
