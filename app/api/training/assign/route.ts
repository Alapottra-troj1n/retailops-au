import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getBusinessTimezone } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { businessToday } from '@/lib/business-time';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { logAudit } from '@/lib/audit';
import { selectRecipients } from '@/lib/staff-messages-rules';
import { assignItems, loadStaff, notifyAssigned, validateAssignInput } from '@/lib/training-engine';

/**
 * POST /api/training/assign
 *
 *   { item_ids: [...] | pack_id, audience, due_date? }
 *
 * audience is { type: 'all' } | { type: 'roles', roles, custom_role_ids }
 * | { type: 'people', employee_ids } — the same shape Announcements use.
 *
 * Creates one assignment per person per item (PDF §7.2, AC6, AC7). Anyone who
 * already has an item is skipped and counted, never duplicated. Only active
 * items (and an active pack) can be assigned.
 *
 * Access: Owner, Manager, Supervisor (PDF §4: "assign selected items"), or
 * "Training: Add & edit" on a custom role.
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requirePermission('training', 'write', 'owner', 'manager', 'supervisor');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const db = createAdminClient();
        const bid = authUser.business_id;
        const today = businessToday(await getBusinessTimezone(bid));

        const parsed = validateAssignInput(await request.json().catch(() => ({})), today);
        if (!parsed.ok) return errorResponse(parsed.error, 400);
        const input = parsed.value;

        // Which items: the chosen ones, or every item in the pack.
        let itemIds = input.item_ids;
        if (input.pack_id) {
            const { data: pack } = await db
                .from('TrainingPack')
                .select('pack_id, name, is_active')
                .eq('pack_id', input.pack_id)
                .eq('business_id', bid)
                .maybeSingle();
            if (!pack) return errorResponse('Training pack not found.', 404);
            if (!pack.is_active) return errorResponse('That pack is inactive. Make it active before assigning it.', 400);

            const { data: links, error } = await db
                .from('TrainingPackItem')
                .select('item_id')
                .eq('pack_id', input.pack_id)
                .eq('business_id', bid);
            if (error) return errorResponse(error.message, 400);
            itemIds = (links ?? []).map((l: { item_id: string }) => l.item_id);
        }

        const { data: items, error: itemsError } = await db
            .from('TrainingItem')
            .select('item_id, is_active')
            .eq('business_id', bid)
            .in('item_id', itemIds.length ? itemIds : ['00000000-0000-0000-0000-000000000000']);
        if (itemsError) return errorResponse(itemsError.message, 400);
        const found = (items ?? []) as Array<{ item_id: string; is_active: boolean }>;

        if (!input.pack_id && found.length !== itemIds.length) return errorResponse('One or more training items do not exist.', 400);
        if (!input.pack_id && found.some(i => !i.is_active)) return errorResponse('Inactive training items cannot be assigned.', 400);
        // A pack may hold an item made inactive since; it is left out rather than refusing the pack.
        const activeIds = found.filter(i => i.is_active).map(i => i.item_id);
        if (activeIds.length === 0) return errorResponse('There are no active training items to assign.', 400);

        const staff = await loadStaff(db, bid);
        const people = selectRecipients(staff, input.audience, null);
        if (people.length === 0) return errorResponse('Nobody matches who you chose.', 400);

        const result = await assignItems(db, {
            businessId: bid,
            itemIds: activeIds,
            employeeIds: people.map(p => p.employee_id),
            dueDate: input.due_date,
            assignedBy: authUser.user_id,
            assignedDate: today,
            packId: input.pack_id,
        });

        // Tell each person once, however many items they got. Never fails the request.
        await notifyAssigned(db, bid, result.byEmployee, authUser.user_id);

        await logAudit({
            businessId: bid,
            tableName: 'TrainingAssignment',
            recordId: input.pack_id ?? activeIds[0],
            action: 'INSERT',
            changedBy: authUser.user_id,
            afterValue: { item_ids: activeIds, pack_id: input.pack_id, audience: input.audience, due_date: input.due_date, created: result.created, skipped: result.skipped },
            reason: `Training assigned: ${result.created} new, ${result.skipped} already assigned`,
        });

        return successResponse(
            { created: result.created, skipped: result.skipped, people: people.length, items: activeIds.length },
            result.skipped > 0 ? `Assigned ${result.created} — ${result.skipped} already assigned` : `Assigned ${result.created}`,
            201
        );
    } catch (err) {
        console.error('[training/assign POST]', err);
        return errorResponse('Could not assign the training.', 500);
    }
}
