import type { SupabaseClient } from '@supabase/supabase-js';
import { loadCandidates } from '@/lib/staff-messages';
import {
    DEFAULT_CATEGORIES,
    type TrainingAssignment,
    type TrainingCategory,
    type TrainingItem,
    type TrainingPack,
    type TrainingPerson,
} from '@/lib/training-rules';

export * from '@/lib/training-rules';

/*
 * Training & SOP Hub — database side (migration 050). Every function takes the
 * caller's business_id from the session and scopes every query to it; the
 * routes use the admin client, so that scoping is the tenant boundary.
 */

const ITEM_COLUMNS =
    'item_id, title, category_id, content_type, source, url, description, steps, roles, custom_role_ids, estimated_minutes, version, requires_signoff, is_active, created_at, updated_at';
const ASSIGNMENT_COLUMNS =
    'assignment_id, item_id, employee_id, pack_id, assigned_date, due_date, status, completed_at, assigned_by, signed_off_by, signed_off_at';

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
            .select('pack_id, name, description, roles, custom_role_ids, is_active')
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
    return ((packs.data ?? []) as Omit<TrainingPack, 'item_ids'>[]).map(p => ({ ...p, item_ids: itemsByPack.get(p.pack_id) ?? [] }));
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
        assignedBy: string;
        assignedDate: string;
        packId?: string | null;
    }
): Promise<{ created: number; skipped: number }> {
    const rows = params.itemIds.flatMap(item_id => params.employeeIds.map(employee_id => ({
        business_id: params.businessId,
        item_id,
        employee_id,
        pack_id: params.packId ?? null,
        assigned_date: params.assignedDate,
        due_date: params.dueDate,
        assigned_by: params.assignedBy,
    })));
    if (rows.length === 0) return { created: 0, skipped: 0 };

    const { data, error } = await db
        .from('TrainingAssignment')
        .upsert(rows, { onConflict: 'item_id,employee_id', ignoreDuplicates: true })
        .select('assignment_id');
    if (error) throw error;
    const created = (data ?? []).length;
    return { created, skipped: rows.length - created };
}
