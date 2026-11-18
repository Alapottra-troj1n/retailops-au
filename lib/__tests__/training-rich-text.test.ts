import { describe, it, expect } from 'vitest';
import { htmlToPlainLines, isRichText, looksLikeList, plainToHtml, richTextIsEmpty } from '@/lib/training-rich-text';
import { sanitizeTrainingHtml } from '@/lib/training-html';
import { validateItemInput } from '@/lib/training-engine';
import { checklistLines } from '@/lib/training-rules';

describe('rich text helpers', () => {
    it('tells editor HTML from older plain text', () => {
        expect(isRichText('<p>Open the till</p>')).toBe(true);
        expect(isRichText('<ul><li><p>a</p></li></ul>')).toBe(true);
        expect(isRichText('1. Open the till\n2. Count')).toBe(false);
        expect(isRichText('Use <b> tags')).toBe(false);
        expect(isRichText(null)).toBe(false);
    });

    it('turns plain bullets and numbers into lists, escaping text', () => {
        expect(plainToHtml('Intro\n- one\n• two 🍕\n1. first\n2. second')).toBe(
            '<p>Intro</p><ul><li><p>one</p></li><li><p>two 🍕</p></li></ul><ol><li><p>first</p></li><li><p>second</p></li></ol>'
        );
        expect(plainToHtml('a <script> & b')).toBe('<p>a &lt;script&gt; &amp; b</p>');
        expect(looksLikeList('- a\n- b')).toBe(true);
        expect(looksLikeList('just a line')).toBe(false);
    });

    it('flattens HTML to checklist lines', () => {
        const html = '<h2>Close</h2><ul><li><p>Count the till</p></li><li><p>Lock &amp; leave</p></li></ul>';
        expect(htmlToPlainLines(html)).toBe('Close\nCount the till\nLock & leave');
        expect(checklistLines(htmlToPlainLines(html))).toHaveLength(3);
    });

    it('treats an untouched editor as empty, but not an image on its own', () => {
        expect(richTextIsEmpty('<p></p>')).toBe(true);
        expect(richTextIsEmpty('')).toBe(true);
        expect(richTextIsEmpty('<p><img src="https://x.supabase.co/a.png"></p>')).toBe(false);
        expect(richTextIsEmpty('<p>hi</p>')).toBe(false);
    });
});

describe('sanitizeTrainingHtml', () => {
    it('keeps formatting, lists, links and https images, including a ChatGPT-style paste', () => {
        const chatgpt = '<h3>Steps ✅</h3><ul><li><p><strong>Open</strong> the POS</p></li></ul><p><a href="https://example.com">guide</a></p><img src="https://cdn.example.com/a.png" alt="till">';
        const out = sanitizeTrainingHtml(chatgpt);
        expect(out).toContain('<h3>Steps ✅</h3>');
        expect(out).toContain('<ul><li><p><strong>Open</strong> the POS</p></li></ul>');
        expect(out).toContain('<a href="https://example.com" target="_blank" rel="noopener noreferrer nofollow">guide</a>');
        expect(out).toContain('<img src="https://cdn.example.com/a.png" alt="till" />');
    });

    it('drops scripts, handlers, styles, iframes and unsafe URLs', () => {
        const evil =
            '<p onclick="steal()" style="color:red">hi</p><script>alert(1)</script><iframe src="https://x"></iframe>' +
            '<a href="javascript:alert(1)">x</a><img src="data:image/png;base64,AAAA"><img src="http://plain.example/a.png">';
        const out = sanitizeTrainingHtml(evil);
        expect(out).not.toMatch(/script|onclick|style=|iframe|javascript:|data:|http:\/\//);
        expect(out).toContain('<p>hi</p>');
    });

    it('turns a pasted h1 into h2 under the item title', () => {
        expect(sanitizeTrainingHtml('<h1>Big</h1>')).toBe('<h2>Big</h2>');
    });
});

describe('validateItemInput (server)', () => {
    const base = { title: 'Close the store', source: 'internal_app' };

    it('cleans guide HTML before it is saved and allows long guides', () => {
        const long = '<p>' + 'word '.repeat(4000) + '</p><script>x</script>';
        const r = validateItemInput({ ...base, content_type: 'quick_guide', steps: long });
        expect(r.ok).toBe(true);
        if (r.ok) {
            expect(r.value.steps!.length).toBeGreaterThan(5000);
            expect(r.value.steps).not.toContain('<script');
        }
    });

    it('an empty editor does not count as a written guide', () => {
        expect(validateItemInput({ ...base, content_type: 'quick_guide', steps: '<p></p>' })).toMatchObject({ ok: false });
        expect(validateItemInput({ ...base, content_type: 'quick_guide', steps: '<script>x</script><p></p>' })).toMatchObject({ ok: false });
    });

    it('stores a checklist as plain lines even if HTML is sent', () => {
        const r = validateItemInput({ ...base, content_type: 'checklist', steps: '<ul><li><p>Count till</p></li><li><p>Lock door</p></li></ul>' });
        expect(r.ok && r.value.steps).toBe('Count till\nLock door');
    });

    it('cleans markup that does not start like the editor, and keeps it displayable', () => {
        const r = validateItemInput({ ...base, content_type: 'quick_guide', steps: 'Hello <b>team</b><script>x</script>' });
        expect(r.ok && r.value.steps).toBe('<div>Hello <strong>team</strong></div>');
        expect(r.ok && isRichText(r.value.steps)).toBe(true);
    });

    it('leaves older plain-text notes as they are', () => {
        const r = validateItemInput({ ...base, content_type: 'quick_guide', steps: '1. Open\n2. Count' });
        expect(r.ok && r.value.steps).toBe('1. Open\n2. Count');
    });
});
