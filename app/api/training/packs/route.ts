import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { logAudit } from '@/lib/audit';
import { getBusinessTimezone } from '@/lib/auth';
import { businessToday } from '@/lib/business-time';
import { keepOwnIds, loadPacks, syncAutoAssignments, validatePackInput } from '@/lib/training-engine';

/**
 * GET /api/training/packs
 * Training packs with their item ids in order.
 * Access: Owner, Manager, Supervisor, or "Training" on a custom role.
 */
export async function GET() {
    try {
        const authUser = await requirePermission('training', 'read', 'owner', 'manager', 'supervisor');
        if (!authUser) return errorResponse('Unauthorized', 401);
        return successResponse(await loadPacks(createAdminClient(), authUser.business_id));
    } catch (err) {
        console.error('[training/packs GET]', err);
        return errorResponse('Could not load training packs.', 500);
    }
}

/**
 * POST /api/training/packs   { name, description?, roles?, custom_role_ids?, is_active?, item_ids }
 * A pack groups items for onboarding or a role, e.g. "New Cashier Onboarding" (PDF §5.3, AC7).
 * Access: Owner, Manager, or "Training: Add & edit" on a custom role.
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requirePermission('training', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const parsed = validatePackInput(await request.json().catch(() => ({})));
        if (!parsed.ok) return errorResponse(parsed.error, 400);
        const { item_ids: wantedItems, ...input } = parsed.value;

        const db = createAdminClient();
        const bid = authUser.business_id;

        const item_ids = await keepOwnIds(db, bid, 'TrainingItem', 'item_id', wantedItems);
        if (item_ids.length !== wantedItems.length) return errorResponse('One or more training items do not exist.', 400);
        const custom_role_ids = await keepOwnIds(db, bid, 'CustomRole', 'role_id', input.custom_role_ids);

        const { data: pack, error } = await db
            .from('TrainingPack')
            .insert({ ...input, custom_role_ids, business_id: bid, created_by: authUser.user_id })
            .select('pack_id, name, description, roles, custom_role_ids, is_active, auto_assign, auto_due_days')
            .single();
        if (error) return errorResponse(error.message, 400);

        const { error: linkError } = await db
            .from('TrainingPackItem')
            .insert(item_ids.map((item_id, i) => ({ pack_id: pack.pack_id, item_id, business_id: bid, sort_order: i })));
        if (linkError) {
            // Don't leave an empty pack behind.
            await db.from('TrainingPack').delete().eq('pack_id', pack.pack_id).eq('business_id', bid);
            return errorResponse(linkError.message, 400);
        }

        const result = { ...pack, item_ids };
        await logAudit({
            businessId: bid,
            tableName: 'TrainingPack',
            recordId: pack.pack_id,
            action: 'INSERT',
            changedBy: authUser.user_id,
            afterValue: result,
            reason: `Training pack added: ${pack.name}`,
        });

        // An auto-assign pack goes out now to everyone already in its roles,
        // not only to people who join later (PDF §13).
        let auto_assigned = 0;
        if (result.auto_assign && result.is_active) {
            ({ created: auto_assigned } = await syncAutoAssignments(db, bid, businessToday(await getBusinessTimezone(bid))));
        }

        return successResponse({ ...result, auto_assigned }, 'Training pack added', 201);
    } catch (err) {
        console.error('[training/packs POST]', err);
        return errorResponse('Could not add the training pack.', 500);
    }
}
