import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

/*
 * 2026-11-07: adding a second photo re-sent the first one to the AI ("Reading
 * 2 photos"), paying for a photo already read. Only the new photos are read
 * now; kept photos are checked and returned in order, never downloaded or sent.
 */

const { extractCalls, downloads, uploads } = vi.hoisted(() => ({
    extractCalls: [] as any[],
    downloads: [] as string[],
    uploads: [] as string[],
}));

vi.mock('@/lib/auth', () => ({ getBusinessTimezone: async () => 'Australia/Sydney', getAuthUser: async () => ({ user_id: 'u1', business_id: 'biz-1', role: 'employee' }) }));
vi.mock('@/lib/permissions', () => ({
    requireAnyPermission: async () => ({ user_id: 'u1', business_id: 'biz-1', role: 'employee' }),
}));
vi.mock('@/lib/rate-limit', () => ({ enforceRateLimitAsync: async () => null, DOCKET_EXTRACT_RULE: {} }));
vi.mock('@/lib/storage', () => ({
    downloadPrivateFile: async (_b: string, path: string) => { downloads.push(path); return { buffer: Buffer.from('x'), contentType: 'image/jpeg' }; },
    uploadPrivateBuffer: async () => { const path = `biz-1/sales-task/new-${uploads.length + 1}.jpg`; uploads.push(path); return { path }; },
}));
vi.mock('@/lib/sales-entry-server', () => ({
    loadSalesTaskContext: async () => ({ canWrite: true, readOnlyReason: null, rows: [] }),
    canDecideSales: () => false,
}));
vi.mock('@/lib/receipt-extract', async (orig) => ({
    ...(await orig<typeof import('@/lib/receipt-extract')>()),
    getReceiptExtractor: () => ({
        extract: async (input: any) => {
            extractCalls.push(input);
            return { status: 'ok', warnings: [], fields: {}, clerks: [] };
        },
    }),
}));

import { POST } from '@/app/api/shift/[id]/checklist/[itemId]/sales/extract/route';

const jpeg = (name: string) => new File([new Uint8Array([1, 2, 3])], name, { type: 'image/jpeg' });

function request(keep: string[], files: File[]) {
    const fd = new FormData();
    keep.forEach((k) => fd.append('keep_paths', k));
    files.forEach((f) => fd.append('file', f));
    return { formData: async () => fd } as unknown as NextRequest;
}

const params = { params: Promise.resolve({ id: 'shift-1', itemId: 'item-1' }) };

describe('POST …/sales/extract reads only new photos', () => {
    beforeEach(() => {
        extractCalls.length = 0;
        downloads.length = 0;
        uploads.length = 0;
    });

    it('sends the one new photo to the AI, not the photo already read', async () => {
        const res = await POST(request(['biz-1/sales-task/first.jpg'], [jpeg('second.jpg')]), params);
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(extractCalls).toHaveLength(1);
        expect(extractCalls[0].moreImages ?? []).toHaveLength(0);
        expect(downloads).toEqual([]);
        // Kept first, then the new one, so the strip keeps its order.
        expect(body.data.image_paths).toEqual(['biz-1/sales-task/first.jpg', 'biz-1/sales-task/new-1.jpg']);
        expect(body.data.read_count).toBe(1);
    });

    it('reads several new photos together in one call', async () => {
        await POST(request([], [jpeg('a.jpg'), jpeg('b.jpg')]), params);
        expect(extractCalls).toHaveLength(1);
        expect(extractCalls[0].moreImages).toHaveLength(1);
    });

    it('refuses a request with no new photo: nothing to read', async () => {
        const res = await POST(request(['biz-1/sales-task/first.jpg'], []), params);
        expect(res.status).toBe(400);
        expect(extractCalls).toHaveLength(0);
    });

    it('refuses a kept photo from another business', async () => {
        const res = await POST(request(['other-biz/sales-task/x.jpg'], [jpeg('b.jpg')]), params);
        expect(res.status).toBe(400);
        expect(extractCalls).toHaveLength(0);
    });
});
