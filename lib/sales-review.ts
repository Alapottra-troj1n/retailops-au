/* ============================================
   The owner's full edit of a staff Sales Entry (2026-11-26).

   The owner, or anyone with Sales Full access, opens the same form the
   employee used, with everything in it: change any clerk, add another
   clerk, remove one, add or remove receipt photos (read by AI), notes.

   Two ways to save:
     Save draft      → the changes are kept, nothing is approved. Waiting
                       clerks stay waiting, so the owner can fix Clerk 1,
                       save, then fix Clerk 2 and approve both together.
     Save & approve  → the changes are kept and every clerk the form showed
                       is approved: they count in the totals at once.

   This file only PLANS the writes (pure, tested in
   lib/__tests__/sales-review-plan.test.ts); lib/sales-review-server.ts
   carries them out.

   Safety:
     - Only the clerks the form loaded are touched (`loaded_ids`). A clerk the
       employee added while the owner was editing is left alone.
     - Each loaded clerk carries the updated_at it was read with. If the row
       changed since, the save is refused (409) rather than overwrite it.
     - A figure change on a clerk someone else entered is recorded as a
       correction (migration 061), keeping the employee's ORIGINAL figures
       even across several drafts.
   ============================================ */

import { readFigures } from './sales-engine';
import { checkClerkSafeDrop } from './sales-entry';
import { approvalStatusOf } from './sales-approval';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

export const MAX_REVIEW_PHOTOS = 4;

export interface ReviewClerkInput {
    shift_sale_id?: string | null;
    /** The row's updated_at when the form loaded it. */
    updated_at?: string | null;
    operator_label?: unknown;
    /** Cash picked up from the clerk: this is the cash sales figure. */
    safe_drop_total?: unknown;
    /** POS CASH Sales from a docket, "" when typed by hand. */
    pos_cash_sales?: unknown;
    eftpos_sales?: unknown;
    notes?: unknown;
}

export interface ReviewSaveInput {
    clerks: ReviewClerkInput[];
    /** Every clerk id the form opened with; one not sent back is removed. */
    loaded_ids: string[];
    image_paths: string[];
    approve: boolean;
}

export type ReviewPlan =
    | {
        ok: true;
        /** The task's own row is being removed: clear its link before anything else. */
        unlinkPrimary: string | null;
        updates: Array<{ id: string; patch: Row; before: Row }>;
        inserts: Row[];
        deletes: string[];
        photosToDelete: string[];
        /** A figure changed on a clerk someone else entered. */
        corrected: boolean;
        /** Labels of the clerks approved now. */
        approvedLabels: string[];
        /** Labels of the clerks whose figures, name, note or photos changed. */
        changedLabels: string[];
    }
    | { ok: false; status: number; error: string };

/** Parses the request body; null when it is not a save at all. */
export function parseReviewSave(body: unknown): ReviewSaveInput | null {
    if (!body || typeof body !== 'object') return null;
    const b = body as Row;
    if (!Array.isArray(b.clerks)) return null;
    const strings = (v: unknown) => (Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean) : []);
    return {
        clerks: b.clerks.filter((c: unknown) => c && typeof c === 'object') as ReviewClerkInput[],
        loaded_ids: strings(b.loaded_ids),
        image_paths: Array.from(new Set(strings(b.image_paths))),
        approve: b.approve === true,
    };
}

function photoPaths(row: Row | null | undefined): string[] {
    if (!row) return [];
    if (Array.isArray(row.image_paths) && row.image_paths.length > 0) return row.image_paths.filter(Boolean);
    return row.image_path ? [row.image_path] : [];
}

/** '' or missing → null; a number of 0 or more → rounded to the cent; anything else → NaN. */
function money(v: unknown): number | null {
    if (v === null || v === undefined || String(v).trim() === '') return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : NaN;
}

const cents = (v: unknown) => (v === null || v === undefined || v === '' ? null : Math.round(Number(v) * 100));
const sameMoney = (a: unknown, b: unknown) => cents(a) === cents(b);
const cleanNote = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 1000) : null);

export function planReviewSave(args: {
    rows: Row[];
    input: ReviewSaveInput;
    itemId: string;
    threshold: number;
    reviewerId: string;
    now: string;
    /** What every new clerk row carries: business, shift, trading date, employee. */
    insertBase: Row;
}): ReviewPlan {
    const { rows, input, itemId, threshold, reviewerId, now, insertBase } = args;
    const byId = new Map(rows.map((r) => [String(r.shift_sale_id), r]));
    const primary = rows.find((r) => r.checklist_item_id === itemId) ?? null;

    if (input.image_paths.length > MAX_REVIEW_PHOTOS) return { ok: false, status: 400, error: `Up to ${MAX_REVIEW_PHOTOS} photos per entry.` };

    // Blank new rows (nothing typed) are skipped, as the employee's form does.
    const sent = input.clerks.filter((c) => {
        if (c.shift_sale_id) return true;
        return [c.safe_drop_total, c.pos_cash_sales, c.eftpos_sales].some((v) => v !== null && v !== undefined && String(v).trim() !== '');
    });

    // Parse and check every clerk first: a bad row means nothing is written.
    const parsed: Array<{ input: ReviewClerkInput; row: Row | null; label: string; fields: Row }> = [];
    for (const [index, c] of sent.entries()) {
        const label = (typeof c.operator_label === 'string' ? c.operator_label.trim() : '').slice(0, 120) || `Clerk ${index + 1}`;
        let row: Row | null = null;
        if (c.shift_sale_id) {
            row = byId.get(String(c.shift_sale_id)) ?? null;
            if (!row || !input.loaded_ids.includes(String(c.shift_sale_id))) {
                return { ok: false, status: 409, error: 'A clerk on this entry was removed while you were editing. Close it and open it again.' };
            }
            if (c.updated_at !== undefined && String(row.updated_at ?? '') !== String(c.updated_at ?? '')) {
                return { ok: false, status: 409, error: `${row.operator_label || label} was changed while you were editing. Close the entry and open it again to see the latest figures.` };
            }
        }
        const pos = money(c.pos_cash_sales);
        const drop = money(c.safe_drop_total);
        const card = money(c.eftpos_sales);
        if ([pos, drop, card].some((v) => Number.isNaN(v))) return { ok: false, status: 400, error: `Enter amounts of $0 or more for ${label}.` };
        if (drop === null && card === null) return { ok: false, status: 400, error: `Enter cash, card, or both for ${label}.` };

        const check = checkClerkSafeDrop({ operator_label: label, pos_cash_sales: drop === null ? null : pos, safe_drop_total: drop }, threshold);
        const figures = readFigures({
            cash_sales: drop === null ? null : check.counted_cash,
            eftpos_sales: card,
            safe_drop_total: drop,
        }) as unknown as Row;
        parsed.push({
            input: c,
            row,
            label,
            fields: {
                ...figures,
                drawer_variance: check.difference,
                variance_flagged: check.flagged,
                operator_label: label,
                notes: cleanNote(c.notes),
            },
        });
    }

    const sentIds = new Set(parsed.flatMap((p) => (p.row ? [String(p.row.shift_sale_id)] : [])));
    const deletes = input.loaded_ids.filter((id) => byId.has(id) && !sentIds.has(id));
    // Clerks the form never saw (added by the employee meanwhile) stay as they are.
    const untouched = rows.filter((r) => !input.loaded_ids.includes(String(r.shift_sale_id)));
    if (parsed.length === 0 && untouched.length === 0) {
        return { ok: false, status: 400, error: 'Keep at least one clerk. To discard the whole entry, use Delete instead.' };
    }

    // Photos: every clerk written now carries the photos on screen. A photo
    // that only a clerk the form never saw still uses is kept.
    const paths = input.image_paths;
    const photosSame = (row: Row) => {
        const had = photoPaths(row);
        return had.length === paths.length && had.every((p) => paths.includes(p));
    };
    const photoFields = {
        source: paths.length > 0 ? 'image' : 'manual',
        image_bucket: paths.length > 0 ? 'sales-dockets' : null,
        image_path: paths[0] ?? null,
        image_paths: paths,
    };
    const approval = {
        approval_status: 'approved',
        approval_decided_by: reviewerId,
        approval_decided_at: now,
        rejection_reason: null,
    };

    // The task's own row is going: its role passes to the first clerk kept.
    const primaryGoing = !!primary && deletes.includes(String(primary.shift_sale_id));
    let heirAssigned = !primary || !primaryGoing;
    const updates: Array<{ id: string; patch: Row; before: Row }> = [];
    const inserts: Row[] = [];
    const approvedLabels: string[] = [];
    const changedLabels: string[] = [];
    let corrected = false;

    for (const p of parsed) {
        if (p.row) {
            const row = p.row;
            const figureChanged = !sameMoney(p.fields.cash_sales, row.cash_sales) || !sameMoney(p.fields.eftpos_sales, row.eftpos_sales);
            const changed = figureChanged
                || p.label !== (row.operator_label ?? '')
                || !sameMoney(p.fields.safe_drop_total ?? 0, row.safe_drop_total ?? 0)
                || !sameMoney(p.fields.drawer_variance, row.drawer_variance)
                || (p.fields.notes ?? null) !== (row.notes ?? null)
                || !photosSame(row);
            const approveNow = input.approve && approvalStatusOf(row) !== 'approved';
            const takesTask = !heirAssigned;
            if (!changed && !approveNow && !takesTask) continue;

            const patch: Row = {};
            if (changed) {
                Object.assign(patch, p.fields, photoFields, { updated_at: now, edit_count: (Number(row.edit_count) || 0) + 1 });
                changedLabels.push(p.label);
                // A correction of someone else's figures; the originals are the
                // employee's, kept from the first correction on.
                const ownRow = row.entered_by === reviewerId && !row.corrected_from;
                if (figureChanged && !ownRow) {
                    corrected = true;
                    Object.assign(patch, {
                        corrected_by: reviewerId,
                        corrected_at: now,
                        corrected_from: row.corrected_from ?? { cash_sales: Number(row.cash_sales) || 0, eftpos_sales: Number(row.eftpos_sales) || 0 },
                    });
                }
            }
            if (approveNow) {
                Object.assign(patch, approval);
                approvedLabels.push(p.label);
            }
            if (takesTask) {
                patch.checklist_item_id = itemId;
                heirAssigned = true;
            }
            if (!patch.updated_at) patch.updated_at = now;
            updates.push({ id: String(row.shift_sale_id), patch, before: row });
        } else {
            const takesTask = !heirAssigned;
            if (takesTask) heirAssigned = true;
            changedLabels.push(p.label);
            if (input.approve) approvedLabels.push(p.label);
            inserts.push({
                ...insertBase,
                register_number: null,
                shift_number: null,
                shift_identifier: null,
                receipt_number: null,
                ...p.fields,
                ...photoFields,
                ...(input.approve ? approval : { approval_status: 'pending', approval_decided_by: null, approval_decided_at: null, rejection_reason: null }),
                reviewed_by: reviewerId,
                reviewed_at: now,
                entered_by: reviewerId,
                submitted_at: now,
                checklist_item_id: takesTask ? itemId : null,
            });
        }
    }

    // Removing the task's row with nothing in the form to take its place:
    // a clerk the form never saw takes it.
    if (!heirAssigned) {
        const heir = untouched[0];
        if (!heir) return { ok: false, status: 400, error: 'Keep at least one clerk. To discard the whole entry, use Delete instead.' };
        updates.push({ id: String(heir.shift_sale_id), patch: { checklist_item_id: itemId }, before: heir });
    }

    if (updates.length === 0 && inserts.length === 0 && deletes.length === 0) {
        return { ok: false, status: 400, error: input.approve ? 'Every clerk is already approved and nothing has changed.' : 'Nothing has changed since you last saved.' };
    }

    const keep = new Set([...paths, ...untouched.flatMap((r) => photoPaths(r))]);
    const loadedRows = input.loaded_ids.map((id) => byId.get(id)).filter((r): r is Row => !!r);
    const photosToDelete = Array.from(new Set(loadedRows.flatMap((r) => photoPaths(r)))).filter((p) => !keep.has(p));

    return {
        ok: true,
        unlinkPrimary: primaryGoing && primary ? String(primary.shift_sale_id) : null,
        updates,
        inserts,
        deletes,
        photosToDelete,
        corrected,
        approvedLabels,
        changedLabels,
    };
}
