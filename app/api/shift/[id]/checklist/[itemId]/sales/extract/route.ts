import { NextRequest } from 'next/server';
import { getBusinessTimezone } from '@/lib/auth';
import { requireAnyPermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { enforceRateLimitAsync, DOCKET_EXTRACT_RULE } from '@/lib/rate-limit';
import { downloadPrivateFile, uploadPrivateBuffer } from '@/lib/storage';
import {
    getReceiptExtractor,
    ACCEPTED_MEDIA_TYPES,
    MAX_IMAGE_BYTES,
    MAX_DOCKET_PHOTOS,
    type DocketMediaType,
} from '@/lib/receipt-extract';
import { loadSalesTaskContext } from '@/lib/sales-entry-server';

/**
 * POST /api/shift/[id]/checklist/[itemId]/sales/extract
 *
 * The person on the shift uploads photos of the end-of-shift docket and the
 * safe-drop slip — one photo with both, or up to 4 separate ones — and the AI
 * reads them together into one DRAFT.
 * Access: the person rostered on the shift, until they clock out.
 *
 * Body: multipart/form-data — new photos as `file` fields (JPEG, PNG or WebP,
 * max 5MB each) and already-stored photos to keep as `keep_paths`; 1–4 in all.
 * Every photo is read together; image_paths comes back kept-first.
 *
 * Writes nothing to ShiftSale — the person checks the figures and submits via
 * PUT …/sales. The photo is stored first so a docket the AI cannot read is
 * still attached when the figures are typed in by hand.
 */
export async function POST(
    request: NextRequest,
    { params }: { params: Promise<{ id: string; itemId: string }> }
) {
    try {
        const authUser = await requireAnyPermission(['checklists', 'shifts'], 'write', 'owner', 'manager', 'supervisor', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id, itemId } = await params;
        const ctx = await loadSalesTaskContext(authUser, id, itemId);
        if (!ctx) return errorResponse('Task not found', 404);
        if (!ctx.canWrite) return errorResponse(ctx.readOnlyReason || 'This sales entry cannot be changed.', 403);

        // This spends money: one budget per business, as the owner's docket upload has.
        const limited = await enforceRateLimitAsync(request, 'docket-extract', DOCKET_EXTRACT_RULE, authUser.business_id);
        if (limited) return limited;

        const formData = await request.formData();
        const files = formData.getAll('file').filter((f): f is File => typeof f !== 'string');
        // Photos already stored for this entry that the person kept. They are read
        // again with the new ones, so one reading always covers every photo.
        const keepPaths = formData.getAll('keep_paths')
            .map((p) => (typeof p === 'string' ? p.trim() : ''))
            .filter(Boolean);
        if (keepPaths.some((p) => !p.startsWith(`${authUser.business_id}/sales-task/`) || p.includes('..'))) {
            return errorResponse('One of the kept photos does not belong to this business.', 400);
        }
        if (files.length + keepPaths.length === 0) return errorResponse('No image was uploaded.', 400);
        if (files.length + keepPaths.length > MAX_DOCKET_PHOTOS) {
            return errorResponse(`Up to ${MAX_DOCKET_PHOTOS} photos can be read at once.`, 400);
        }

        // Every file is checked before anything is stored or sent, so a bad
        // second photo never leaves the first one orphaned in storage.
        for (const [index, file] of files.entries()) {
            const which = files.length > 1 ? `Photo ${index + 1}` : 'That photo';
            if (!ACCEPTED_MEDIA_TYPES.includes(file.type as DocketMediaType)) {
                const isHeic = /heic|heif/i.test(file.type) || /\.hei[cf]$/i.test(file.name ?? '');
                return errorResponse(
                    isHeic
                        ? `${which} is HEIC, which is not supported. Set your camera to "Most Compatible", or take a screenshot of the photo and upload that.`
                        : `${which} is not a JPEG, PNG or WebP image.`,
                    400,
                );
            }
            if (file.size > MAX_IMAGE_BYTES) {
                return errorResponse(
                    `${which} is ${(file.size / 1024 / 1024).toFixed(1)}MB. The limit is 5MB — take it again at a lower resolution.`,
                    400,
                );
            }
            if (file.size === 0) return errorResponse(`${which} is empty.`, 400);
        }

        let kept: Array<{ image: Buffer; mediaType: DocketMediaType }>;
        try {
            kept = await Promise.all(keepPaths.map(async (path) => {
                const { buffer, contentType } = await downloadPrivateFile('sales-dockets', path);
                return { image: buffer, mediaType: contentType as DocketMediaType };
            }));
        } catch (e) {
            console.warn('[sales-entry] Kept photo could not be read:', e instanceof Error ? e.message : e);
            return errorResponse('A saved photo is no longer available (photos are removed after 30 days). Remove it and add a new one.', 400);
        }

        const added = await Promise.all(files.map(async (file) => ({
            image: Buffer.from(await file.arrayBuffer()),
            mediaType: file.type as DocketMediaType,
        })));
        const stored = await Promise.all(added.map((p) =>
            uploadPrivateBuffer('sales-dockets', p.image, p.mediaType, `${authUser.business_id}/sales-task`),
        ));
        // Kept photos first, then the new ones, in the order they were added.
        const photos = [...kept, ...added];
        const paths = [...keepPaths, ...stored.map((f) => f.path)];

        const timezone = await getBusinessTimezone(authUser.business_id);
        const [first, ...rest] = photos;
        const extraction = await getReceiptExtractor().extract({
            image: first.image,
            mediaType: first.mediaType,
            moreImages: rest,
            timezone,
        });

        // Ensure trading_date is never taken or returned by extraction in shift sales tasks
        if (extraction.fields && 'trading_date' in extraction.fields) {
            delete extraction.fields.trading_date;
        }

        return successResponse(
            {
                ...extraction,
                image_bucket: 'sales-dockets',
                image_path: paths[0],
                image_paths: paths,
            },
            extraction.status === 'unreadable'
                ? 'The docket could not be read — type the figures in.'
                : 'Docket read. Check the figures, then submit.',
        );
    } catch (error) {
        console.error('Sales task extraction error:', error);
        return errorResponse('Internal server error', 500);
    }
}
