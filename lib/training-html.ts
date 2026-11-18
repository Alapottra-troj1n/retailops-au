import sanitizeHtml from 'sanitize-html';

/**
 * Server-side cleaning of training notes HTML (see lib/training-rich-text.ts).
 *
 * Runs on every save, before the database, so a direct API call cannot store
 * anything the editor would not produce. Allowed: paragraphs, headings, bold,
 * italic, underline, strike, lists, quotes, code, rules, links (http, https,
 * mailto, tel; opened in a new tab) and https images. Everything else —
 * scripts, styles, event handlers, iframes, forms, data: URLs — is dropped.
 *
 * Server-only: sanitize-html is not imported by any client component.
 */
export function sanitizeTrainingHtml(html: string): string {
    return sanitizeHtml(html, {
        allowedTags: [
            'p', 'br', 'h1', 'h2', 'h3', 'h4', 'strong', 'b', 'em', 'i', 'u', 's', 'del', 'mark',
            'ul', 'ol', 'li', 'blockquote', 'code', 'pre', 'hr', 'a', 'img', 'div',
        ],
        allowedAttributes: {
            a: ['href', 'target', 'rel'],
            img: ['src', 'alt', 'title', 'width', 'height'],
            ol: ['start'],
        },
        allowedSchemes: ['http', 'https', 'mailto', 'tel'],
        allowedSchemesByTag: { img: ['https'] },
        allowProtocolRelative: false,
        transformTags: {
            a: sanitizeHtml.simpleTransform('a', { target: '_blank', rel: 'noopener noreferrer nofollow' }),
            // Headings from a pasted page (h1) sit under the item's own title.
            h1: 'h2',
            b: 'strong',
            i: 'em',
        },
        // An image with no usable src is dropped rather than left as a broken box.
        exclusiveFilter: (frame) => frame.tag === 'img' && !frame.attribs.src,
    }).trim();
}
