import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

/**
 * Tests for the docket photo path.
 *
 * Two claims carry the whole feature and are pinned here:
 *
 *   1. RECONCILIATION OUTRANKS CONFIDENCE. A field the docket's own arithmetic
 *      implicates is downgraded however sure the model claimed to be. If this
 *      ever stops holding, the review form goes green on misread figures and
 *      the photo path becomes worse than typing.
 *
 *   2. A REJECTED FILE NEVER BILLS. Type and size are validated before the
 *      provider client is constructed. The test asserts the extractor was never
 *      reached, because "we validated first" is otherwise invisible.
 *
 * Plus: every provider failure must degrade to a blank form, never a 500 — the
 * owner can always key the shift in by hand, and a vendor outage must not block
 * that.
 */

type AuthUser = { user_id: string; role: string; business_id: string };

let authUser: AuthUser | null;

const { extractorCalls } = vi.hoisted(() => ({ extractorCalls: [] as unknown[] }));
const { uploadCalls } = vi.hoisted(() => ({ uploadCalls: [] as unknown[] }));
const { extractorImpl } = vi.hoisted(() => ({ extractorImpl: { current: null as null | (() => any) } }));

vi.mock('@/lib/auth', () => ({
    requireRole: async (...roles: string[]) =>
        authUser && roles.includes(authUser.role) ? authUser : null,
    getAuthUser: async () => authUser,
    getBusinessTimezone: async () => 'Australia/Sydney',
}));

vi.mock('@/lib/rate-limit', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/rate-limit')>()),
    enforceRateLimitAsync: async () => null,
}));

vi.mock('@/lib/storage', () => ({
    uploadPrivateBuffer: async (bucket: string, buffer: Buffer, contentType: string, folder: string) => {
        uploadCalls.push({ bucket, size: buffer.length, contentType, folder });
        return { bucket, path: `${folder}/123-abc.jpg` };
    },
    createSignedUrl: async () => 'https://signed.example/docket.jpg',
}));

// The extractor is mocked at the module boundary so the billing-guard test can
// assert it was never constructed, not merely never awaited.
vi.mock('@/lib/receipt-extract', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/lib/receipt-extract')>();
    return {
        ...actual,
        getReceiptExtractor: () => {
            extractorCalls.push('constructed');
            return {
                extract: async (input: unknown) => {
                    extractorCalls.push(input);
                    return extractorImpl.current ? extractorImpl.current() : actual.normaliseExtraction({}, 'stub', null, null);
                },
            };
        },
    };
});

import { POST as EXTRACT } from '@/app/api/sales/dockets/extract/route';
import { GET as PREVIEW } from '@/app/api/sales/dockets/preview/route';
import {
    applyReconcileTrust,
    normaliseExtraction,
    unreadable,
    MAX_IMAGE_BYTES,
} from '@/lib/receipt-extract';

const OWNER: AuthUser = { user_id: 'u-owner', role: 'owner', business_id: 'biz-1' };
const MANAGER: AuthUser = { user_id: 'u-mgr', role: 'manager', business_id: 'biz-1' };

/** The real docket, as a vision model would return it. */
const READING = {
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
};

/** A fake multipart upload. */
function fileRequest(
    { type = 'image/jpeg', size = 1024, name = 'docket.jpg' } = {},
): NextRequest {
    const file = {
        type,
        size,
        name,
        arrayBuffer: async () => new ArrayBuffer(size),
    };

    return {
        headers: { get: () => null },
        formData: async () => ({ get: (key: string) => (key === 'file' ? file : null) }),
    } as unknown as NextRequest;
}

async function extract(request: NextRequest) {
    const res = await EXTRACT(request);
    return { status: res.status, body: await res.json() };
}

beforeEach(() => {
    authUser = OWNER;
    extractorCalls.length = 0;
    uploadCalls.length = 0;
    extractorImpl.current = null;
});

describe('normaliseExtraction — a clean reading', () => {
    it('accepts the real docket and reports it as ok', () => {
        const result = normaliseExtraction(READING, 'test', 'model-x', null);

        expect(result.status).toBe('ok');
        expect(result.suspectFields).toEqual([]);
        expect(result.fields.nett_sales.value).toBe(405.95);
        expect(result.fields.operator_label.value).toBe('Clerk 2');
    });

    it('keeps high confidence on figures that reconcile', () => {
        const result = normaliseExtraction(READING, 'test', 'model-x', null);
        expect(result.fields.cash_sales.confidence).toBeCloseTo(0.98);
    });

    it('parses a currency-formatted string into a number', () => {
        const result = normaliseExtraction(
            { ...READING, cash_sales: { value: '$1,033.65', confidence: 0.9 } },
            'test', 'model-x', null,
        );
        expect(result.fields.cash_sales.value).toBe(1033.65);
    });
});

describe('reconciliation outranks model confidence', () => {
    it('downgrades a confident but arithmetically impossible figure', () => {
        // The model says 0.99 about a cash figure that breaks the tender split.
        // Confidence alone would wave it through; the docket's arithmetic must
        // not.
        const misread = { ...READING, cash_sales: { value: 3.65, confidence: 0.99 } };
        const result = normaliseExtraction(misread, 'test', 'model-x', null);

        expect(result.status).toBe('needs_review');
        expect(result.suspectFields).toContain('cash_sales');
        expect(result.fields.cash_sales.confidence).toBeLessThanOrEqual(0.4);
    });

    it('leaves uninvolved fields at their reported confidence', () => {
        const misread = { ...READING, cash_sales: { value: 3.65, confidence: 0.99 } };
        const result = normaliseExtraction(misread, 'test', 'model-x', null);

        // The GST block still balances, so its confidence is untouched.
        expect(result.fields.gst_ex_sales.confidence).toBeCloseTo(0.94);
    });

    it('caps every field a failed check implicates, not just one', () => {
        const short = { ...READING, cash_in_drawer: { value: 311.0, confidence: 0.99 } };
        const { fields, suspectFields } = applyReconcileTrust(
            Object.fromEntries(
                Object.entries(short).map(([k, v]) => [k, { value: v.value, confidence: v.confidence }]),
            ),
        );

        expect(suspectFields).toContain('cash_in_drawer');
        expect(suspectFields).toContain('opening_float');
        expect(fields.cash_in_drawer.confidence).toBeLessThanOrEqual(0.4);
        expect(fields.opening_float.confidence).toBeLessThanOrEqual(0.4);
    });
});

describe('normaliseExtraction — unreadable images', () => {
    it('rejects a reading with almost no figures', () => {
        const result = normaliseExtraction(
            { gross_sales: { value: 10, confidence: 0.9 } },
            'test', 'model-x', null,
        );

        expect(result.status).toBe('unreadable');
        expect(result.warnings[0]).toMatch(/shift docket/i);
    });

    it('rejects a reading the model itself had little faith in', () => {
        const faint = Object.fromEntries(
            Object.entries(READING).map(([k, v]) => [k, { ...v, confidence: 0.2 }]),
        );
        const result = normaliseExtraction(faint, 'test', 'model-x', null);

        expect(result.status).toBe('unreadable');
    });

    it('survives a completely empty payload without throwing', () => {
        const result = normaliseExtraction({}, 'test', 'model-x', null);
        expect(result.status).toBe('unreadable');
        expect(result.fields.gross_sales.value).toBeNull();
    });

    it('builds a fully-null field set for a provider failure', () => {
        const result = unreadable('anthropic', 'model-x', 'service down');

        expect(result.status).toBe('unreadable');
        expect(result.fields.nett_sales.value).toBeNull();
        expect(result.fields.nett_sales.confidence).toBe(0);
        expect(result.warnings).toEqual(['service down']);
    });
});

describe('POST /api/sales/dockets/extract — access', () => {
    it('refuses an unauthenticated caller', async () => {
        authUser = null;
        expect((await extract(fileRequest())).status).toBe(401);
    });

    it('refuses a manager — only the owner uploads dockets', async () => {
        authUser = MANAGER;
        const res = await extract(fileRequest());

        expect(res.status).toBe(401);
        expect(extractorCalls).toHaveLength(0);
    });
});

describe('POST /api/sales/dockets/extract — the billing guard', () => {
    it('rejects HEIC without ever reaching the extractor', async () => {
        const res = await extract(fileRequest({ type: 'image/heic', name: 'IMG_0001.HEIC' }));

        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/HEIC/i);
        // The point of the test: no upload, no model call, no cost.
        expect(extractorCalls).toHaveLength(0);
        expect(uploadCalls).toHaveLength(0);
    });

    it('rejects an oversized image without ever reaching the extractor', async () => {
        const res = await extract(fileRequest({ size: MAX_IMAGE_BYTES + 1 }));

        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/5MB/);
        expect(extractorCalls).toHaveLength(0);
        expect(uploadCalls).toHaveLength(0);
    });

    it('rejects a PDF without ever reaching the extractor', async () => {
        const res = await extract(fileRequest({ type: 'application/pdf', name: 'docket.pdf' }));

        expect(res.status).toBe(400);
        expect(extractorCalls).toHaveLength(0);
    });

    it('rejects an empty file', async () => {
        const res = await extract(fileRequest({ size: 0 }));
        expect(res.status).toBe(400);
        expect(extractorCalls).toHaveLength(0);
    });

    it('rejects a request with no file at all', async () => {
        const request = {
            headers: { get: () => null },
            formData: async () => ({ get: () => null }),
        } as unknown as NextRequest;

        const res = await extract(request);
        expect(res.status).toBe(400);
        expect(extractorCalls).toHaveLength(0);
    });
});

describe('POST /api/sales/dockets/extract — a good upload', () => {
    beforeEach(() => {
        extractorImpl.current = () => normaliseExtraction(READING, 'test', 'model-x', null);
    });

    it('stores the image under the caller business and returns the draft', async () => {
        const res = await extract(fileRequest());

        expect(res.status).toBe(200);
        expect(res.body.data.status).toBe('ok');
        expect(res.body.data.image_bucket).toBe('sales-dockets');
        expect(res.body.data.image_path).toBe('biz-1/123-abc.jpg');
        expect(uploadCalls[0]).toMatchObject({ bucket: 'sales-dockets', folder: 'biz-1' });
    });

    it('passes the business timezone to the extractor', async () => {
        await extract(fileRequest());
        expect(extractorCalls[1]).toMatchObject({ timezone: 'Australia/Sydney' });
    });

    it('never writes a shift row — extraction returns a draft only', async () => {
        const res = await extract(fileRequest());

        // No shift id anywhere in the response: saving is a separate, confirmed
        // call to POST /api/sales/shifts.
        expect(res.body.data.shift_sale_id).toBeUndefined();
        expect(JSON.stringify(res.body)).not.toMatch(/shift_sale_id/);
    });

    it('keeps the stored image even when the docket cannot be read', async () => {
        // An unreadable photo is still worth attaching: the owner keys the
        // shift in with the docket on screen beside them.
        extractorImpl.current = () => unreadable('test', 'model-x', 'too blurry');

        const res = await extract(fileRequest());

        expect(res.status).toBe(200);
        expect(res.body.data.status).toBe('unreadable');
        expect(res.body.data.image_path).toBe('biz-1/123-abc.jpg');
        expect(uploadCalls).toHaveLength(1);
    });

    it('returns 200 rather than an error for an unreadable docket', async () => {
        // A failed reading is a normal outcome the UI handles by falling back
        // to a blank form, not an exception.
        extractorImpl.current = () => unreadable('test', 'model-x', 'service down');

        const res = await extract(fileRequest());

        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.message).toMatch(/by hand/i);
    });
});

describe('GET /api/sales/dockets/preview — tenancy', () => {
    const previewRequest = (bucket: string, path: string) =>
        ({ url: `https://app.test/api/sales/dockets/preview?bucket=${bucket}&path=${encodeURIComponent(path)}` }) as unknown as NextRequest;

    it('signs a path belonging to the caller business', async () => {
        const res = await PREVIEW(previewRequest('sales-dockets', 'biz-1/123-abc.jpg'));
        expect(res.status).toBe(302);
    });

    it('refuses a path belonging to another business', async () => {
        // The path is caller-supplied. Without the prefix check, an owner could
        // read another store's takings by guessing.
        const res = await PREVIEW(previewRequest('sales-dockets', 'biz-2/123-abc.jpg'));
        expect(res.status).toBe(404);
    });

    it('refuses a traversal attempt', async () => {
        const res = await PREVIEW(previewRequest('sales-dockets', 'biz-1/../biz-2/123-abc.jpg'));
        expect(res.status).toBe(404);
    });

    it('refuses a bucket that is not a docket store', async () => {
        const res = await PREVIEW(previewRequest('avatars', 'biz-1/123-abc.jpg'));
        expect(res.status).toBe(400);
    });

    it('refuses a manager', async () => {
        authUser = MANAGER;
        const res = await PREVIEW(previewRequest('sales-dockets', 'biz-1/123-abc.jpg'));
        expect(res.status).toBe(401);
    });
});
