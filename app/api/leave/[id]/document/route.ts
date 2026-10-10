import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getAuthUser } from '@/lib/auth';
import { hasAccess } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { createSignedUrl, storagePathFromReference } from '@/lib/storage';

/** How long a minted link stays valid. Long enough to read a certificate. */
const LINK_TTL_SECONDS = 10 * 60;

const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif']);

/**
 * GET /api/leave/[id]/document
 *
 * A short-lived link to the supporting document on a leave request, for the
 * people entitled to review it.
 *
 * WHY A ROUTE RATHER THAN THE STORED URL
 *   Rows hold the bucket's public URL. Reviewers were never shown it (the
 *   owner's leave page and the approvals hub had no link at all), and a
 *   medical certificate behind a guessable public URL is only protected by
 *   nobody guessing. Minting a signed URL here means the bucket can be made
 *   private with no other change, and every read passes this check:
 *
 *   - owner / manager of the business, or a custom role with leave read
 *   - the employee the request belongs to
 *
 * Access: as above
 */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    try {
        const { id } = await params;
        const authUser = await getAuthUser();
        if (!authUser) return errorResponse('Unauthorized', 401);

        const supabase = await createClient();
        const { data: leave, error } = await supabase
            .from('LeaveRequest')
            .select('request_id, employee_id, business_id, document_url')
            .eq('request_id', id)
            .eq('business_id', authUser.business_id)
            .maybeSingle();

        if (error || !leave) return errorResponse('Leave request not found', 404);

        const isOwnRequest = !!authUser.employee_id && leave.employee_id === authUser.employee_id;
        const canReview =
            authUser.role === 'owner' ||
            authUser.role === 'manager' ||
            // A custom role, or a manager/supervisor/Staff member holding a
            // Leave add-on — their grant is in the same merged matrix.
            hasAccess(authUser.permissions, 'leave', 'read');

        if (!isOwnRequest && !canReview) return errorResponse('Forbidden', 403);

        if (!leave.document_url) return errorResponse('This leave request has no document attached', 404);

        const path = storagePathFromReference('documents', leave.document_url);
        if (!path) {
            console.error(`[leave/${id}/document] document_url does not point into the documents bucket`);
            return errorResponse('The attached document could not be located', 404);
        }

        const url = await createSignedUrl('documents', path, LINK_TTL_SECONDS);
        const fileName = path.split('/').pop() || 'document';
        const ext = (fileName.split('.').pop() || '').toLowerCase();

        return successResponse({
            url,
            file_name: fileName,
            kind: ext === 'pdf' ? 'pdf' : IMAGE_EXTENSIONS.has(ext) ? 'image' : 'other',
            expires_in: LINK_TTL_SECONDS,
        });
    } catch (err: any) {
        console.error('Leave document link error:', err);
        return errorResponse('Could not open the document. Please try again.', 500);
    }
}
