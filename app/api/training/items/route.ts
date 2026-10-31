import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { assertBelongsToBusiness } from '@/lib/tenant';
import { logAudit } from '@/lib/audit';
import { keepOwnIds, loadItems, validateItemInput } from '@/lib/training-engine';

/**
 * GET /api/training/items
 * The training library. `?active=true` for only items staff can see.
 * Access: Owner, Manager, Supervisor, or "Training" on a custom role.
 */
export async function GET(request: NextRequest) {
    try {
        const authUser = await requirePermission('training', 'read', 'owner', 'manager', 'supervisor');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const items = await loadItems(createAdminClient(), authUser.business_id);
        const activeOnly = new URL(request.url).searchParams.get('active') === 'true';
        return successResponse(activeOnly ? items.filter(i => i.is_active) : items);
    } catch (err) {
        console.error('[training/items GET]', err);
        return errorResponse('Could not load the training library.', 500);
    }
}

/**
 * POST /api/training/items
 * Add a training item: title, category, content type, source, link (AC1).
 * Only metadata and the link are stored — never the video or file (AC10).
 * Access: Owner, Manager, or "Training: Add & edit" on a custom role.
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requirePermission('training', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const parsed = validateItemInput(await request.json().catch(() => ({})));
        if (!parsed.ok) return errorResponse(parsed.error, 400);
        const input = parsed.value;

        const db = createAdminClient();
        const bid = authUser.business_id;

        if (input.category_id && !(await assertBelongsToBusiness(db, 'TrainingCategory', 'category_id', input.category_id, bid))) {
            return errorResponse('That category does not exist.', 400);
        }
        const custom_role_ids = await keepOwnIds(db, bid, 'CustomRole', 'role_id', input.custom_role_ids);

        const { data, error } = await db
            .from('TrainingItem')
            .insert({ ...input, custom_role_ids, business_id: bid, created_by: authUser.user_id })
            .select('*')
            .single();
        if (error) return errorResponse(error.message, 400);

        await logAudit({
            businessId: bid,
            tableName: 'TrainingItem',
            recordId: data.item_id,
            action: 'INSERT',
            changedBy: authUser.user_id,
            afterValue: data,
            reason: `Training item added: ${data.title}`,
        });

        return successResponse(data, 'Training item added', 201);
    } catch (err) {
        console.error('[training/items POST]', err);
        return errorResponse('Could not add the training item.', 500);
    }
}
