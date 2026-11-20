import type { SupabaseClient } from '@supabase/supabase-js';
import { createSignedUrl, deleteFile } from '@/lib/storage';

/*
 * Photos on announcements (2026-11-20, migration 066).
 *
 * The paths live in "StaffMessage".photo_paths; the files in the PRIVATE
 * announcement-photos bucket under <business_id>/. Whoever may open the
 * announcement gets a signed URL per photo, valid for an hour, which is long
 * enough to read it and short enough that a leaked link soon stops working.
 *
 * Every read here tolerates the column not existing yet, so announcements
 * keep working before 066 is run.
 */

export const ANNOUNCEMENT_PHOTO_BUCKET = 'announcement-photos' as const;
const SIGNED_URL_SECONDS = 60 * 60;

export interface AnnouncementPhoto {
    path: string;
    url: string | null;
}

/** True when an error is "photo_paths does not exist" (066 not run). */
export function isMissingPhotoColumn(error: { message?: string } | null | undefined): boolean {
    return !!error?.message && /photo_paths/.test(error.message);
}

export const PHOTO_MIGRATION_MESSAGE = 'Photos on announcements need migration 066. Ask the owner to run it, or send it without photos.';

/** The announcement's photo paths, or [] (also before 066 is run). */
export async function readPhotoPaths(db: SupabaseClient, businessId: string, messageId: string): Promise<string[]> {
    const { data, error } = await db
        .from('StaffMessage')
        .select('photo_paths')
        .eq('message_id', messageId)
        .eq('business_id', businessId)
        .maybeSingle();
    if (error || !data) return [];
    const paths = (data as { photo_paths?: unknown }).photo_paths;
    return Array.isArray(paths) ? paths.filter((p): p is string => typeof p === 'string') : [];
}

/** A short-lived URL for each photo. A photo that cannot be signed comes back with url null. */
export async function signPhotos(paths: string[]): Promise<AnnouncementPhoto[]> {
    return Promise.all(paths.map(async (path) => {
        try {
            return { path, url: await createSignedUrl(ANNOUNCEMENT_PHOTO_BUCKET, path, SIGNED_URL_SECONDS) };
        } catch (err) {
            console.error('[announcement-photos] Could not sign', path, err);
            return { path, url: null };
        }
    }));
}

/** Deletes files no longer on the announcement. Best effort: a leftover file is harmless. */
export async function deleteRemovedPhotos(before: string[], after: string[]): Promise<void> {
    const keep = new Set(after);
    for (const path of before.filter(p => !keep.has(p))) {
        try {
            await deleteFile(ANNOUNCEMENT_PHOTO_BUCKET, path);
        } catch (err) {
            console.error('[announcement-photos] Could not delete', path, err);
        }
    }
}
