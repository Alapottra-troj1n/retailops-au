import { createHash, randomInt } from 'crypto';

/**
 * Linking a WhatsApp number to an account.
 *
 * WHY THE CODE GOES FROM THE PHONE TO THE BOT, NOT THE OTHER WAY
 *   The signed-in person asks for a code in the app, then SENDS "LINK <code>"
 *   from WhatsApp. That one inbound message proves both halves at once: the
 *   code proves the app account, and Meta's signed webhook proves the number.
 *   Sending a code out instead would need an approved authentication template
 *   for every link, and would not work on the free test number at all.
 *
 * The code is stored only as a hash, lives ten minutes, works once, and the
 * webhook rate-limits LINK attempts per number so six digits cannot be walked.
 */

export const LINK_CODE_TTL_MINUTES = 10;

/** A six-digit code, leading zeros kept. */
export function generateLinkCode(): string {
    return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

export function hashLinkCode(code: string): string {
    return createHash('sha256').update(`whatsapp-link:${code}`).digest('hex');
}

/**
 * "LINK 123456", "link 123 456", "Link: 123456" → "123456". Null when the
 * message is not a link request.
 */
export function parseLinkCommand(text: string | null | undefined): string | null {
    const m = String(text ?? '').trim().match(/^link\b[\s:#-]*([0-9][0-9\s-]{4,9}[0-9])\s*$/i);
    if (!m) return null;
    const digits = m[1].replace(/\D/g, '');
    return digits.length === 6 ? digits : null;
}

export type BotCommand = 'unlink' | 'help';

/** Keywords handled without the AI: cheap, instant and predictable. */
export function parseBotCommand(text: string | null | undefined): BotCommand | null {
    const t = String(text ?? '').trim().toLowerCase();
    if (t === 'unlink' || t === 'stop' || t === 'disconnect') return 'unlink';
    if (t === 'help' || t === 'menu' || t === '?') return 'help';
    return null;
}

/** The text a person sends to link, prefilled into the wa.me link. */
export function linkMessageFor(code: string): string {
    return `LINK ${code}`;
}

/** https://wa.me/<number>?text=LINK%20123456 — opens WhatsApp ready to send. */
export function waMeLink(botNumber: string | null, code: string): string | null {
    if (!botNumber) return null;
    return `https://wa.me/${botNumber}?text=${encodeURIComponent(linkMessageFor(code))}`;
}
