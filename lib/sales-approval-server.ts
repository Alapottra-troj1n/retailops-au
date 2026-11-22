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
import { getSalesVarianceThreshold, shiftClerkRows, syncSalesTaskStatus } from './sales-entry-server';
import { checkClerkSafeDrop, clerkFiguresFromRow } from './sales-entry';
import { deleteFile } from './storage';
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

    // The task follows its clerks: 'done' once every clerk is entered and
    // approved; a clerk sent back puts it back on the person's list (and
    // blocks a clock-out not yet made).
    await syncSalesTaskStatus({ client: admin, businessId: authUser.business_id, shiftId, itemId, actorUserId: authUser.user_id });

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

/* ── The owner's own Edit / Delete on a SENT-BACK entry (2026-11-13) ────────
   Owner's rules:
     Edit   → the owner corrects the figures and approves in one step: the
              clerks count straight away and the employee's task closes.
     Delete → the sent-back clerks are discarded; the task goes back to
              "not submitted" and the employee enters them again.
   Only clerks currently sent back are touched; approved or waiting clerks on
   the same shift keep their state.

   2026-11-22: the same Edit also works on a WAITING entry, before approving
   it (from: 'pending'): the owner, or someone with Sales Full access,
   corrects the figures and approves in one step. Only the waiting clerks are
   touched, and a change is recorded as a correction (migration 061), as it is
   for sent-back ones. */

type OwnerActionResult = { ok: true; rows: number } | { ok: false; status: number; error: string };

/** Which clerks an Edit acts on: the ones sent back, or the ones waiting. */
export type EditableSalesState = 'rejected' | 'pending';

async function loadClerksIn(authUser: AuthUser, shiftId: string, itemId: string, from: EditableSalesState) {
    const admin = createAdminClient();
    const { data: item } = await admin
        .from('ShiftChecklistItem')
        .select('checklist_item_id, shift_id, item_type')
        .eq('checklist_item_id', itemId)
        .eq('shift_id', shiftId)
        .eq('business_id', authUser.business_id)
        .maybeSingle();
    if (!item || item.item_type !== SALES_ENTRY_ITEM_TYPE) return { admin, error: { ok: false as const, status: 404, error: 'Sales entry not found.' } };
    const rows = (await shiftClerkRows(admin, shiftId, itemId)).filter((r) => r.business_id === authUser.business_id);
    const sentBack = rows.filter((r) => approvalStatusOf(r) === from);
    if (sentBack.length === 0) {
        const error = from === 'pending'
            ? 'Nothing on this sales entry is waiting for approval. It may have just been approved or sent back.'
            : 'Nothing on this sales entry is sent back.';
        return { admin, error: { ok: false as const, status: 409, error } };
    }
    return { admin, rows, sentBack, error: null };
}

/** The login of the employee who entered the sales (entered_by is null for plain employees). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function enteredByLogin(admin: ReturnType<typeof createAdminClient>, businessId: string, row: Record<string, any>): Promise<string | null> {
    if (row.entered_by) return row.entered_by;
    if (!row.entered_by_employee_id) return null;
    const { data: emp } = await admin.from('Employee').select('user_id').eq('employee_id', row.entered_by_employee_id).eq('business_id', businessId).maybeSingle();
    return emp?.user_id ?? null;
}

export async function ownerFixAndApprove(args: {
    authUser: AuthUser;
    shiftId: string;
    itemId: string;
    clerks: Array<{ shift_sale_id: string; cash_sales: unknown; eftpos_sales: unknown; notes?: unknown }>;
    /** Sent-back clerks (default), or waiting ones: Edit before approving. */
    from?: EditableSalesState;
}): Promise<OwnerActionResult> {
    const { authUser, shiftId, itemId } = args;
    const from: EditableSalesState = args.from ?? 'rejected';
    const loaded = await loadClerksIn(authUser, shiftId, itemId, from);
    if (loaded.error) return loaded.error;
    const { admin, sentBack } = loaded;

    const byId = new Map(sentBack.map((r) => [r.shift_sale_id, r]));
    const edits = args.clerks.filter((c) => byId.has(c.shift_sale_id));
    if (edits.length === 0) return { ok: false, status: 400, error: from === 'pending' ? 'Send the waiting clerks to approve.' : 'Send the sent-back clerks to correct.' };

    const toMoney = (v: unknown): number | null => {
        if (v === null || v === undefined || String(v).trim() === '') return null;
        const n = Number(v);
        return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : NaN;
    };

    const threshold = await getSalesVarianceThreshold(admin, authUser.business_id);
    const now = new Date().toISOString();
    let saved = 0;
    let anyCorrected = false;
    for (const edit of edits) {
        const before = byId.get(edit.shift_sale_id)!;
        const cash = toMoney(edit.cash_sales);
        const card = toMoney(edit.eftpos_sales);
        if (Number.isNaN(cash) || Number.isNaN(card)) return { ok: false, status: 400, error: `Enter amounts of $0 or more for ${before.operator_label}.` };
        if (cash === null && card === null) return { ok: false, status: 400, error: `Enter cash, card, or both for ${before.operator_label}.` };

        // Cash sales is the safe drop. When a docket was read, keep its POS cash
        // and re-check the drop against it, as the employee's submit does.
        const { pos_cash_sales: pos, safe_drop_total: drop } = clerkFiguresFromRow(before);
        const newCash = cash ?? 0;
        const check = drop !== null || pos !== null
            ? checkClerkSafeDrop({ operator_label: before.operator_label || 'Clerk', pos_cash_sales: drop !== null ? pos : null, safe_drop_total: newCash }, threshold)
            : null;

        // A real correction (a figure changed) is recorded as one, with the
        // employee's original figures (migration 061). Approving the figures
        // unchanged is just an approval.
        const oldCash = Number(before.cash_sales) || 0;
        const oldCard = Number(before.eftpos_sales) || 0;
        const newCard = card ?? 0;
        const corrected = Math.abs(oldCash - newCash) >= 0.005 || Math.abs(oldCard - newCard) >= 0.005;
        if (corrected) anyCorrected = true;
        const correction = corrected
            ? { corrected_by: authUser.user_id, corrected_at: now, corrected_from: { cash_sales: oldCash, eftpos_sales: oldCard } }
            : {};

        const write = (withCorrection: boolean) => admin
            .from('ShiftSale')
            .update({
                ...(withCorrection ? correction : {}),
                cash_sales: newCash,
                eftpos_sales: newCard,
                ...(drop !== null ? { safe_drop_total: newCash, drawer_variance: check?.difference ?? null, variance_flagged: !!check?.flagged } : {}),
                ...(edit.notes !== undefined ? { notes: typeof edit.notes === 'string' && edit.notes.trim() ? edit.notes.trim().slice(0, 1000) : null } : {}),
                approval_status: 'approved',
                approval_decided_by: authUser.user_id,
                approval_decided_at: now,
                rejection_reason: null,
                updated_at: now,
            })
            .eq('shift_sale_id', edit.shift_sale_id)
            .eq('business_id', authUser.business_id)
            // Still in the state it was read in: a clerk the employee resubmitted,
            // or someone else decided, meanwhile is left alone.
            .eq('approval_status', from);
        let { error } = await write(true);
        // Before migration 061: save the correction without the note.
        if (error && corrected && /corrected_/.test(error.message || '')) ({ error } = await write(false));
        if (error) return { ok: false, status: 400, error: error.message };
        saved++;
    }

    await syncSalesTaskStatus({ client: admin, businessId: authUser.business_id, shiftId, itemId, actorUserId: authUser.user_id });
    await syncDailySalesForDates(admin as unknown as SupabaseClient, authUser.business_id, sentBack.map((r) => r.trading_date));

    await logAudit({
        businessId: authUser.business_id,
        tableName: 'ShiftSale',
        recordId: edits[0].shift_sale_id,
        action: 'UPDATE',
        changedBy: authUser.user_id,
        beforeValue: { clerks: edits.map((e) => { const b = byId.get(e.shift_sale_id)!; return { operator_label: b.operator_label, cash_sales: b.cash_sales, eftpos_sales: b.eftpos_sales, approval_status: from }; }) },
        afterValue: { clerks: edits.map((e) => ({ operator_label: byId.get(e.shift_sale_id)!.operator_label, cash_sales: e.cash_sales, eftpos_sales: e.eftpos_sales, approval_status: 'approved' })) },
        reason: from === 'pending'
            ? (anyCorrected ? 'Waiting sales edited and approved' : 'Waiting sales approved from the edit sheet')
            : 'Sent-back sales corrected and approved',
    });

    const login = await enteredByLogin(admin, authUser.business_id, sentBack[0]);
    if (login && login !== authUser.user_id) {
        try {
            const who = edits.map((e) => byId.get(e.shift_sale_id)!.operator_label).filter(Boolean).join(', ');
            await createNotification({
                business_id: authUser.business_id,
                user_ids: [login],
                actor_id: authUser.user_id,
                type: 'SALES_APPROVED',
                title: anyCorrected || from === 'rejected' ? '✅ Sales corrected and approved' : '✅ Sales approved',
                message: `Your sales for ${sentBack[0].trading_date}${who ? ` (${who})` : ''} were ${anyCorrected || from === 'rejected' ? 'corrected and approved' : 'approved'}. Nothing more to do.`,
                entity_id: shiftId,
                entity_type: 'shift',
                link_url: `/employee/shifts?shiftId=${shiftId}`,
                supabaseClient: admin,
            });
        } catch (e) {
            console.error('[sales-approval] Employee notification failed:', e);
        }
    }
    return { ok: true, rows: saved };
}

export async function ownerDiscardSentBack(args: { authUser: AuthUser; shiftId: string; itemId: string }): Promise<OwnerActionResult> {
    const { authUser, shiftId, itemId } = args;
    const loaded = await loadClerksIn(authUser, shiftId, itemId, 'rejected');
    if (loaded.error) return loaded.error;
    const { admin, rows, sentBack } = loaded;

    const gone = new Set(sentBack.map((r) => r.shift_sale_id));
    const survivors = rows.filter((r) => !gone.has(r.shift_sale_id));
    const ownRow = rows.find((r) => r.checklist_item_id === itemId);

    // The task's own row names the entry; if it is going and other clerks stay,
    // hand that role to one of them first so they remain part of the task.
    if (ownRow && gone.has(ownRow.shift_sale_id) && survivors.length > 0) {
        const heir = survivors[0];
        const { error: unlinkError } = await admin.from('ShiftSale').update({ checklist_item_id: null }).eq('shift_sale_id', ownRow.shift_sale_id);
        if (unlinkError) return { ok: false, status: 400, error: unlinkError.message };
        const { error: heirError } = await admin.from('ShiftSale').update({ checklist_item_id: itemId }).eq('shift_sale_id', heir.shift_sale_id);
        if (heirError) return { ok: false, status: 400, error: heirError.message };
    }

    // Unlink the task first (its shift_sale_id may point at a row being removed).
    await admin.from('ShiftChecklistItem').update({ shift_sale_id: null }).eq('checklist_item_id', itemId).eq('shift_id', shiftId);
    const { error } = await admin
        .from('ShiftSale')
        .delete()
        .in('shift_sale_id', [...gone])
        .eq('business_id', authUser.business_id);
    if (error) return { ok: false, status: 400, error: error.message };

    // Photos no surviving clerk still uses.
    const kept = new Set(survivors.flatMap((r) => (Array.isArray(r.image_paths) ? r.image_paths : r.image_path ? [r.image_path] : [])));
    const drop = new Set(sentBack.flatMap((r) => (Array.isArray(r.image_paths) ? r.image_paths : r.image_path ? [r.image_path] : [])).filter((p: string) => !kept.has(p)));
    await Promise.all([...drop].map((p) => deleteFile('sales-dockets', p).catch((e) => console.warn('[sales-approval] Discarded photo not removed:', e?.message))));

    // Back to "not submitted" for the clerks removed.
    await syncSalesTaskStatus({ client: admin, businessId: authUser.business_id, shiftId, itemId, actorUserId: authUser.user_id });
    await syncDailySalesForDates(admin as unknown as SupabaseClient, authUser.business_id, sentBack.map((r) => r.trading_date));

    await logAudit({
        businessId: authUser.business_id,
        tableName: 'ShiftSale',
        recordId: sentBack[0].shift_sale_id,
        action: 'DELETE',
        changedBy: authUser.user_id,
        beforeValue: { clerks: sentBack.map((r) => ({ operator_label: r.operator_label, cash_sales: r.cash_sales, eftpos_sales: r.eftpos_sales, rejection_reason: r.rejection_reason })) },
        reason: 'Sent-back sales discarded; the employee re-enters them',
    });

    const login = await enteredByLogin(admin, authUser.business_id, sentBack[0]);
    if (login && login !== authUser.user_id) {
        try {
            const who = sentBack.map((r) => r.operator_label).filter(Boolean).join(', ');
            await createNotification({
                business_id: authUser.business_id,
                user_ids: [login],
                actor_id: authUser.user_id,
                type: 'SALES_REJECTED',
                title: '🧾 Please enter your sales again',
                message: `The sent-back sales for ${sentBack[0].trading_date}${who ? ` (${who})` : ''} were removed. Open My Shifts and enter them again.`,
                entity_id: shiftId,
                entity_type: 'shift',
                link_url: `/employee/shifts?shiftId=${shiftId}`,
                supabaseClient: admin,
            });
        } catch (e) {
            console.error('[sales-approval] Employee notification failed:', e);
        }
    }
    return { ok: true, rows: sentBack.length };
}
