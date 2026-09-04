import { createAdminClient } from '@/lib/supabase/admin';

/**
 * Supabase Storage helper
 * Handles file uploads to Supabase Storage buckets
 * 
 * Buckets needed (create in Supabase Dashboard → Storage):
 * - "certificates"  (for RSA, food_safety, first_aid docs)
 * - "documents"     (for leave request medical certificates)
 * - "avatars"       (for profile photos)
 */

export type StorageBucket = 'certificates' | 'documents' | 'avatars' | 'checklist_proofs' | 'compliance-signature' | 'sales-dockets';

interface UploadResult {
    url: string;
    path: string;
}

/**
 * Upload a file to a Supabase Storage bucket.
 * Returns the public URL.
 */
export async function uploadFile(
    bucket: StorageBucket,
    file: File,
    folder: string // e.g. "EMP001" or "business_123"
): Promise<UploadResult> {
    const supabase = createAdminClient();

    // Generate unique filename
    const ext = file.name.split('.').pop() || 'bin';
    const fileName = `${folder}/${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;

    const { data, error } = await supabase.storage
        .from(bucket)
        .upload(fileName, file, {
            cacheControl: '3600',
            upsert: false,
        });

    if (error) {
        throw new Error(`Upload failed: ${error.message}`);
    }

    // Get public URL
    const { data: urlData } = supabase.storage
        .from(bucket)
        .getPublicUrl(data.path);

    return {
        url: urlData.publicUrl,
        path: data.path,
    };
}

/**
 * Upload a file from a Buffer/ArrayBuffer (for server-side API routes).
 */
export async function uploadBuffer(
    bucket: StorageBucket,
    buffer: Buffer,
    fileName: string,
    contentType: string,
    folder: string
): Promise<UploadResult> {
    const supabase = createAdminClient();

    const ext = fileName.split('.').pop() || 'bin';
    const storagePath = `${folder}/${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;

    const { data, error } = await supabase.storage
        .from(bucket)
        .upload(storagePath, buffer, {
            cacheControl: '3600',
            upsert: false,
            contentType,
        });

    if (error) {
        throw new Error(`Upload failed: ${error.message}`);
    }

    const { data: urlData } = supabase.storage
        .from(bucket)
        .getPublicUrl(data.path);

    return {
        url: urlData.publicUrl,
        path: data.path,
    };
}

/**
 * Delete a file from Supabase Storage
 */
export async function deleteFile(bucket: StorageBucket, path: string): Promise<void> {
    const supabase = createAdminClient();
    const { error } = await supabase.storage.from(bucket).remove([path]);
    if (error) {
        throw new Error(`Delete failed: ${error.message}`);
    }
}

/**
 * Upload to a PRIVATE bucket and return only the storage path.
 *
 * Deliberately returns no URL. `uploadFile` and `uploadBuffer` above both end
 * with `getPublicUrl()`, which on a private bucket produces a URL that 400s —
 * a broken image rather than a permissions error, which is a genuinely
 * confusing way to fail. Callers store the PATH and mint a short-lived signed
 * URL at read time via `createSignedUrl` below.
 *
 * `sales-dockets` is private because a docket photo carries a store's full
 * daily takings; behind a public URL the only protection would be that nobody
 * guessed the path.
 */
export async function uploadPrivateBuffer(
    bucket: StorageBucket,
    buffer: Buffer,
    contentType: string,
    folder: string
): Promise<{ bucket: StorageBucket; path: string }> {
    const supabase = createAdminClient();

    const ext = contentType === 'image/png' ? 'png' : contentType === 'image/webp' ? 'webp' : 'jpg';
    const storagePath = `${folder}/${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;

    const { data, error } = await supabase.storage
        .from(bucket)
        .upload(storagePath, buffer, {
            cacheControl: '3600',
            upsert: false,
            contentType,
        });

    if (error) {
        throw new Error(`Upload failed: ${error.message}`);
    }

    return { bucket, path: data.path };
}

/**
 * The object path inside `bucket` that a stored reference points at.
 *
 * Leave documents were stored as the bucket's PUBLIC URL
 * (`…/storage/v1/object/public/documents/<path>`), which ties every row to
 * the bucket staying public. Accepting the URL, a signed URL, or a bare path
 * lets the viewer mint a signed URL for any of them — so the bucket can be
 * made private without touching existing rows.
 *
 * Returns null for anything that does not point into this bucket, which is
 * how an arbitrary URL pasted into `document_url` is refused rather than
 * shown to a reviewer as if it were an uploaded file.
 */
export function storagePathFromReference(bucket: StorageBucket, reference: string): string | null {
    const value = reference.trim();
    if (!value) return null;

    if (/^https?:\/\//i.test(value)) {
        let url: URL;
        try {
            url = new URL(value);
        } catch {
            return null;
        }

        const base = process.env.NEXT_PUBLIC_SUPABASE_URL;
        if (base) {
            try {
                if (new URL(base).host !== url.host) return null;
            } catch {
                // An unparseable base URL should not make every document unviewable.
            }
        }

        const match = url.pathname.match(
            new RegExp(`/storage/v1/object/(?:public|sign|authenticated)/${bucket}/(.+)$`)
        );
        return match ? decodeURIComponent(match[1]) : null;
    }

    // A bare path. Refuse traversal and anything that names another bucket.
    if (value.includes('..') || value.startsWith('/')) return null;
    return value;
}

/**
 * Mint a short-lived URL for a private object.
 *
 * Short by default: the docket viewer re-requests one when it expires, and a
 * long-lived signed URL that leaks is indistinguishable from a public one.
 */
export async function createSignedUrl(
    bucket: StorageBucket,
    path: string,
    expiresInSeconds = 60
): Promise<string> {
    const supabase = createAdminClient();

    const { data, error } = await supabase.storage
        .from(bucket)
        .createSignedUrl(path, expiresInSeconds);

    if (error || !data?.signedUrl) {
        throw new Error(`Could not sign ${bucket}/${path}: ${error?.message ?? 'no URL returned'}`);
    }

    return data.signedUrl;
}
