import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { successResponse, errorResponse } from '@/lib/api-helpers';

/**
 * POST or GET /api/cron/cleanup-proofs
 * 
 * Scheduled task to clean up old checklist task proof images
 * Access: Cron trigger only (Authorization: Bearer CRON_SECRET)
 */
export async function GET(request: NextRequest) {
    return handleCleanup(request);
}

export async function POST(request: NextRequest) {
    return handleCleanup(request);
}

async function handleCleanup(request: NextRequest) {
    try {
        // Validate Cron Secret Token
        const authHeader = request.headers.get('Authorization');
        const expectedSecret = process.env.CRON_SECRET;

        // Skip auth check if running locally without CRON_SECRET defined for dev testing
        if (expectedSecret && authHeader !== `Bearer ${expectedSecret}`) {
            return errorResponse('Unauthorized', 401);
        }

        const supabase = createAdminClient();

        // Calculate cutoff threshold: 30 days ago
        const cutoffDate = new Date();
        cutoffDate.setDate(cutoffDate.getDate() - 30);
        const cutoffIso = cutoffDate.toISOString();

        console.log(`[Cron] Purging checklist proof images older than ${cutoffIso}...`);

        // 1. Fetch old checklist items that have proof images
        const { data: oldItems, error: fetchError } = await supabase
            .from('ShiftChecklistItem')
            .select('checklist_item_id, proof_image_url')
            .not('proof_image_url', 'is', null)
            .lt('updated_at', cutoffIso);

        if (fetchError) {
            console.error('[Cron] Fetch checklist items error:', fetchError.message);
            return errorResponse(`Database query failed: ${fetchError.message}`, 500);
        }

        if (!oldItems || oldItems.length === 0) {
            return successResponse({ purged_count: 0 }, 'No old proof images found to purge.');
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
            purged_files: filePaths
        }, `Successfully purged ${itemIds.length} old proof images.`, 200);

    } catch (err: any) {
        console.error('[Cron] Cleanup job execution error:', err);
        return errorResponse(err.message, 500);
    }
}
