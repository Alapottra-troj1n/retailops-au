/* ============================================
   Sales Entry approval — the server half (migration 054)

   The owner approves or rejects a submitted Sales Entry. One entry is the
   task's own ShiftSale row (checklist_item_id) plus the extra clerk rows on
   the same shift (checklist_item_id null). Each clerk is decided on its own:
   a decision covers the clerks WAITING now, never one already decided, so a
   second register's clerk submitted after the first was approved waits for
   its own approval (2026-11-07).

     approve → every row counts in the sales totals; the entry is final.
     reject  → the rows stay out of the totals, the task goes back to
               'pending', and the person who entered it is told why. They fix
               and resubmit (even after clock-out), which makes it pending again.
   ============================================ */

import type { SupabaseClient } from '@supabase/supabase-js';
import { createAdminClient } from './supabase/admin';
import { createNotification } from './notifications';
import { logAudit } from './audit';
import { syncDailySalesForDates } from './sales-rollup';
import { SALES_ENTRY_ITEM_TYPE } from './sales-entry';
import { approvalStatusOf, isMissingApprovalColumn } from './sales-approval';
import type { AuthUser } from './auth';

export type SalesDecisionResult =
    | { ok: true; status: 'approved' | 'rejected'; rows: number }
    | { ok: false; status: number; error: string };

export async function decideSalesEntry(args: {
    authUser: AuthUser;
    shiftId: string;
    itemId: string;
    decision: 'approve' | 'reject';
    reason: string | null;
}): Promise<SalesDecisionResult> {
    const { authUser, shiftId, itemId, decision, reason } = args;
    const admin = createAdminClient();

    const { data: item } = await admin
        .from('ShiftChecklistItem')
        .select('checklist_item_id, shift_id, item_type, task_text')
        .eq('checklist_item_id', itemId)
        .eq('shift_id', shiftId)
        .eq('business_id', authUser.business_id)
        .maybeSingle();
    if (!item || item.item_type !== SALES_ENTRY_ITEM_TYPE) return { ok: false, status: 404, error: 'Sales entry not found.' };

    const { data: sale } = await admin
        .from('ShiftSale')
        .select('*')
        .eq('checklist_item_id', itemId)
        .eq('business_id', authUser.business_id)
        .maybeSingle();
    if (!sale) return { ok: false, status: 404, error: 'Nothing has been submitted for this sales entry yet.' };
    if (!('approval_status' in sale)) {
        return { ok: false, status: 409, error: 'Sales approval is not set up yet: run migration 054 first.' };
    }
    // Every clerk on the shift; the decision covers the ones waiting.
    const { data: siblings } = await admin
        .from('ShiftSale')
        .select('shift_sale_id, approval_status, trading_date')
        .eq('business_id', authUser.business_id)
        .eq('shift_id', item.shift_id)
        .is('checklist_item_id', null);
    const all = [sale, ...(siblings ?? [])] as Array<{ shift_sale_id: string; approval_status?: string | null }>;
    const waitingIds = all.filter((r) => approvalStatusOf(r) === 'pending').map((r) => r.shift_sale_id);
    const current = approvalStatusOf(sale);
    if (waitingIds.length === 0) {
        const anyRejected = all.some((r) => approvalStatusOf(r) === 'rejected');
        return { ok: false, status: 409, error: anyRejected ? 'This sales entry was sent back and is waiting for the employee to fix it.' : 'Every clerk on this sales entry is already approved.' };
    }

    const now = new Date().toISOString();
    const status = decision === 'approve' ? 'approved' : 'rejected';
    const update = {
        approval_status: status,
        approval_decided_by: authUser.user_id,
        approval_decided_at: now,
        rejection_reason: decision === 'reject' ? reason : null,
    };

    // The clerks waiting now; approved and sent-back clerks keep their decision.
    const { data: rows, error } = await admin
        .from('ShiftSale')
        .update(update)
        .eq('business_id', authUser.business_id)
        .in('shift_sale_id', waitingIds)
        .eq('approval_status', 'pending')
        .select('shift_sale_id, trading_date, operator_label');
    if (error) {
        if (isMissingApprovalColumn(error)) return { ok: false, status: 409, error: 'Sales approval is not set up yet: run migration 054 first.' };
        return { ok: false, status: 400, error: error.message };
    }

    if (decision === 'reject') {
        // Back on the person's list until they fix it; also blocks a clock-out not yet made.
        const { error: itemError } = await admin
            .from('ShiftChecklistItem')
            .update({ status: 'pending', completed_at: null, completed_by: null, updated_at: now })
            .eq('checklist_item_id', itemId)
            .eq('shift_id', shiftId);
        if (itemError) console.error('[sales-approval] Task not reopened:', itemError.message);
    }

    const dates = (rows ?? []).map((r: { trading_date: string }) => r.trading_date);
    await syncDailySalesForDates(admin as unknown as SupabaseClient, authUser.business_id, [sale.trading_date, ...dates]);

    await logAudit({
        businessId: authUser.business_id,
        tableName: 'ShiftSale',
        recordId: sale.shift_sale_id,
        action: 'UPDATE',
        changedBy: authUser.user_id,
        beforeValue: { approval_status: current },
        afterValue: { ...update, rows: (rows ?? []).length },
        reason: decision === 'approve' ? 'Sales entry approved' : `Sales entry rejected: ${reason}`,
    });

    // Who to tell. entered_by is a "User" row, which plain employees do not
    // have (it is left null for them); their login is on the Employee row.
    let enteredByUserId: string | null = sale.entered_by ?? null;
    if (!enteredByUserId && sale.entered_by_employee_id) {
        const { data: emp } = await admin
            .from('Employee')
            .select('user_id')
            .eq('employee_id', sale.entered_by_employee_id)
            .eq('business_id', authUser.business_id)
            .maybeSingle();
        enteredByUserId = emp?.user_id ?? null;
    }

    if (enteredByUserId && enteredByUserId !== authUser.user_id) {
        try {
            await createNotification({
                business_id: authUser.business_id,
                user_ids: [enteredByUserId],
                actor_id: authUser.user_id,
                type: decision === 'approve' ? 'SALES_APPROVED' : 'SALES_REJECTED',
                title: decision === 'approve' ? '✅ Sales approved' : '❌ Sales rejected — please fix',
                message: (() => {
                    const who = (rows ?? []).map((r: { operator_label?: string | null }) => r.operator_label).filter(Boolean).join(', ');
                    const clerks = who ? ` (${who})` : '';
                    return decision === 'approve'
                        ? `Your sales for ${sale.trading_date}${clerks} were approved.`
                        : `Your sales for ${sale.trading_date}${clerks} were sent back: ${reason}. Open the sales entry, fix it and resubmit.`;
                })(),
                entity_id: shiftId,
                entity_type: 'shift',
                link_url: `/employee/shifts?shiftId=${shiftId}`,
                supabaseClient: admin,
            });
        } catch (e) {
            console.error('[sales-approval] Employee notification failed:', e);
        }
    }

    return { ok: true, status, rows: (rows ?? []).length };
}
