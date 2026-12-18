/* ============================================
   Shared tasks on the server (migration 069, Task_Scheduling_Plan.md phase 2)

   A timed check or monthly task is one ShopTask with a copy on every shift
   that carries it. These are the only writers of a shared task's result:

     applySharedTaskStatus   a person ticks, answers or un-ticks a copy:
                             the agreed rules (opens 30 min early, a reason
                             when more than an hour late, first tick wins),
                             then the shared task and every copy at once.
     pushCopiesToShopTasks   something else completed or reset a copy (a
                             compliance form submitted, deleted or rejected):
                             carry that onto the shared task and its other
                             copies, so the shop sees one answer.

   Server only: ShopTask has no write policies, so everything goes through
   the admin client after the caller has been authorised.
   ============================================ */

import type { SupabaseClient } from '@supabase/supabase-js';
import { createAdminClient } from '@/lib/supabase/admin';
import { actionFail, actionOk, type ActionResult } from '@/lib/action-result';
import type { ShiftChecklistItem, ShopTask } from '@/types/database';
import { canTickNow, describeDueTime, describeLateness, needsLateReason } from '@/lib/scheduled-tasks';

export const LATE_REASON_MAX = 300;

const clock = (local: string) => describeDueTime(String(local).replace(' ', 'T').slice(11, 16));

async function nameOf(admin: SupabaseClient, userId: string | null): Promise<string> {
    if (!userId) return 'someone';
    const { data } = await admin.from('User').select('first_name, last_name').eq('user_id', userId).maybeSingle();
    return `${data?.first_name ?? ''} ${data?.last_name ?? ''}`.trim() || 'someone';
}

/** "done by Alex at 12:04 pm" for a shared task someone else answered first. */
async function alreadyAnswered(admin: SupabaseClient, t: ShopTask, timezoneClock: (iso: string) => string): Promise<string> {
    const who = await nameOf(admin, t.completed_by);
    const verb = t.status === 'done' ? 'done' : t.status === 'not_applicable' ? 'marked N/A' : 'marked not done';
    return `Already ${verb} by ${who}${t.completed_at ? ` at ${timezoneClock(t.completed_at)}` : ''}.`;
}

export async function loadShopTask(businessId: string, shopTaskId: string, admin: SupabaseClient = createAdminClient()): Promise<ShopTask | null> {
    const { data } = await admin.from('ShopTask').select('*').eq('business_id', businessId).eq('shop_task_id', shopTaskId).maybeSingle();
    return (data as ShopTask | null) ?? null;
}

/**
 * Tick, answer or un-tick a shared task from one of its copies. The caller
 * has already checked who may update that copy (updateShiftTask).
 *
 *   - before it opens (30 min before the due time) it cannot be answered;
 *   - a timed task answered more than an hour after its due time needs
 *     `lateReason` (the API answers 400 with `needs_late_reason`);
 *   - if someone else answered it first, the second person is told who;
 *   - the shared task and every copy change in one statement.
 */
export async function applySharedTaskStatus(input: {
    businessId: string;
    userId: string;
    shopTaskId: string;
    status: string;
    reason?: string | null;
    lateReason?: string | null;
    proofImageUrl?: string | null;
    /** Business-local "YYYY-MM-DDTHH:mm:ss" now. */
    nowLocal: string;
    /** ISO → "12:04 pm" in the business timezone, for messages. */
    timeOf: (iso: string) => string;
}): Promise<ActionResult<ShopTask>> {
    const admin = createAdminClient();
    const shop = await loadShopTask(input.businessId, input.shopTaskId, admin);
    if (!shop) return actionFail(404, 'Item not found');

    const answering = input.status !== 'pending';
    if (answering && !canTickNow(shop, input.nowLocal)) {
        return actionFail(400, `This check opens at ${clock(shop.opens_local)} (30 minutes before it is due at ${clock(shop.due_local)}).`);
    }

    // Same answer again. Adding or removing a proof photo on a done check is
    // allowed for anyone on shift (everyone sees the same photos); otherwise
    // someone else's answer → say who, the same person's → nothing to do.
    if (answering && shop.status === input.status) {
        if (input.status === 'done' && input.proofImageUrl !== undefined) {
            const proof = input.proofImageUrl ?? null;
            await admin.from('ShopTask').update({ proof_image_url: proof, updated_at: new Date().toISOString() }).eq('shop_task_id', shop.shop_task_id);
            await admin.from('ShiftChecklistItem').update({ proof_image_url: proof }).eq('shop_task_id', shop.shop_task_id);
            return actionOk({ ...shop, proof_image_url: proof }, 'Photo saved');
        }
        if (shop.completed_by === input.userId) return actionOk(shop, 'Already saved');
        return actionFail(409, await alreadyAnswered(admin, shop, input.timeOf));
    }

    const lateReason = (input.lateReason ?? '').trim();
    if (lateReason.length > LATE_REASON_MAX) return actionFail(400, `Keep the reason under ${LATE_REASON_MAX} characters.`);
    if (answering && needsLateReason(shop, input.nowLocal) && !lateReason) {
        return actionFail(
            400,
            `This check was due at ${clock(shop.due_local)} and is ${describeLateness(shop.due_local, input.nowLocal)}. Add a short reason.`,
            { needs_late_reason: true, due_local: shop.due_local },
        );
    }

    const { data, error } = await admin.rpc('set_shop_task_status', {
        p_shop_task_id: shop.shop_task_id,
        p_expected_status: shop.status,
        p_status: input.status,
        p_reason: input.status === 'not_done' ? (input.reason ?? null) : null,
        p_late_reason: answering && lateReason ? lateReason : null,
        p_user_id: input.userId,
        p_completed_at: new Date().toISOString(),
    });
    if (error) return actionFail(400, error.message);
    const row = (Array.isArray(data) ? data[0] : data) as ShopTask | undefined;
    if (!row) {
        // Someone else changed it between our read and our write.
        const now = await loadShopTask(input.businessId, input.shopTaskId, admin);
        return actionFail(409, now && now.status !== 'pending' ? await alreadyAnswered(admin, now, input.timeOf) : 'This check just changed. Refresh and try again.');
    }

    // The photo goes with the answer, for everyone; any other answer clears it.
    if (input.proofImageUrl !== undefined || input.status !== 'done') {
        const proof = input.status === 'done' ? (input.proofImageUrl ?? row.proof_image_url ?? null) : null;
        await admin.from('ShopTask').update({ proof_image_url: proof }).eq('shop_task_id', row.shop_task_id);
        await admin.from('ShiftChecklistItem').update({ proof_image_url: proof }).eq('shop_task_id', row.shop_task_id);
        row.proof_image_url = proof;
    }

    return actionOk(row, 'Task updated successfully');
}

/**
 * Copies changed by something other than a tick (a compliance form was
 * submitted, deleted or rejected): give their shared tasks — and every other
 * copy — the same answer. Copies without a shared task are ignored.
 */
export async function pushCopiesToShopTasks(checklistItemIds: string[], admin: SupabaseClient = createAdminClient()): Promise<void> {
    const ids = Array.from(new Set(checklistItemIds.filter(Boolean)));
    if (ids.length === 0) return;
    const { data: copies, error } = await admin
        .from('ShiftChecklistItem')
        .select('*')
        .in('checklist_item_id', ids);
    if (error || !copies) return;
    for (const c of copies as ShiftChecklistItem[]) {
        if (!c.shop_task_id) continue;
        const result = {
            status: c.status,
            reason: c.reason ?? null,
            completed_by: c.completed_by ?? null,
            completed_at: c.completed_at ?? null,
            compliance_submission_id: c.compliance_submission_id ?? null,
            proof_image_url: c.proof_image_url ?? null,
        };
        await admin.from('ShopTask').update({ ...result, updated_at: new Date().toISOString() }).eq('shop_task_id', c.shop_task_id);
        await admin.from('ShiftChecklistItem').update(result).eq('shop_task_id', c.shop_task_id).neq('checklist_item_id', c.checklist_item_id);
    }
}
