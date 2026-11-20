import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

/*
 * Photos on announcements (2026-11-20, migration 066): the rules for the
 * photo list sent with an announcement, and the upload route.
 */

let caller: Record<string, unknown> | null = null;
vi.mock('@/lib/auth', () => ({ requireRole: async () => caller }));

const uploads: Array<{ bucket: string; type: string; folder: string }> = [];
let uploadFails: Error | null = null;
vi.mock('@/lib/storage', () => ({
    uploadPrivateBuffer: async (bucket: string, _buf: Buffer, type: string, folder: string) => {
        if (uploadFails) throw uploadFails;
        uploads.push({ bucket, type, folder });
        return { bucket, path: `${folder}/new.jpg` };
    },
    createSignedUrl: async (_b: string, path: string) => `https://signed/${path}`,
    deleteFile: async () => undefined,
}));

import { validatePhotoPaths, samePhotos, PHOTO_MAX } from '@/lib/staff-messages-rules';
import { POST as upload } from '@/app/api/messages/photos/route';

const form = (file: File | null) => ({
    formData: async () => { const f = new FormData(); if (file) f.append('file', file); return f; },
}) as unknown as NextRequest;
const photo = (type = 'image/jpeg', bytes = 1000) => new File([new Uint8Array(bytes)], 'p.jpg', { type });

beforeEach(() => { caller = { user_id: 'o', business_id: 'biz-1', role: 'owner' }; uploads.length = 0; uploadFails = null; });

describe('validatePhotoPaths', () => {
    it('left out means "keep the photos as they are"', () => {
        expect(validatePhotoPaths(undefined, 'biz-1')).toEqual({ ok: true, value: undefined });
    });
    it('an empty list removes them all', () => {
        expect(validatePhotoPaths([], 'biz-1')).toEqual({ ok: true, value: [] });
    });
    it('accepts this business’s photos, in order', () => {
        expect(validatePhotoPaths(['biz-1/b.jpg', 'biz-1/a.jpg'], 'biz-1')).toEqual({ ok: true, value: ['biz-1/b.jpg', 'biz-1/a.jpg'] });
    });
    it(`refuses more than ${PHOTO_MAX}`, () => {
        const many = Array.from({ length: PHOTO_MAX + 1 }, (_, i) => `biz-1/${i}.jpg`);
        expect(validatePhotoPaths(many, 'biz-1').ok).toBe(false);
    });
    it('refuses another business’s file, a path escape, and duplicates or junk', () => {
        expect(validatePhotoPaths(['biz-2/a.jpg'], 'biz-1').ok).toBe(false);
        expect(validatePhotoPaths(['biz-1/../biz-2/a.jpg'], 'biz-1').ok).toBe(false);
        expect(validatePhotoPaths(['biz-1/a.jpg', 'biz-1/a.jpg'], 'biz-1').ok).toBe(false);
        expect(validatePhotoPaths(['biz-1/a.jpg', 7], 'biz-1').ok).toBe(false);
        expect(validatePhotoPaths('biz-1/a.jpg', 'biz-1').ok).toBe(false);
    });
    it('samePhotos compares order too', () => {
        expect(samePhotos(['a', 'b'], ['a', 'b'])).toBe(true);
        expect(samePhotos(['a', 'b'], ['b', 'a'])).toBe(false);
    });
});

describe('POST /api/messages/photos', () => {
    it('stores a photo privately under the business and returns its path and a preview', async () => {
        const res = await upload(form(photo()));
        const body = await res.json();
        expect(res.status).toBe(201);
        expect(uploads).toEqual([{ bucket: 'announcement-photos', type: 'image/jpeg', folder: 'biz-1' }]);
        expect(body.data).toEqual({ path: 'biz-1/new.jpg', url: 'https://signed/biz-1/new.jpg' });
    });
    it('refuses someone who cannot send announcements', async () => {
        caller = null;
        expect((await upload(form(photo()))).status).toBe(401);
        expect(uploads).toHaveLength(0);
    });
    it('refuses a non-image, a too-large file, and no file', async () => {
        expect((await upload(form(photo('application/pdf')))).status).toBe(400);
        expect((await upload(form(photo('image/png', 10 * 1024 * 1024 + 1)))).status).toBe(400);
        expect((await upload(form(null))).status).toBe(400);
        expect(uploads).toHaveLength(0);
    });
    it('says migration 066 is needed when the bucket does not exist yet', async () => {
        uploadFails = new Error('Upload failed: Bucket not found');
        const res = await upload(form(photo()));
        expect(res.status).toBe(409);
        expect((await res.json()).error ?? '').toMatch(/066/);
    });
});
