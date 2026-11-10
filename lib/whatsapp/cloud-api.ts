import { createHmac, timingSafeEqual } from 'crypto';

/**
 * Meta WhatsApp Cloud API: webhook verification, payload parsing, sending.
 *
 * One bot number serves every business (migration 053). Everything here is
 * provider plumbing and knows nothing about users or permissions — that lives
 * in ./handle-message.
 *
 * ENV
 *   WHATSAPP_ACCESS_TOKEN     system-user (or temporary) token
 *   WHATSAPP_PHONE_NUMBER_ID  the bot number's id, from API Setup
 *   WHATSAPP_APP_SECRET       App settings → Basic; signs every webhook
 *   WHATSAPP_VERIFY_TOKEN     the string typed into the webhook settings
 *   WHATSAPP_GRAPH_VERSION    optional, default below
 *   WHATSAPP_DISPLAY_NUMBER   optional; otherwise read from the Graph API
 */

const DEFAULT_GRAPH_VERSION = 'v23.0';

/** WhatsApp's own ceiling for a text message body. */
export const MAX_TEXT_LENGTH = 4096;

/**
 * A Graph API URL carrying appsecret_proof (HMAC-SHA256 of the token, keyed by
 * the app secret). An app with "Require app secret" on refuses every call
 * without it; one with it off accepts it anyway, so it is always sent.
 */
export function graphUrl(path: string, token: string, appSecret = process.env.WHATSAPP_APP_SECRET): string {
    const url = new URL(`https://graph.facebook.com/${process.env.WHATSAPP_GRAPH_VERSION || DEFAULT_GRAPH_VERSION}/${path}`);
    if (appSecret) url.searchParams.set('appsecret_proof', createHmac('sha256', appSecret).update(token).digest('hex'));
    return url.toString();
}

/** True when the bot can both receive and send. Drives the settings UI. */
export function isWhatsAppConfigured(): boolean {
    return !!(
        process.env.WHATSAPP_ACCESS_TOKEN &&
        process.env.WHATSAPP_PHONE_NUMBER_ID &&
        process.env.WHATSAPP_APP_SECRET &&
        process.env.WHATSAPP_VERIFY_TOKEN
    );
}

/**
 * Check Meta's X-Hub-Signature-256 header against the RAW request body.
 *
 * The body must be the exact bytes Meta sent: re-serialising parsed JSON
 * changes whitespace and escapes and the signature no longer matches.
 * Fails closed when the secret is missing.
 */
export function verifySignature(rawBody: string, header: string | null, appSecret: string | undefined): boolean {
    if (!appSecret || !header || !header.startsWith('sha256=')) return false;
    const expected = createHmac('sha256', appSecret).update(rawBody, 'utf8').digest('hex');
    const given = header.slice('sha256='.length);
    if (given.length !== expected.length) return false;
    return timingSafeEqual(Buffer.from(given, 'utf8'), Buffer.from(expected, 'utf8'));
}

/** The webhook subscription handshake. Returns the challenge to echo, or null. */
export function verifySubscription(params: URLSearchParams, verifyToken: string | undefined): string | null {
    if (!verifyToken) return null;
    if (params.get('hub.mode') !== 'subscribe') return null;
    if (params.get('hub.verify_token') !== verifyToken) return null;
    return params.get('hub.challenge');
}

/** Digits only, as WhatsApp's wa_id. "+61 412 345 678" → "61412345678". */
export function normalisePhone(raw: string | null | undefined): string {
    return String(raw ?? '').replace(/\D/g, '');
}

/** "61412345678" → "+61 ••• ••• 678", for showing a linked number back. */
export function maskPhone(phone: string): string {
    const digits = normalisePhone(phone);
    if (digits.length < 6) return '•••';
    return `+${digits.slice(0, 2)} ••• ••• ${digits.slice(-3)}`;
}

export interface InboundMessage {
    /** Meta's message id — the dedupe key. */
    id: string;
    /** Sender's wa_id, digits only. */
    from: string;
    /** WhatsApp profile name, display only — never an identity. */
    profileName: string | null;
    type: string;
    /** Text body, or a button/list reply's title. Null for media. */
    text: string | null;
    /** Unix seconds, as Meta sends it. */
    timestamp: number;
}

/**
 * The user messages in a webhook payload, ignoring delivery statuses and
 * anything addressed to a different phone number id.
 */
export function parseInbound(payload: any, phoneNumberId: string | undefined): InboundMessage[] {
    const out: InboundMessage[] = [];
    if (payload?.object !== 'whatsapp_business_account') return out;

    for (const entry of payload.entry ?? []) {
        for (const change of entry?.changes ?? []) {
            const value = change?.value;
            if (change?.field !== 'messages' || !value) continue;
            if (phoneNumberId && value.metadata?.phone_number_id && value.metadata.phone_number_id !== phoneNumberId) continue;

            const names = new Map<string, string>();
            for (const c of value.contacts ?? []) {
                if (c?.wa_id && c?.profile?.name) names.set(String(c.wa_id), String(c.profile.name));
            }

            for (const m of value.messages ?? []) {
                if (!m?.id || !m?.from) continue;
                const from = normalisePhone(m.from);
                let text: string | null = null;
                if (m.type === 'text') text = m.text?.body ?? null;
                else if (m.type === 'button') text = m.button?.text ?? null;
                else if (m.type === 'interactive') {
                    text = m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? null;
                }
                out.push({
                    id: String(m.id),
                    from,
                    profileName: names.get(from) ?? null,
                    type: String(m.type ?? 'unknown'),
                    text,
                    timestamp: Number(m.timestamp) || 0,
                });
            }
        }
    }
    return out;
}

/**
 * Cut a reply to WhatsApp's limit on a line or word boundary, so a long roster
 * does not end mid-name.
 */
export function clampText(body: string, max = MAX_TEXT_LENGTH): string {
    if (body.length <= max) return body;
    const suffix = '\n…';
    const room = max - suffix.length;
    const cut = body.lastIndexOf('\n', room);
    const at = cut > room * 0.6 ? cut : body.lastIndexOf(' ', room);
    return body.slice(0, at > 0 ? at : room).trimEnd() + suffix;
}

export interface SendResult {
    ok: boolean;
    messageId?: string;
    error?: string;
}

/**
 * Send a plain text message. Only valid inside the 24-hour window that opens
 * when the person messages the bot — which is every reply this bot sends.
 * Never throws: a failed send is logged by the caller, not retried.
 */
export async function sendText(to: string, body: string): Promise<SendResult> {
    const token = process.env.WHATSAPP_ACCESS_TOKEN;
    const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
    if (!token || !phoneNumberId) return { ok: false, error: 'WhatsApp is not configured' };

    try {
        const res = await fetch(graphUrl(`${phoneNumberId}/messages`, token), {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                messaging_product: 'whatsapp',
                recipient_type: 'individual',
                to: normalisePhone(to),
                type: 'text',
                text: { body: clampText(body), preview_url: false },
            }),
            signal: AbortSignal.timeout(15_000),
        });
        const json: any = await res.json().catch(() => null);
        if (!res.ok) {
            const error = json?.error?.message || `HTTP ${res.status}`;
            console.error('[whatsapp] send failed:', res.status, error);
            return { ok: false, error };
        }
        return { ok: true, messageId: json?.messages?.[0]?.id };
    } catch (err: any) {
        console.error('[whatsapp] send failed:', err?.message ?? err);
        return { ok: false, error: err?.message ?? 'send failed' };
    }
}

/** Blue ticks and the "typing…" bubble while the assistant thinks. Best-effort. */
export async function markReadWithTyping(messageId: string): Promise<void> {
    const token = process.env.WHATSAPP_ACCESS_TOKEN;
    const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
    if (!token || !phoneNumberId) return;
    try {
        await fetch(graphUrl(`${phoneNumberId}/messages`, token), {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                messaging_product: 'whatsapp',
                status: 'read',
                message_id: messageId,
                typing_indicator: { type: 'text' },
            }),
            signal: AbortSignal.timeout(5_000),
        });
    } catch {
        // Cosmetic only.
    }
}

let cachedDisplayNumber: string | null = null;

/**
 * The bot's own number in international digits, for the wa.me link on the
 * Profile page. WHATSAPP_DISPLAY_NUMBER wins; otherwise asked of the Graph API
 * once per process.
 */
export async function botDisplayNumber(): Promise<string | null> {
    const fromEnv = normalisePhone(process.env.WHATSAPP_DISPLAY_NUMBER);
    if (fromEnv) return fromEnv;
    if (cachedDisplayNumber) return cachedDisplayNumber;

    const token = process.env.WHATSAPP_ACCESS_TOKEN;
    const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
    if (!token || !phoneNumberId) return null;
    try {
        const res = await fetch(graphUrl(`${phoneNumberId}?fields=display_phone_number`, token), {
            headers: { Authorization: `Bearer ${token}` },
            signal: AbortSignal.timeout(5_000),
        });
        const json: any = await res.json().catch(() => null);
        const digits = normalisePhone(json?.display_phone_number);
        if (digits) cachedDisplayNumber = digits;
        return digits || null;
    } catch {
        return null;
    }
}
