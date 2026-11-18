/**
 * Training notes as rich text (2026-11-18).
 *
 * A training item's `steps` used to be plain text only. Guides and notes are
 * now written in a rich-text editor (headings, bold, lists, links, images),
 * and pasting from ChatGPT keeps its bullet lists, emoji and formatting.
 *
 * STORAGE
 *   `steps` holds HTML for guides and notes. Older items hold plain text, and
 *   a CHECKLIST keeps plain text on purpose: one line per tick box
 *   (checklistLines). `isRichText` tells them apart, so nothing is migrated.
 *
 * SAFETY
 *   HTML is cleaned on the server before it is saved (lib/training-html.ts,
 *   sanitizeTrainingHtml) to a short allow-list, so what reaches a staff
 *   member's screen can only be formatting, links and https images.
 *
 * These helpers are pure and safe to import on the client.
 */

/** Does this stored value hold HTML (from the editor) rather than plain text? */
export function isRichText(value: string | null | undefined): boolean {
    return !!value && /^\s*<(p|h[1-6]|ul|ol|li|div|blockquote|pre|img|hr|table|strong|em)[\s>/]/i.test(value);
}

export function escapeHtml(text: string): string {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const BULLET_RE = /^\s*(?:[-*•▪◦–]|•)\s+(.*)$/;
const NUMBER_RE = /^\s*\d+[.)]\s+(.*)$/;

/**
 * Plain text as editor HTML. Lines starting with "-", "*" or "•" become a
 * bulleted list and "1." lines a numbered list, so text copied without its
 * formatting (or an old plain-text note) still opens as real lists.
 */
export function plainToHtml(text: string | null | undefined): string {
    const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
    const out: string[] = [];
    let list: 'ul' | 'ol' | null = null;
    const close = () => {
        if (list) out.push(`</${list}>`);
        list = null;
    };
    for (const line of lines) {
        const bullet = BULLET_RE.exec(line);
        const number = bullet ? null : NUMBER_RE.exec(line);
        if (bullet || number) {
            const kind = bullet ? 'ul' : 'ol';
            if (list !== kind) {
                close();
                out.push(`<${kind}>`);
                list = kind;
            }
            out.push(`<li><p>${escapeHtml((bullet ?? number)![1].trim())}</p></li>`);
            continue;
        }
        close();
        if (line.trim()) out.push(`<p>${escapeHtml(line.trim())}</p>`);
    }
    close();
    return out.join('');
}

/** Does pasted plain text look like a list worth converting? */
export function looksLikeList(text: string): boolean {
    return text.split(/\r?\n/).filter((l) => BULLET_RE.test(l) || NUMBER_RE.test(l)).length >= 2;
}

/** Editor HTML as one line per paragraph or list item (for switching to a checklist). */
export function htmlToPlainLines(html: string | null | undefined): string {
    if (!isRichText(html)) return String(html ?? '');
    return String(html)
        .replace(/<\/(p|h[1-6]|li|blockquote|pre|div)>/gi, '\n')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&nbsp;/g, ' ')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&amp;/g, '&')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .join('\n');
}

/** True when the HTML has no words and no image (an untouched editor is "<p></p>"). */
export function richTextIsEmpty(html: string | null | undefined): boolean {
    if (!html) return true;
    if (/<img\b/i.test(html)) return false;
    return htmlToPlainLines(html).trim() === '';
}
