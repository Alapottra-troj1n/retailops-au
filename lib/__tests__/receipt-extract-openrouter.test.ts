/**
 * The OpenRouter provider in lib/receipt-extract.ts, with fetch mocked.
 *
 * Proves the provider is selected by OPENROUTER_API_KEY, sends the Sonnet model
 * and a forced function call, and turns the function-call arguments into the
 * same DocketExtraction the Anthropic path produces — including the separate
 * safe-drop slip value.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getReceiptExtractor, OPENROUTER_DEFAULT_MODEL, OPENROUTER_FALLBACK_MODEL } from '@/lib/receipt-extract';

const leaf = (value: unknown) => ({ value, confidence: 0.95 });

const ARGS = {
    trading_date: leaf('2026-08-23'), register_number: leaf('Lane #02'), shift_number: leaf(1871),
    shift_identifier: leaf('001000C6A2E80DE0'), receipt_number: leaf('00087390'), operator_label: leaf('Clerk 2'),
    shift_start: leaf(null), shift_end: leaf(null),
    gross_sales: leaf(405.94), rounding: leaf(0.01), nett_sales: leaf(405.95),
    cash_count: leaf(3), cash_sales: leaf(33.65), eftpos_count: leaf(20), eftpos_sales: leaf(372.3),
    opening_float: leaf(350), safe_drop_count: leaf(1), safe_drop_total: leaf(32.65), cash_in_drawer: leaf(351),
    eftpos_in_drawer: leaf(372.3), gst_ex_sales: leaf(118.35), gst_inc_sales: leaf(287.6), gst_collected: leaf(26.16),
    error_correct_count: leaf(1), error_correct_total: leaf(4), cancel_count: leaf(3), cancel_total: leaf(23.79),
    no_sale_count: leaf(1), safe_drop_slip_total: leaf(32.65),
};

const INPUT = { image: Buffer.from('fake'), mediaType: 'image/jpeg' as const, timezone: 'Australia/Melbourne' };

describe('OpenRouter receipt extractor', () => {
    const env = { ...process.env };
    let fetchMock: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        delete process.env.RECEIPT_EXTRACT_PROVIDER;
        delete process.env.ANTHROPIC_API_KEY;
        delete process.env.OPENROUTER_MODEL;
        delete process.env.OPEN_ROUTER_API_KEY;
        delete process.env.OPENROUTER_FALLBACK_MODEL;
        process.env.OPENROUTER_API_KEY = 'test-key';
        fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);
    });

    afterEach(() => {
        process.env = { ...env };
        vi.unstubAllGlobals();
    });

    it('defaults to Claude Sonnet and offers the extraction function', async () => {
        fetchMock.mockImplementation(async () => new Response(JSON.stringify({
            model: OPENROUTER_DEFAULT_MODEL,
            choices: [{ message: { tool_calls: [{ function: { name: 'record_shift_report', arguments: JSON.stringify(ARGS) } }] } }],
            usage: { prompt_tokens: 1200, completion_tokens: 300 },
        }), { status: 200 }));

        const result = await getReceiptExtractor().extract(INPUT);

        const [, init] = fetchMock.mock.calls[0];
        const sent = JSON.parse(init.body);
        expect(sent.model).toBe('anthropic/claude-sonnet-5.5');
        // Sonnet 5.5 rejects a forced tool_choice (found by the live test).
        expect(sent.tool_choice).toBe('auto');
        expect(sent.tools[0].function.name).toBe('record_shift_report');
        expect(init.headers.Authorization).toBe('Bearer test-key');
        // Found by the live test: a non-ASCII header makes real fetch throw before sending.
        for (const value of Object.values(init.headers as Record<string, string>)) {
            expect([...value].every((ch) => ch.charCodeAt(0) <= 255)).toBe(true);
        }

        expect(result.provider).toBe('openrouter');
        expect(result.status).toBe('ok');
        expect(result.fields.cash_sales.value).toBe(33.65);
        expect(result.fields.safe_drop_total.value).toBe(32.65);
        expect(result.fields.safe_drop_slip_total.value).toBe(32.65);
        expect(result.usage).toEqual({ input_tokens: 1200, output_tokens: 300 });
        // Sonnet read it, so Opus is never called.
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('accepts the OPEN_ROUTER_API_KEY spelling this project uses', async () => {
        delete process.env.OPENROUTER_API_KEY;
        process.env.OPEN_ROUTER_API_KEY = 'alt-key';
        fetchMock.mockImplementation(async () => new Response(JSON.stringify({ choices: [{ message: {} }] }), { status: 200 }));
        const result = await getReceiptExtractor().extract(INPUT);
        expect(result.provider).toBe('openrouter');
        expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer alt-key');
    });

    it('honours OPENROUTER_MODEL', async () => {
        process.env.OPENROUTER_MODEL = 'anthropic/claude-sonnet-5';
        fetchMock.mockImplementation(async () => new Response(JSON.stringify({ choices: [{ message: {} }] }), { status: 200 }));
        await getReceiptExtractor().extract(INPUT);
        expect(JSON.parse(fetchMock.mock.calls[0][1].body).model).toBe('anthropic/claude-sonnet-5');
    });

    it('turns a 429 into an unreadable draft, not a throw', async () => {
        fetchMock.mockImplementation(async () => new Response('{}', { status: 429 }));
        const result = await getReceiptExtractor().extract(INPUT);
        expect(result.status).toBe('unreadable');
        expect(result.warnings[0]).toMatch(/busy/);
    });

    it('turns a bad key into an unreadable draft', async () => {
        fetchMock.mockImplementation(async () => new Response('{}', { status: 401 }));
        const result = await getReceiptExtractor().extract(INPUT);
        expect(result.status).toBe('unreadable');
        expect(result.warnings[0]).toMatch(/not configured/);
    });

    it('survives a network failure', async () => {
        fetchMock.mockRejectedValue(new Error('ECONNRESET'));
        const result = await getReceiptExtractor().extract(INPUT);
        expect(result.status).toBe('unreadable');
    });

    it('reports no figures when the model returns no function call', async () => {
        fetchMock.mockImplementation(async () => new Response(JSON.stringify({ choices: [{ message: { content: 'hi' } }] }), { status: 200 }));
        const result = await getReceiptExtractor().extract(INPUT);
        expect(result.status).toBe('unreadable');
        expect(result.warnings[0]).toMatch(/No shift figures/);
    });

    describe('no dearer retry that cannot help (2026-11-07)', () => {
        it('a busy service (429) is not retried on the backup model', async () => {
            fetchMock.mockImplementation(async () => new Response('{}', { status: 429 }));
            await getReceiptExtractor().extract(INPUT);
            expect(fetchMock).toHaveBeenCalledTimes(1);
        });

        it('a network failure or timeout is not retried on the backup model', async () => {
            fetchMock.mockRejectedValue(new Error('The operation was aborted due to timeout'));
            await getReceiptExtractor().extract(INPUT);
            expect(fetchMock).toHaveBeenCalledTimes(1);
        });

        it('a reply with no reading still goes to the backup model once', async () => {
            fetchMock.mockImplementation(async () => new Response(JSON.stringify({ choices: [{ message: { content: 'hi' } }] }), { status: 200 }));
            await getReceiptExtractor().extract(INPUT);
            expect(fetchMock).toHaveBeenCalledTimes(2);
            expect(JSON.parse(fetchMock.mock.calls[1][1].body).model).toBe(OPENROUTER_FALLBACK_MODEL);
        });
    });

    describe('Opus backup when Sonnet does not work', () => {
        const ok = (model: string) => new Response(JSON.stringify({
            model,
            choices: [{ message: { tool_calls: [{ function: { name: 'record_shift_report', arguments: JSON.stringify(ARGS) } }] } }],
        }), { status: 200 });

        it('retries the same photo with Opus 5.5 after a Sonnet provider error', async () => {
            fetchMock
                .mockImplementationOnce(async () => new Response(JSON.stringify({ error: { message: 'Provider returned error' } }), { status: 400 }))
                .mockImplementationOnce(async () => ok(OPENROUTER_FALLBACK_MODEL));

            const result = await getReceiptExtractor().extract(INPUT);

            expect(fetchMock).toHaveBeenCalledTimes(2);
            expect(JSON.parse(fetchMock.mock.calls[0][1].body).model).toBe('anthropic/claude-sonnet-5.5');
            expect(JSON.parse(fetchMock.mock.calls[1][1].body).model).toBe('anthropic/claude-opus-5.5');
            expect(result.status).toBe('ok');
            expect(result.model).toBe('anthropic/claude-opus-5.5');
            expect(result.fields.cash_sales.value).toBe(33.65);
        });

        it('retries with Opus when Sonnet answers without the figures', async () => {
            fetchMock
                .mockImplementationOnce(async () => new Response(JSON.stringify({ choices: [{ message: { content: 'hi' } }] }), { status: 200 }))
                .mockImplementationOnce(async () => ok(OPENROUTER_FALLBACK_MODEL));
            const result = await getReceiptExtractor().extract(INPUT);
            expect(result.status).toBe('ok');
            expect(result.model).toBe('anthropic/claude-opus-5.5');
        });

        it('does not retry when the key is the problem — Opus would fail the same way', async () => {
            fetchMock.mockImplementation(async () => new Response('{}', { status: 401 }));
            await getReceiptExtractor().extract(INPUT);
            expect(fetchMock).toHaveBeenCalledTimes(1);
        });

        it('does not retry when the account is out of credit', async () => {
            fetchMock.mockImplementation(async () => new Response('{}', { status: 402 }));
            await getReceiptExtractor().extract(INPUT);
            expect(fetchMock).toHaveBeenCalledTimes(1);
        });

        it('can be switched off with OPENROUTER_FALLBACK_MODEL=none', async () => {
            process.env.OPENROUTER_FALLBACK_MODEL = 'none';
            fetchMock.mockImplementation(async () => new Response('{}', { status: 500 }));
            const result = await getReceiptExtractor().extract(INPUT);
            expect(fetchMock).toHaveBeenCalledTimes(1);
            expect(result.status).toBe('unreadable');
        });

        it('reports unreadable when both models fail', async () => {
            fetchMock.mockImplementation(async () => new Response('{}', { status: 500 }));
            const result = await getReceiptExtractor().extract(INPUT);
            expect(fetchMock).toHaveBeenCalledTimes(2);
            expect(result.status).toBe('unreadable');
        });
    });

    it('sends every receipt photo in one call, with wording for several photos', async () => {
        fetchMock.mockImplementation(async () => new Response(JSON.stringify({
            choices: [{ message: { tool_calls: [{ function: { name: 'record_shift_report', arguments: JSON.stringify(ARGS) } }] } }],
        }), { status: 200 }));

        await getReceiptExtractor().extract({
            ...INPUT,
            moreImages: [{ image: Buffer.from('slip'), mediaType: 'image/png' }],
        });

        expect(fetchMock).toHaveBeenCalledTimes(1);
        const content = JSON.parse(fetchMock.mock.calls[0][1].body).messages[1].content;
        const images = content.filter((c: { type: string }) => c.type === 'image_url');
        expect(images).toHaveLength(2);
        expect(images[1].image_url.url.startsWith('data:image/png;base64,')).toBe(true);
        expect(content.at(-1).text).toMatch(/These 2 photos are of ONE shift/);
    });
});
