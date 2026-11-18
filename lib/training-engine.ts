import type { SupabaseClient } from '@supabase/supabase-js';
import { loadCandidates } from '@/lib/staff-messages';
import { createNotification } from '@/lib/notifications';
import {
    DEFAULT_CATEGORIES,
    addDays,
    isForRole,
    type TrainingAssignment,
    type TrainingCategory,
    type TrainingItem,
    type TrainingPack,
    type TrainingPerson,
} from '@/lib/training-rules';

export * from '@/lib/training-rules';
import { validateItemInput as validateItemFields } from '@/lib/training-rules';
import { isRichText, richTextIsEmpty } from '@/lib/training-rich-text';
import { sanitizeTrainingHtml } from '@/lib/training-html';

/**
 * The server's item validation: the shared rules, then the guide/notes HTML
 * cleaned to the allow-list before it can be saved (lib/training-html.ts).
 * Every save route imports this one, not the client-safe version.
 */
export function validateItemInput(raw: unknown): ReturnType<typeof validateItemFields> {
    const parsed = validateItemFields(raw);
    if (!parsed.ok) return parsed;
    const value = parsed.value;
    // Anything with a tag in it is treated as HTML and cleaned, whether or not
    // it starts like the editor's output; the result is made recognisable to
    // the viewer (isRichText) so it is never shown as raw markup.
    if (value.steps && value.content_type !== 'checklist' && (isRichText(value.steps) || /<[a-z!/]/i.test(value.steps))) {
        let clean = sanitizeTrainingHtml(value.steps);
        if (clean && !isRichText(clean)) clean = `<div>${clean}</div>`;
        value.steps = richTextIsEmpty(clean) ? null : clean;
        if (value.content_type === 'quick_guide' && !value.steps && !value.url) {
            return { ok: false, error: 'Write the guide, or paste a link to it.' };
        }
    }
    return parsed;
}

/*
 * Training & SOP Hub — database side (migration 050). Every function takes the
 * caller's business_id from the session and scopes every query to it; the
 * routes use the admin client, so that scoping is the tenant boundary.
 */

// `*` rather than a column list: migration 055 adds columns (quiz, refreshers,
// auto-assign), and naming them here would break every training read on a
// database it has not reached yet. The types mark those columns optional.
const ITEM_COLUMNS = '*';
const ASSIGNMENT_COLUMNS = '*';

/** The business's categories, seeding the defaults (PDF §11) the first time. */
export async function ensureCategories(db: SupabaseClient, businessId: string): Promise<TrainingCategory[]> {
    const read = () => db
        .from('TrainingCategory')
        .select('category_id, name, sort_order')
        .eq('business_id', businessId)
        .order('sort_order')
        .order('name');

    const { data, error } = await read();
    if (error) throw error;
    if ((data ?? []).length > 0) return data as TrainingCategory[];

    // Two first visits at once both see none; the unique (business, name)
    // index turns the second insert into a no-op instead of duplicates.
    const { error: seedError } = await db.from('TrainingCategory').upsert(
        DEFAULT_CATEGORIES.map((name, i) => ({ business_id: businessId, name, sort_order: i })),
        { onConflict: 'business_id,name', ignoreDuplicates: true }
    );
    if (seedError) console.error('[training] seeding categories failed:', seedError.message);

    const again = await read();
    if (again.error) throw again.error;
    return (again.data ?? []) as TrainingCategory[];
}

export async function loadItems(db: SupabaseClient, businessId: string): Promise<TrainingItem[]> {
    const { data, error } = await db
        .from('TrainingItem')
        .select(ITEM_COLUMNS)
        .eq('business_id', businessId)
        .order('title');
    if (error) throw error;
    return (data ?? []) as TrainingItem[];
}

export async function loadPacks(db: SupabaseClient, businessId: string): Promise<TrainingPack[]> {
    const [packs, links] = await Promise.all([
        db.from('TrainingPack')
            .select('*')
            .eq('business_id', businessId)
            .order('name'),
        db.from('TrainingPackItem')
            .select('pack_id, item_id, sort_order')
            .eq('business_id', businessId)
            .order('sort_order'),
    ]);
    if (packs.error) throw packs.error;
    if (links.error) throw links.error;

    const itemsByPack = new Map<string, string[]>();
    for (const l of (links.data ?? []) as Array<{ pack_id: string; item_id: string }>) {
        itemsByPack.set(l.pack_id, [...(itemsByPack.get(l.pack_id) ?? []), l.item_id]);
    }
    return ((packs.data ?? []) as Array<Omit<TrainingPack, 'item_ids'> & Record<string, unknown>>).map(p => ({
        pack_id: p.pack_id,
        name: p.name,
        description: p.description,
        roles: p.roles,
        custom_role_ids: p.custom_role_ids,
        is_active: p.is_active,
        auto_assign: p.auto_assign ?? false,
        auto_due_days: p.auto_due_days ?? null,
        item_ids: itemsByPack.get(p.pack_id) ?? [],
    }));
}

export async function loadAssignments(
    db: SupabaseClient,
    businessId: string,
    filter?: { employee_id?: string }
): Promise<TrainingAssignment[]> {
    let q = db.from('TrainingAssignment').select(ASSIGNMENT_COLUMNS).eq('business_id', businessId);
    if (filter?.employee_id) q = q.eq('employee_id', filter.employee_id);
    const { data, error } = await q.order('assigned_date', { ascending: false });
    if (error) throw error;
    return (data ?? []) as TrainingAssignment[];
}

export interface StaffMember extends TrainingPerson {
    user_id: string;
    name: string;
    role_label: string;
}

const ROLE_LABEL: Record<string, string> = { manager: 'Manager', supervisor: 'Supervisor', employee: 'Employee', custom: 'Custom role' };

/**
 * Everyone who can be given training: active staff with a login (owners
 * excluded) — the same people Announcements can reach.
 */
export async function loadStaff(db: SupabaseClient, businessId: string): Promise<StaffMember[]> {
    const candidates = await loadCandidates(db, businessId);
    if (candidates.length === 0) return [];

    const { data, error } = await db
        .from('Employee')
        .select('employee_id, first_name, last_name, role_title')
        .eq('business_id', businessId)
        .in('employee_id', candidates.map(c => c.employee_id));
    if (error) throw error;

    const byId = new Map((data ?? []).map((e: { employee_id: string; first_name: string | null; last_name: string | null; role_title: string | null }) => [e.employee_id, e]));
    return candidates
        .map(c => {
            const e = byId.get(c.employee_id);
            return {
                ...c,
                name: [e?.first_name, e?.last_name].filter(Boolean).join(' ').trim() || 'Unnamed',
                role_label: e?.role_title || ROLE_LABEL[c.role] || 'Staff',
            };
        })
        .sort((a, b) => a.name.localeCompare(b.name));
}

/** The one person, as the role rules see them, or null if they cannot take training. */
export async function loadPerson(db: SupabaseClient, businessId: string, employeeId: string): Promise<TrainingPerson | null> {
    const all = await loadCandidates(db, businessId);
    return all.find(c => c.employee_id === employeeId) ?? null;
}

/** The custom roles an item or pack can be aimed at. */
export async function loadCustomRoles(db: SupabaseClient, businessId: string): Promise<{ role_id: string; name: string }[]> {
    const { data, error } = await db
        .from('CustomRole')
        .select('role_id, name')
        .eq('business_id', businessId)
        .eq('is_active', true)
        .order('name');
    if (error) throw error;
    return (data ?? []) as { role_id: string; name: string }[];
}

/** Drops any id that is not one of this business's rows. */
export async function keepOwnIds(
    db: SupabaseClient,
    businessId: string,
    table: string,
    pkColumn: string,
    ids: string[]
): Promise<string[]> {
    if (ids.length === 0) return [];
    const { data, error } = await db.from(table).select(pkColumn).eq('business_id', businessId).in(pkColumn, ids);
    if (error) throw error;
    const own = new Set(((data ?? []) as unknown as Record<string, string>[]).map(r => r[pkColumn]));
    return ids.filter(id => own.has(id));
}

/**
 * Creates one assignment per person per item. Someone who already has the item
 * is skipped, not duplicated (unique item+employee). Returns how many were new.
 */
export async function assignItems(
    db: SupabaseClient,
    params: {
        businessId: string;
        itemIds: string[];
        employeeIds: string[];
        dueDate: string | null;
        /** Null for an auto-assigned pack (no person did it). */
        assignedBy: string | null;
        assignedDate: string;
        packId?: string | null;
    }
): Promise<{ created: number; skipped: number; byEmployee: Map<string, number> }> {
    const rows = params.itemIds.flatMap(item_id => params.employeeIds.map(employee_id => ({
        business_id: params.businessId,
        item_id,
        employee_id,
        pack_id: params.packId ?? null,
        assigned_date: params.assignedDate,
        due_date: params.dueDate,
        assigned_by: params.assignedBy,
    })));
    if (rows.length === 0) return { created: 0, skipped: 0, byEmployee: new Map() };

    const { data, error } = await db
        .from('TrainingAssignment')
        .upsert(rows, { onConflict: 'item_id,employee_id', ignoreDuplicates: true })
        .select('assignment_id, employee_id');
    if (error) throw error;
    const byEmployee = new Map<string, number>();
    for (const r of (data ?? []) as Array<{ employee_id: string }>) {
        byEmployee.set(r.employee_id, (byEmployee.get(r.employee_id) ?? 0) + 1);
    }
    const created = (data ?? []).length;
    return { created, skipped: rows.length - created, byEmployee };
}

// ── Notifications ──────────────────────────────────────────────────────────

/**
 * "You have new training" — one push per person, however many items they got.
 * Never throws: an assignment must not fail because a phone could not be told.
 */
export async function notifyAssigned(
    db: SupabaseClient,
    businessId: string,
    byEmployee: Map<string, number>,
    actorId: string | null
): Promise<void> {
    if (byEmployee.size === 0) return;
    try {
        const { data } = await db
            .from('Employee')
            .select('employee_id, user_id')
            .eq('business_id', businessId)
            .in('employee_id', [...byEmployee.keys()]);
        // Grouped by count so each distinct message is one call.
        const groups = new Map<number, string[]>();
        for (const e of (data ?? []) as Array<{ employee_id: string; user_id: string | null }>) {
            if (!e.user_id) continue;
            const n = byEmployee.get(e.employee_id) ?? 0;
            if (n > 0) groups.set(n, [...(groups.get(n) ?? []), e.user_id]);
        }
        for (const [n, userIds] of groups) {
            await createNotification({
                business_id: businessId,
                user_ids: userIds,
                actor_id: actorId,
                type: 'TRAINING_ASSIGNED',
                title: 'New training',
                message: n === 1 ? 'You have a new training item to complete.' : `You have ${n} new training items to complete.`,
                entity_type: 'training',
                party_user_ids: userIds,
            });
        }
    } catch (err) {
        console.error('[training] assignment notification failed:', err);
    }
}

// ── Completion history (migration 055) ─────────────────────────────────────

/**
 * Keeps a copy of a completion. The assignment row only holds the latest, so a
 * refresher would otherwise overwrite the earlier proof. Never throws — before
 * migration 055 there is no table, and completing must still work.
 */
export async function recordCompletion(
    db: SupabaseClient,
    row: { business_id: string; assignment_id: string; item_id: string; employee_id: string; completed_at: string; item_version: string | null; quiz_score: number | null }
): Promise<void> {
    const { error } = await db.from('TrainingCompletion').insert(row);
    if (error) console.error('[training] completion history not written:', error.message);
}

/** Mirrors a sign-off (or its undoing) onto the history row for the same completion. Never throws. */
export async function mirrorSignoff(
    db: SupabaseClient,
    businessId: string,
    assignmentId: string,
    completedAt: string | null,
    signedOffBy: string | null,
    signedOffAt: string | null
): Promise<void> {
    if (!completedAt) return;
    const { error } = await db
        .from('TrainingCompletion')
        .update({ signed_off_by: signedOffBy, signed_off_at: signedOffAt })
        .eq('business_id', businessId)
        .eq('assignment_id', assignmentId)
        .eq('completed_at', completedAt);
    if (error) console.error('[training] completion history sign-off not mirrored:', error.message);
}

// ── Auto-assign (migration 055) ────────────────────────────────────────────

/**
 * Gives every active auto-assign pack to the people in its roles who have not
 * had it yet (PDF §13 "automatic assignment when a new staff member is added
 * to a role"). TrainingPackEnrolment records who has had each pack, so a pack
 * is given once per person: un-assigning part of it is not undone here, and a
 * person who leaves the role keeps what they were given.
 *
 * Runs when the hub or My Training loads, after a pack is saved, and from the
 * reminder cron — so someone added to a role gets the pack the next time any
 * of those happens. `onlyEmployeeId` limits it to one person (My Training).
 *
 * Never throws: it is a background tidy-up, and before migration 055 there are
 * no auto-assign columns at all.
 */
export async function syncAutoAssignments(
    db: SupabaseClient,
    businessId: string,
    today: string,
    opts: { onlyEmployeeId?: string; notify?: boolean } = {}
): Promise<{ created: number }> {
    try {
        const packs = (await loadPacks(db, businessId)).filter(p => p.auto_assign && p.is_active && p.item_ids.length > 0);
        if (packs.length === 0) return { created: 0 };

        let people = await loadCandidates(db, businessId);
        if (opts.onlyEmployeeId) people = people.filter(p => p.employee_id === opts.onlyEmployeeId);
        if (people.length === 0) return { created: 0 };

        const [{ data: enrolled, error: enrolError }, { data: activeItems, error: itemError }] = await Promise.all([
            db.from('TrainingPackEnrolment').select('pack_id, employee_id').eq('business_id', businessId).in('pack_id', packs.map(p => p.pack_id)),
            db.from('TrainingItem').select('item_id').eq('business_id', businessId).eq('is_active', true),
        ]);
        if (enrolError) throw enrolError;
        if (itemError) throw itemError;
        const done = new Set(((enrolled ?? []) as Array<{ pack_id: string; employee_id: string }>).map(e => `${e.pack_id}:${e.employee_id}`));
        const active = new Set(((activeItems ?? []) as Array<{ item_id: string }>).map(i => i.item_id));

        let created = 0;
        const byEmployee = new Map<string, number>();
        for (const pack of packs) {
            const newcomers = people.filter(p => !done.has(`${pack.pack_id}:${p.employee_id}`) && isForRole(pack, p));
            if (newcomers.length === 0) continue;
            const itemIds = pack.item_ids.filter(id => active.has(id));

            // Enrol first: if two syncs race, the primary key lets only one of
            // them through, and that one does the assigning.
            const { data: claimed, error: claimError } = await db
                .from('TrainingPackEnrolment')
                .upsert(newcomers.map(p => ({ pack_id: pack.pack_id, employee_id: p.employee_id, business_id: businessId })),
                    { onConflict: 'pack_id,employee_id', ignoreDuplicates: true })
                .select('employee_id');
            if (claimError) throw claimError;
            const mine = ((claimed ?? []) as Array<{ employee_id: string }>).map(c => c.employee_id);
            if (mine.length === 0 || itemIds.length === 0) continue;

            const result = await assignItems(db, {
                businessId,
                itemIds,
                employeeIds: mine,
                dueDate: pack.auto_due_days ? addDays(today, pack.auto_due_days) : null,
                assignedBy: null,
                assignedDate: today,
                packId: pack.pack_id,
            });
            created += result.created;
            for (const [id, n] of result.byEmployee) byEmployee.set(id, (byEmployee.get(id) ?? 0) + n);
        }

        if (opts.notify !== false) await notifyAssigned(db, businessId, byEmployee, null);
        return { created };
    } catch (err) {
        console.error('[training] auto-assign sync failed:', err instanceof Error ? err.message : err);
        return { created: 0 };
    }
}
