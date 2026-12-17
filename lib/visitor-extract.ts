import Anthropic from '@anthropic-ai/sdk';
import type { VisitorType } from '@/types/database';
import { MAX_LENGTHS, VISITOR_TYPES } from './visitor-utils';
import {
    EXTRACTION_MODEL,
    OPENROUTER_DEFAULT_MODEL,
    openRouterApiKey,
    openRouterFallbackModel,
    type DocketMediaType,
} from './receipt-extract';

/**
 * Reads visitor details from photos staff attach to "Record a visitor".
 *
 * The same AI and the same rules as the sales receipt reader
 * (lib/receipt-extract.ts): Sonnet 5.5 through OpenRouter, one retry on Opus
 * 5.5 when Sonnet cannot read it, a direct Anthropic key as the fallback, and a
 * stub when nothing is configured. It returns a DRAFT that fills the form; the
 * person recording the visitor checks it and saves. Nothing is written here.
 *
 * What it reads (the owner's list, 2026-12-08):
 *   - a delivery docket or invoice   → supplier company, driver, what was delivered
 *   - a business card or work order  → name, company, phone, purpose
 *   - an ID / licence card           → the NAME ONLY
 *   - a paper visitor-book page      → one visitor per line
 *
 * PRIVACY. From an ID card only the person's name is taken. Licence or card
 * numbers, date of birth and address are never asked for, and are stripped
 * here even if a model returns them in a free-text field.
 */

export const MAX_VISITOR_PHOTOS = 4;

export type VisitorDocumentKind = 'delivery_docket' | 'business_card' | 'work_order' | 'id_card' | 'visitor_book' | 'other';

export interface ExtractedVisitor {
    visitor_name: string | null;
    visitor_company: string | null;
    visitor_phone: string | null;
    visitor_type: VisitorType | null;
    visit_purpose: string | null;
    notes: string | null;
    /** HH:mm (24h) when the photo shows an arrival / sign-in time; else null. */
    arrived_time: string | null;
}

export interface VisitorExtraction {
    /** ok: at least one visitor with a name; unreadable: nothing usable. */
    status: 'ok' | 'unreadable';
    document_kind: VisitorDocumentKind | null;
    visitors: ExtractedVisitor[];
    warnings: string[];
    provider: string;
    model: string | null;
}

export interface VisitorExtractInput {
    photos: Array<{ image: Buffer; mediaType: DocketMediaType }>;
    timezone: string;
}

export interface VisitorExtractor {
    extract(input: VisitorExtractInput): Promise<VisitorExtraction>;
}

const DOCUMENT_KINDS: VisitorDocumentKind[] = ['delivery_docket', 'business_card', 'work_order', 'id_card', 'visitor_book', 'other'];

const TOOL = {
    name: 'record_visitors',
    description: 'Record the visitor details read from the photos.',
    input_schema: {
        type: 'object' as const,
        properties: {
            document_kind: {
                type: 'string',
                enum: DOCUMENT_KINDS,
                description: 'What the photos mainly show.',
            },
            visitors: {
                type: 'array',
                description: 'One entry per visitor. A visitor-book page has one per line; a docket, card or ID has one.',
                items: {
                    type: 'object',
                    properties: {
                        visitor_name: { type: ['string', 'null'], description: "The visitor's full name (driver, contractor, rep…). Null if not shown." },
                        visitor_company: { type: ['string', 'null'], description: 'Their company or the supplier on the docket/invoice/card.' },
                        visitor_phone: { type: ['string', 'null'], description: 'A phone number for the visitor or their company, digits as printed.' },
                        visitor_type: { type: ['string', 'null'], enum: [...VISITOR_TYPES, null], description: 'delivery for a docket/invoice driver; contractor for trades/service/work orders; auditor for inspectors/auditors; rep for sales reps; guest; other.' },
                        visit_purpose: { type: ['string', 'null'], description: 'Short reason, e.g. "Delivery: 12 cartons milk (INV 4471)" or "Fridge service". Include the docket/invoice/work-order number when shown.' },
                        notes: { type: ['string', 'null'], description: 'Anything else useful and short. Never ID numbers, dates of birth or addresses.' },
                        arrived_time: { type: ['string', 'null'], description: 'Sign-in / arrival time written on the page, as HH:MM 24-hour. Null if none.' },
                    },
                    required: ['visitor_name'],
                },
            },
        },
        required: ['document_kind', 'visitors'],
    },
};

const SYSTEM_PROMPT = `You read photos that staff at an Australian venue take when a visitor arrives, and fill in the venue's visitor log.
The photos can be: a delivery docket or invoice, a business card, a contractor work order, an ID or driver licence card, or a page of a paper visitor sign-in book.

Rules:
- Only report what is printed or handwritten in the photos. Never guess a name, company or phone number. Use null when it is not there.
- Delivery docket / invoice: the visitor is the driver if a driver name is shown, otherwise use the supplier as the company and leave the name null. visitor_type = delivery. Put what was delivered and the docket/invoice number in visit_purpose.
- Business card: name, company, phone. Choose visitor_type from the role (sales → rep; trade/service → contractor).
- Work order: the technician and their company; visitor_type = contractor; the job in visit_purpose.
- ID / licence card: ONLY the person's name. Never report the licence or card number, date of birth, address or any other ID detail, anywhere.
- Visitor book page: one entry per filled-in line, in the order written. Include the sign-in time when written.
- Several photos may show the same visitor (e.g. a card and a docket): combine them into ONE entry.
- Keep visit_purpose and notes short (under 120 characters).`;

function instruction(count: number, timezone: string): string {
    return `${count > 1 ? `These ${count} photos were taken for one visit (or one visitor-book page).` : 'Read this photo.'} The venue is in ${timezone}.`;
}

// ───── Normalising the model's answer (pure; tested) ─────

const PHONE_CHARS = /[^0-9+]/g;
const TIME_24H = /^([01]?\d|2[0-3])[:.]([0-5]\d)$/;
/** Anything that looks like an ID detail is dropped from free text. */
const ID_DETAIL = /\b(licen[cs]e|lic\.?\s*no|card\s*(no|number)|d\.?o\.?b|date of birth|born)\b/i;

function text(raw: unknown, max: number): string | null {
    if (typeof raw !== 'string') return null;
    const v = raw.trim().replace(/\s+/g, ' ');
    if (!v || /^(null|n\/a|unknown|-)$/i.test(v)) return null;
    return v.slice(0, max);
}

function freeText(raw: unknown, max: number): string | null {
    const v = text(raw, max);
    return v && !ID_DETAIL.test(v) ? v : null;
}

function phone(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const digits = raw.replace(PHONE_CHARS, '');
    // The form keeps digits only (record-visitor-dialog strips the rest), so an
    // Australian +61 number is written the local way: +61 (0)412… → 0412…
    const plainDigits = digits.startsWith('+61')
        ? `0${digits.slice(3).replace(/^0/, '')}`
        : digits.replace(/\+/g, '');
    if (plainDigits.length < 6 || plainDigits.length > MAX_LENGTHS.visitor_phone) return null;
    return plainDigits;
}

function time24(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const m = TIME_24H.exec(raw.trim());
    return m ? `${m[1].padStart(2, '0')}:${m[2]}` : null;
}

function visitorType(raw: unknown): VisitorType | null {
    return typeof raw === 'string' && (VISITOR_TYPES as readonly string[]).includes(raw) ? raw as VisitorType : null;
}

/** Turn the model's tool input into a safe draft. Never throws. */
export function normaliseVisitorExtraction(
    raw: Record<string, unknown>,
    provider: string,
    model: string | null,
): VisitorExtraction {
    const kind = typeof raw.document_kind === 'string' && (DOCUMENT_KINDS as string[]).includes(raw.document_kind)
        ? raw.document_kind as VisitorDocumentKind
        : null;
    const list = Array.isArray(raw.visitors) ? raw.visitors : [];

    const visitors: ExtractedVisitor[] = [];
    for (const item of list.slice(0, 30)) {
        if (typeof item !== 'object' || item === null) continue;
        const v = item as Record<string, unknown>;
        const out: ExtractedVisitor = {
            visitor_name: text(v.visitor_name, MAX_LENGTHS.visitor_name),
            visitor_company: text(v.visitor_company, MAX_LENGTHS.visitor_company),
            // An ID card gives the name only, whatever else came back.
            visitor_phone: kind === 'id_card' ? null : phone(v.visitor_phone),
            visitor_type: visitorType(v.visitor_type),
            visit_purpose: kind === 'id_card' ? null : freeText(v.visit_purpose, MAX_LENGTHS.visit_purpose),
            notes: kind === 'id_card' ? null : freeText(v.notes, MAX_LENGTHS.notes),
            arrived_time: time24(v.arrived_time),
        };
        if (kind === 'id_card') out.visitor_company = null;
        // A row with nothing to fill the form with is not a visitor.
        if (!out.visitor_name && !out.visitor_company) continue;
        visitors.push(out);
    }

    const warnings: string[] = [];
    if (visitors.length === 0) warnings.push('No visitor details were found in the photos. Fill in the form by hand.');
    else if (visitors.some(v => !v.visitor_name)) warnings.push('No visitor name on the photo. Type the name in.');

    return {
        status: visitors.length > 0 ? 'ok' : 'unreadable',
        document_kind: kind,
        visitors,
        warnings,
        provider,
        model,
    };
}

function unreadable(provider: string, model: string | null, warning: string): VisitorExtraction {
    return { status: 'unreadable', document_kind: null, visitors: [], warnings: [warning], provider, model };
}

// ───── Providers ─────

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';

/** The parts of an OpenRouter chat response this reader looks at. */
interface OpenRouterPayload {
    model?: string;
    error?: { message?: string; metadata?: { raw?: string } };
    choices?: Array<{ message?: { tool_calls?: Array<{ function?: { name?: string; arguments?: unknown } }> } }>;
}
const TIMEOUT_MS = 60_000;
const ALWAYS_CALL = `Always answer by calling ${TOOL.name} exactly once, even when the photo is unclear (use null for anything you cannot read). Never answer in plain text.`;

class OpenRouterVisitorExtractor implements VisitorExtractor {
    private readonly model = process.env.OPENROUTER_MODEL || OPENROUTER_DEFAULT_MODEL;

    async extract(input: VisitorExtractInput): Promise<VisitorExtraction> {
        const first = await this.readWith(this.model, input);
        if (first.result.status !== 'unreadable' || !first.retryable) return first.result;
        const backup = openRouterFallbackModel(this.model);
        if (!backup) return first.result;
        console.warn(`[visitor-extract] ${this.model} could not read the photos; retrying with ${backup}`);
        return (await this.readWith(backup, input)).result;
    }

    private async readWith(model: string, { photos, timezone }: VisitorExtractInput): Promise<{ result: VisitorExtraction; retryable: boolean }> {
        const done = (result: VisitorExtraction, retryable = true) => ({ result, retryable });
        let response: Response;
        try {
            response = await fetch(OPENROUTER_URL, {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${openRouterApiKey()}`,
                    'Content-Type': 'application/json',
                    // ASCII only (fetch rejects header bytes above 255).
                    'X-Title': 'RetailOps AU - visitor reader',
                    ...(process.env.NEXT_PUBLIC_APP_URL ? { 'HTTP-Referer': process.env.NEXT_PUBLIC_APP_URL } : {}),
                },
                body: JSON.stringify({
                    model,
                    max_tokens: 3000,
                    temperature: 0,
                    messages: [
                        { role: 'system', content: `${SYSTEM_PROMPT}\n\n${ALWAYS_CALL}` },
                        {
                            role: 'user',
                            content: [
                                ...photos.map(p => ({ type: 'image_url', image_url: { url: `data:${p.mediaType};base64,${p.image.toString('base64')}` } })),
                                { type: 'text', text: instruction(photos.length, timezone) },
                            ],
                        },
                    ],
                    tools: [{ type: 'function', function: { name: TOOL.name, description: TOOL.description, parameters: TOOL.input_schema } }],
                    // 'auto': Sonnet 5.5 rejects a forced tool (found by the receipt reader's live test).
                    tool_choice: 'auto',
                }),
                signal: AbortSignal.timeout(TIMEOUT_MS),
            });
        } catch (error) {
            console.error('[visitor-extract] OpenRouter request failed:', error);
            return done(unreadable('openrouter', model, 'The reading service could not be reached. Try again, or fill in the form by hand.'), false);
        }

        if (response.status === 429) return done(unreadable('openrouter', model, 'The reading service is busy. Try again shortly, or fill in the form by hand.'), false);
        if (response.status === 401 || response.status === 403) {
            console.error('[visitor-extract] OPENROUTER_API_KEY is missing or invalid');
            return done(unreadable('openrouter', model, 'Photo reading is not configured. Fill in the form by hand.'), false);
        }
        if (response.status === 402) {
            console.error('[visitor-extract] OpenRouter account is out of credit');
            return done(unreadable('openrouter', model, 'Photo reading is unavailable right now. Fill in the form by hand.'), false);
        }

        let payload: OpenRouterPayload;
        try { payload = await response.json(); } catch { return done(unreadable('openrouter', model, 'The photos could not be read. Fill in the form by hand.')); }
        if (!response.ok || payload?.error) {
            console.error('[visitor-extract] OpenRouter error:', model, response.status, payload?.error?.message, payload?.error?.metadata?.raw ?? '');
            return done(unreadable('openrouter', model, 'The photos could not be read. Fill in the form by hand.'));
        }

        const call = payload?.choices?.[0]?.message?.tool_calls?.find((c) => c?.function?.name === TOOL.name);
        if (!call) return done(unreadable('openrouter', model, 'No visitor details were found in the photos. Fill in the form by hand.'));
        let args: unknown;
        try {
            const raw = call.function?.arguments;
            args = typeof raw === 'string' ? JSON.parse(raw) : raw;
        } catch {
            return done(unreadable('openrouter', model, 'The photos could not be read. Fill in the form by hand.'));
        }
        if (typeof args !== 'object' || args === null) return done(unreadable('openrouter', model, 'The photos could not be read. Fill in the form by hand.'));
        return done(normaliseVisitorExtraction(args as Record<string, unknown>, 'openrouter', payload?.model || model));
    }
}

class AnthropicVisitorExtractor implements VisitorExtractor {
    async extract({ photos, timezone }: VisitorExtractInput): Promise<VisitorExtraction> {
        const client = new Anthropic();
        let response;
        try {
            response = await client.messages.create({
                model: EXTRACTION_MODEL,
                max_tokens: 3000,
                system: `${SYSTEM_PROMPT}\n\n${ALWAYS_CALL}`,
                tools: [TOOL as unknown as Anthropic.Tool],
                tool_choice: { type: 'auto' },
                messages: [{
                    role: 'user',
                    content: [
                        ...photos.map(p => ({
                            type: 'image' as const,
                            source: { type: 'base64' as const, media_type: p.mediaType, data: p.image.toString('base64') },
                        })),
                        { type: 'text' as const, text: instruction(photos.length, timezone) },
                    ],
                }],
            });
        } catch (error) {
            if (error instanceof Anthropic.RateLimitError) return unreadable('anthropic', EXTRACTION_MODEL, 'The reading service is busy. Try again shortly, or fill in the form by hand.');
            if (error instanceof Anthropic.APIError) {
                console.error('[visitor-extract] API error:', error.status, error.message);
                return unreadable('anthropic', EXTRACTION_MODEL, 'The photos could not be read. Fill in the form by hand.');
            }
            throw error;
        }
        if (response.stop_reason === 'refusal') return unreadable('anthropic', EXTRACTION_MODEL, 'The photos could not be processed. Fill in the form by hand.');
        const toolUse = response.content.find((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use');
        if (!toolUse || typeof toolUse.input !== 'object' || toolUse.input === null) {
            return unreadable('anthropic', EXTRACTION_MODEL, 'No visitor details were found in the photos. Fill in the form by hand.');
        }
        return normaliseVisitorExtraction(toolUse.input as Record<string, unknown>, 'anthropic', EXTRACTION_MODEL);
    }
}

/** For tests and local work without a key: a delivery docket. */
class StubVisitorExtractor implements VisitorExtractor {
    async extract(): Promise<VisitorExtraction> {
        return normaliseVisitorExtraction({
            document_kind: 'delivery_docket',
            visitors: [{
                visitor_name: 'Sam Driver',
                visitor_company: 'Fresh Produce Co',
                visitor_phone: '0412 345 678',
                visitor_type: 'delivery',
                visit_purpose: 'Delivery: fruit and veg (INV 4471)',
                notes: null,
                arrived_time: null,
            }],
        }, 'stub', null);
    }
}

export function getVisitorExtractor(): VisitorExtractor {
    if (process.env.RECEIPT_EXTRACT_PROVIDER === 'stub') return new StubVisitorExtractor();
    if (openRouterApiKey()) return new OpenRouterVisitorExtractor();
    if (process.env.ANTHROPIC_API_KEY) return new AnthropicVisitorExtractor();
    return new StubVisitorExtractor();
}

/** True when a real reader is configured (the form offers reading only then). */
export function isVisitorExtractionConfigured(): boolean {
    return process.env.RECEIPT_EXTRACT_PROVIDER === 'stub' || !!openRouterApiKey() || !!process.env.ANTHROPIC_API_KEY;
}
