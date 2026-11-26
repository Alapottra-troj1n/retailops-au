/* ============================================
   The owner's full edit of a staff Sales Entry — carries out the plan from
   lib/sales-review.ts (Save draft / Save & approve). The owner, or anyone
   with Sales Full access (canDecideSales); the route checks that.
   ============================================ */

import type { SupabaseClient } from '@supabase/supabase-js';
import { createAdminClient } from './supabase/admin';
import { createNotification } from './notifications';
import { logAudit } from './audit';
import { deleteFile } from './storage';
import { syncDailySalesForDates } from './sales-rollup';
import { SALES_ENTRY_ITEM_TYPE } from './sales-entry';
import { getSalesVarianceThreshold, shiftClerkRows, syncSalesTaskStatus } from './sales-entry-server';
import { planReviewSave, type ReviewSaveInput } from './sales-review';
import type { AuthUser } from './auth';

export type ReviewSaveResult =
    | { ok: true; status: 'approved' | 'draft'; changed: number; approved: number }
    | { ok: false; status: number; error: string };

export async function reviewerSaveSales(args: {
    authUser: AuthUser;
    shiftId: string;
    itemId: string;
    input: ReviewSaveInput;
}): Promise<ReviewSaveResult> {
    const { authUser, shiftId, itemId, input } = args;
    const admin = createAdminClient();
    const businessId = authUser.business_id;

    const { data: item } = await admin
        .from('ShiftChecklistItem')
        .select('checklist_item_id, shift_id, item_type')
        .eq('checklist_item_id', itemId)
        .eq('shift_id', shiftId)
        .eq('business_id', businessId)
        .maybeSingle();
    if (!item || item.item_type !== SALES_ENTRY_ITEM_TYPE) return { ok: false, status: 404, error: 'Sales entry not found.' };

    const { data: shift } = await admin
        .from('Shift')
        .select('shift_id, employee_id, shift_date')
        .eq('shift_id', shiftId)
        .eq('business_id', businessId)
        .maybeSingle();
    if (!shift) return { ok: false, status: 404, error: 'Shift not found.' };

    if (input.image_paths.some((p) => !p.startsWith(`${businessId}/`) || p.includes('..'))) {
        return { ok: false, status: 400, error: 'That photo does not belong to this business.' };
    }

    const rows = (await shiftClerkRows(admin, shiftId, itemId)).filter((r) => r.business_id === businessId);
    if (rows.length === 0) return { ok: false, status: 409, error: 'Nothing has been submitted for this sales entry yet.' };

    const tradingDate = String(rows[0].trading_date ?? shift.shift_date ?? '').slice(0, 10);
    const now = new Date().toISOString();
    const plan = planReviewSave({
        rows,
        input,
        itemId,
        threshold: await getSalesVarianceThreshold(admin, businessId),
        reviewerId: authUser.user_id,
        now,
        insertBase: {
            business_id: businessId,
            trading_date: tradingDate,
            shift_id: shiftId,
            entered_by_employee_id: rows[0].entered_by_employee_id ?? shift.employee_id ?? null,
        },
    });
    if (!plan.ok) return plan;

    // 1. The task's own row is being removed: unlink it first (one row per task).
    if (plan.unlinkPrimary) {
        await admin.from('ShiftChecklistItem').update({ shift_sale_id: null }).eq('checklist_item_id', itemId).eq('shift_id', shiftId);
        const { error } = await admin.from('ShiftSale').update({ checklist_item_id: null }).eq('shift_sale_id', plan.unlinkPrimary).eq('business_id', businessId);
        if (error) return { ok: false, status: 400, error: error.message };
    }

    // 2. Changed clerks. Guarded on updated_at: a clerk the employee saved
    //    after the form loaded is not overwritten.
    for (const u of plan.updates) {
        let q = admin.from('ShiftSale').update(u.patch).eq('shift_sale_id', u.id).eq('business_id', businessId);
        if (u.before.updated_at) q = q.eq('updated_at', u.before.updated_at);
        const { data, error } = await q.select('shift_sale_id');
        if (error) return { ok: false, status: 400, error: error.message };
        if (Array.isArray(data) && data.length === 0) {
            return { ok: false, status: 409, error: `${u.before.operator_label || 'A clerk'} was changed while you were saving. Open the entry again; anything saved before it is kept.` };
        }
    }

    // 3. New clerks.
    for (const row of plan.inserts) {
        const { error } = await admin.from('ShiftSale').insert(row);
        if (error) return { ok: false, status: 400, error: error.message };
    }

    // 4. Removed clerks, then photos nobody uses any more.
    if (plan.deletes.length > 0) {
        const { error } = await admin.from('ShiftSale').delete().in('shift_sale_id', plan.deletes).eq('business_id', businessId);
        if (error) return { ok: false, status: 400, error: error.message };
    }
    await Promise.all(plan.photosToDelete.map((p) => deleteFile('sales-dockets', p).catch((e) => console.warn('[sales-review] Old photo not removed:', e?.message))));

    await syncSalesTaskStatus({ client: admin, businessId, shiftId, itemId, actorUserId: authUser.user_id });
    await syncDailySalesForDates(admin as unknown as SupabaseClient, businessId, [tradingDate, ...rows.map((r) => r.trading_date)]);

    const approved = input.approve;
    await logAudit({
        businessId,
        tableName: 'ShiftSale',
        recordId: String(rows[0].shift_sale_id),
        action: 'UPDATE',
        changedBy: authUser.user_id,
        beforeValue: { clerks: rows.map((r) => ({ operator_label: r.operator_label, cash_sales: r.cash_sales, eftpos_sales: r.eftpos_sales, approval_status: r.approval_status })) },
        afterValue: { changed: plan.changedLabels, approved: plan.approvedLabels, added: plan.inserts.length, removed: plan.deletes.length },
        reason: approved ? 'Staff sales edited and approved' : 'Staff sales edited (draft, not approved)',
    });

    // The employee hears only about an approval, never about a draft.
    if (approved && plan.approvedLabels.length > 0) {
        const first = rows.find((r) => r.checklist_item_id === itemId) ?? rows[0];
        let login: string | null = first.entered_by ?? null;
        if (!login && first.entered_by_employee_id) {
            const { data: emp } = await admin.from('Employee').select('user_id').eq('employee_id', first.entered_by_employee_id).eq('business_id', businessId).maybeSingle();
            login = emp?.user_id ?? null;
        }
        if (login && login !== authUser.user_id) {
            const fixed = plan.corrected || plan.inserts.length > 0 || plan.deletes.length > 0;
            try {
                await createNotification({
                    business_id: businessId,
                    user_ids: [login],
                    actor_id: authUser.user_id,
                    type: 'SALES_APPROVED',
                    title: fixed ? '✅ Sales corrected and approved' : '✅ Sales approved',
                    message: `Your sales for ${tradingDate} (${plan.approvedLabels.join(', ')}) were ${fixed ? 'corrected and approved' : 'approved'}. Nothing more to do.`,
                    entity_id: shiftId,
                    entity_type: 'shift',
                    link_url: `/employee/shifts?shiftId=${shiftId}`,
                    supabaseClient: admin,
                });
            } catch (e) {
                console.error('[sales-review] Employee notification failed:', e);
            }
        }
    }

    return { ok: true, status: approved ? 'approved' : 'draft', changed: plan.changedLabels.length, approved: plan.approvedLabels.length };
}
