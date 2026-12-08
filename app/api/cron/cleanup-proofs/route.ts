import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { assertCronRequest } from '@/lib/cron-auth';

/**
 * POST /api/cron/cleanup-proofs
 *
 * Scheduled task to clean up old checklist task proof images.
 * Access: Cron trigger only (Authorization: Bearer CRON_SECRET, or x-cron-secret).
 *
 * POST-only by design. This job permanently deletes files from Supabase Storage,
 * so it must not be reachable by a browser navigation, crawler, or link prefetch.
 *
 * This job intentionally spans every business — it is a system-wide retention
 * sweep, not a tenant-scoped operation. MAX_ITEMS_PER_RUN caps the blast radius
 * of any single invocation.
 */

/** Upper bound on items purged per invocation, so one bad run cannot wipe everything. */
const MAX_ITEMS_PER_RUN = 500;

export async function POST(request: NextRequest) {
    return handleCleanup(request);
}

async function handleCleanup(request: NextRequest) {
    try {
        const unauthorized = assertCronRequest(request);
        if (unauthorized) return unauthorized;

        const supabase = createAdminClient();

        // Calculate cutoff threshold: 30 days ago
        const cutoffDate = new Date();
        cutoffDate.setDate(cutoffDate.getDate() - 30);
        const cutoffIso = cutoffDate.toISOString();

        console.log(`[Cron] Purging checklist proof images older than ${cutoffIso}...`);

        // 0. Sales Entry task docket photos (migration 051) — same 30-day cycle
        //    as task proofs. Only photos a sales TASK produced: the owner's own
        //    docket uploads on the Sales page are kept as they always were.
        //    The figures stay; only the image goes.
        let salesPurged = 0;
        try {
            // image_paths (migration 052) holds every photo; before 052 only image_path exists.
            const oldSalesQuery = (columns: string) => supabase
                .from('ShiftSale')
                .select(columns)
                .not('checklist_item_id', 'is', null)
                .not('image_path', 'is', null)
                .lt('submitted_at', cutoffIso)
                .limit(MAX_ITEMS_PER_RUN);
            let { data: oldSales, error: oldSalesError } = await oldSalesQuery('shift_sale_id, image_path, image_paths');
            if (oldSalesError && /image_paths/.test(oldSalesError.message || '')) {
                ({ data: oldSales, error: oldSalesError } = await oldSalesQuery('shift_sale_id, image_path'));
            }
            if (oldSalesError) throw new Error(oldSalesError.message);
            const saleRows = (oldSales ?? []) as unknown as Array<{ shift_sale_id: string; image_path: string | null; image_paths?: string[] | null }>;
            const salePaths = [...new Set(saleRows.flatMap((r) => [r.image_path, ...(r.image_paths ?? [])]))]
                .filter((p): p is string => !!p);
            if (salePaths.length > 0) {
                const { error: removeErr } = await supabase.storage.from('sales-dockets').remove(salePaths);
                if (removeErr) console.warn('[Cron] Sales docket deletion warning:', removeErr.message);
                const { error: clearErr } = await supabase
                    .from('ShiftSale')
                    .update({ image_path: null, image_purged_at: new Date().toISOString() })
                    .in('shift_sale_id', saleRows.map((r) => r.shift_sale_id));
                // image_paths cleared separately so a database without 052 still purges.
                await supabase
                    .from('ShiftSale')
                    .update({ image_paths: null })
                    .in('shift_sale_id', saleRows.map((r) => r.shift_sale_id));
                if (clearErr) console.error('[Cron] Sales docket path reset failed:', clearErr.message);
                else salesPurged = salePaths.length;
            }
        } catch (salesErr) {
            // Before migration 051 the columns do not exist; task proofs must still be purged.
            console.warn('[Cron] Sales docket purge skipped:', salesErr instanceof Error ? salesErr.message : salesErr);
        }

        // 0b. Visitor record photos (migration 068) — same 30-day cycle. The
        //     visitor's details stay; only the photos go.
        let visitorPhotosPurged = 0;
        try {
            const { data: oldVisits, error: visitError } = await supabase
                .from('VisitorLog')
                .select('visit_id, attachment_paths')
                .neq('attachment_paths', '{}')
                .lt('created_at', cutoffIso)
                .limit(MAX_ITEMS_PER_RUN);
            if (visitError) throw new Error(visitError.message);
            const visitRows = (oldVisits ?? []) as Array<{ visit_id: string; attachment_paths: string[] | null }>;
            const visitPaths = [...new Set(visitRows.flatMap((r) => r.attachment_paths ?? []))].filter(Boolean);
            if (visitPaths.length > 0) {
                const { error: removeErr } = await supabase.storage.from('visitor-attachments').remove(visitPaths);
                if (removeErr) console.warn('[Cron] Visitor photo deletion warning:', removeErr.message);
            }
            if (visitRows.length > 0) {
                const { error: clearErr } = await supabase
                    .from('VisitorLog')
                    .update({ attachment_paths: [], attachments_purged_at: new Date().toISOString() })
                    .in('visit_id', visitRows.map((r) => r.visit_id));
                if (clearErr) console.error('[Cron] Visitor photo path reset failed:', clearErr.message);
                else visitorPhotosPurged = visitPaths.length;
            }
        } catch (visitErr) {
            // Before migration 068 the columns do not exist; the rest must still run.
            console.warn('[Cron] Visitor photo purge skipped:', visitErr instanceof Error ? visitErr.message : visitErr);
        }

        // 1. Fetch old checklist items that have proof images
        const { data: oldItems, error: fetchError } = await supabase
            .from('ShiftChecklistItem')
            .select('checklist_item_id, proof_image_url')
            .not('proof_image_url', 'is', null)
            .lt('updated_at', cutoffIso)
            .order('updated_at', { ascending: true })
            .limit(MAX_ITEMS_PER_RUN);

        if (fetchError) {
            console.error('[Cron] Fetch checklist items error:', fetchError.message);
            return errorResponse(`Database query failed: ${fetchError.message}`, 500);
        }

        if (!oldItems || oldItems.length === 0) {
            return successResponse({ purged_count: 0, sales_dockets_purged: salesPurged, visitor_photos_purged: visitorPhotosPurged }, 'No old proof images found to purge.');
        }

        console.log(`[Cron] Found ${oldItems.length} items to purge.`);

        const itemIds: string[] = [];
        const filePaths: string[] = [];

        // 2. Parse file paths from public URLs (supporting comma-separated lists of multiple photos)
        for (const item of oldItems) {
            if (item.proof_image_url) {
                const urls = item.proof_image_url.split(',');
                let foundAny = false;
                for (const url of urls) {
                    const parts = url.split('/checklist_proofs/');
                    if (parts.length > 1) {
                        const filePath = decodeURIComponent(parts[1]);
                        filePaths.push(filePath);
                        foundAny = true;
                    }
                }
                if (foundAny) {
                    itemIds.push(item.checklist_item_id);
                }
            }
        }

        if (filePaths.length > 0) {
            console.log(`[Cron] Deleting ${filePaths.length} files from Supabase Storage...`);
            
            // 3. Delete files from Supabase Storage
            const { error: storageError } = await supabase.storage
                .from('checklist_proofs')
                .remove(filePaths);

            if (storageError) {
                console.warn('[Cron] Supabase storage deletion warning/error:', storageError.message);
            }
        }

        if (itemIds.length > 0) {
            console.log(`[Cron] Resetting proof_image_url to NULL in database for ${itemIds.length} items...`);

            // 4. Reset URL values in the database table
            const { error: updateError } = await supabase
                .from('ShiftChecklistItem')
                .update({ proof_image_url: null, updated_at: new Date().toISOString() })
                .in('checklist_item_id', itemIds);

            if (updateError) {
                console.error('[Cron] Database update error:', updateError.message);
                return errorResponse(`Database update failed: ${updateError.message}`, 500);
            }
        }

        return successResponse({
            purged_count: itemIds.length,
            purged_files: filePaths,
            sales_dockets_purged: salesPurged,
            visitor_photos_purged: visitorPhotosPurged
        }, `Successfully purged ${itemIds.length} old proof images.`, 200);

    } catch (err: any) {
        console.error('[Cron] Cleanup job execution error:', err);
        return errorResponse(err.message, 500);
    }
}
