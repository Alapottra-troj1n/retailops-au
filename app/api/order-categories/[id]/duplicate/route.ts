import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';

/** Columns carried over to the copied products — mirrors POST /api/order-guide-items. */
const ITEM_FIELDS = [
    'supplier_id',
    'product_name',
    'product_code',
    'is_priority',
    'min_stock_qty',
    'max_stock_qty',
    'default_order_qty',
    'unit',
    'ordering_method',
    'ordering_instruction',
    'comment',
    'is_active',
    'sort_order',
] as const;

const ITEM_INSERT_CHUNK = 100;

/**
 * "Dairy (Copy)" and "Dairy (Copy 3)" both reduce to "Dairy", so duplicating a
 * copy gives "Dairy (Copy 2)" rather than "Dairy (Copy) (Copy)".
 */
function stripCopySuffix(name: string): string {
    return name.replace(/\s*\(Copy(?:\s+\d+)?\)\s*$/i, '').trim() || name.trim();
}

/**
 * First free name in the "<base> (Copy)", "<base> (Copy 2)", … series.
 *
 * Names matter beyond display: ShiftChecklistItem rows are matched back to their
 * category by `task_text = 'Order ' || category_name` (see the DELETE handler and
 * migrations/000_preflight_checks.sql), so two categories sharing a name would
 * make one category's deletion strip the other's shift tasks.
 */
function nextAvailableName(base: string, taken: Set<string>): string {
    const first = `${base} (Copy)`;
    if (!taken.has(first.toLowerCase())) return first;

    for (let n = 2; n < 1000; n++) {
        const candidate = `${base} (Copy ${n})`;
        if (!taken.has(candidate.toLowerCase())) return candidate;
    }
    return `${base} (Copy ${Date.now()})`;
}

/**
 * POST /api/order-categories/[id]/duplicate
 *
 * Clone an order category: its settings, and optionally its products and its
 * ordering-checklist template links.
 *
 * Body (all optional):
 *   category_name         — name for the copy; defaults to "<source> (Copy)"
 *   copy_items            — copy the OrderGuideItem rows      (default true)
 *   copy_checklist_links  — mirror ChecklistTemplate mappings (default true)
 *
 * The copy is always created un-archived — you duplicate a category to use it —
 * but otherwise inherits the source's supplier, method, schedule, cut-off,
 * responsible role, active flag and sort position.
 *
 * Access: Owner, Manager (same Liquor / owner-restricted guards as GET and PATCH)
 */
export async function POST(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authUser = await requirePermission('order_guide', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;

        let body: any = {};
        try {
            body = (await request.json()) ?? {};
        } catch {
            body = {}; // an empty body is a valid "duplicate with defaults" request
        }

        const copyItems          = body.copy_items !== false;
        const copyChecklistLinks = body.copy_checklist_links !== false;

        const supabase = await createClient();

        // 1. Load the source category (scoped to this business)
        const { data: source, error: sourceError } = await supabase
            .from('OrderCategory')
            .select('*')
            .eq('category_id', id)
            .eq('business_id', authUser.business_id)
            .maybeSingle();

        if (sourceError) return errorResponse(sourceError.message, 400);
        if (!source)     return errorResponse('Category not found', 404);

        // 2. Read guards — identical to GET /api/order-categories/[id]
        if (
            source.category_name.toLowerCase().includes('liquor') &&
            authUser.role !== 'owner' &&
            !authUser.can_order_liquor
        ) {
            return errorResponse('Access denied to Liquor category', 403);
        }

        if (source.responsible_role === 'owner' && authUser.role !== 'owner') {
            return errorResponse('Access denied to owner-restricted category', 403);
        }

        // 3. Resolve the name for the copy
        const { data: siblings, error: siblingsError } = await supabase
            .from('OrderCategory')
            .select('category_name')
            .eq('business_id', authUser.business_id);

        if (siblingsError) return errorResponse(siblingsError.message, 400);

        const taken = new Set<string>(
            (siblings ?? []).map((c: any) => String(c.category_name || '').toLowerCase().trim())
        );

        const requestedName = typeof body.category_name === 'string' ? body.category_name.trim() : '';
        let newName: string;

        if (requestedName) {
            if (taken.has(requestedName.toLowerCase())) {
                return errorResponse(`A category named "${requestedName}" already exists`, 409);
            }
            newName = requestedName;
        } else {
            newName = nextAvailableName(stripCopySuffix(source.category_name), taken);
        }

        // Write guard — matches POST /api/order-categories: only the owner may put
        // a category under the Liquor name, whichever category it was copied from.
        if (newName.toLowerCase().includes('liquor') && authUser.role !== 'owner') {
            return errorResponse('Only the owner can create a Liquor category', 403);
        }

        // 4. Create the copy
        const { data: newCategory, error: insertError } = await supabase
            .from('OrderCategory')
            .insert({
                business_id:             authUser.business_id,
                category_name:           newName,
                default_supplier_id:     source.default_supplier_id,
                default_ordering_method: source.default_ordering_method,
                order_days:              source.order_days,
                cutoff_time:             source.cutoff_time,
                responsible_role:        source.responsible_role,
                is_active:               source.is_active,
                is_archived:             false,
                sort_order:              source.sort_order ?? 0,
            })
            .select()
            .single();

        if (insertError)  return errorResponse(insertError.message, 400);
        if (!newCategory) return errorResponse('Failed to duplicate category', 400);

        // 5. Copy the products
        let itemsCopied = 0;
        if (copyItems) {
            const { data: sourceItems, error: itemsError } = await supabase
                .from('OrderGuideItem')
                .select('*')
                .eq('category_id', id)
                .eq('business_id', authUser.business_id)
                .order('sort_order', { ascending: true });

            if (itemsError) {
                await rollback(supabase, newCategory.category_id, authUser.business_id);
                return errorResponse(`Failed to read products to copy: ${itemsError.message}`, 400);
            }

            const payloads = (sourceItems ?? []).map((item: any) => {
                const copy: Record<string, unknown> = {
                    business_id: authUser.business_id,
                    category_id: newCategory.category_id,
                };
                for (const field of ITEM_FIELDS) copy[field] = item[field];
                return copy;
            });

            for (let i = 0; i < payloads.length; i += ITEM_INSERT_CHUNK) {
                const chunk = payloads.slice(i, i + ITEM_INSERT_CHUNK);
                const { error: chunkError } = await supabase
                    .from('OrderGuideItem')
                    .insert(chunk);

                if (chunkError) {
                    // A half-copied category is worse than none — the owner would have
                    // to work out which products made it across. Undo and report.
                    await rollback(supabase, newCategory.category_id, authUser.business_id);
                    return errorResponse(`Failed to copy products: ${chunkError.message}`, 400);
                }
                itemsCopied += chunk.length;
            }
        }

        // 6. Mirror the ordering-checklist template links
        //
        // An empty or null selected_categories means "every category", so those
        // templates already include the copy and must be left alone — writing the
        // explicit list into them would silently un-link every other category.
        let templatesLinked = 0;
        if (copyChecklistLinks) {
            const { data: templates } = await supabase
                .from('ChecklistTemplate')
                .select('template_id, selected_categories')
                .eq('business_id', authUser.business_id)
                .eq('category', 'ordering');

            for (const t of templates ?? []) {
                const selected: string[] = t.selected_categories || [];
                if (selected.length === 0) continue;
                if (!selected.includes(id)) continue;
                if (selected.includes(newCategory.category_id)) continue;

                const { error: linkError } = await supabase
                    .from('ChecklistTemplate')
                    .update({ selected_categories: [...selected, newCategory.category_id] })
                    .eq('template_id', t.template_id)
                    .eq('business_id', authUser.business_id);

                if (linkError) {
                    // Not fatal: the category and its products are already sound, and
                    // the link can be set from the "Link to Checklists" dialog.
                    console.error('[order-categories/:id/duplicate] link failed:', linkError.message);
                    continue;
                }
                templatesLinked++;
            }
        }

        return successResponse(
            { ...newCategory, items_copied: itemsCopied, templates_linked: templatesLinked },
            `Category duplicated as "${newName}"${copyItems ? ` with ${itemsCopied} product(s)` : ''}`,
            201
        );
    } catch (err) {
        console.error('[order-categories/:id/duplicate POST]', err);
        return errorResponse('Internal server error', 500);
    }
}

/** Removes a partially-built copy so a failed duplicate leaves nothing behind. */
async function rollback(supabase: any, categoryId: string, businessId: string) {
    try {
        await supabase
            .from('OrderGuideItem')
            .delete()
            .eq('category_id', categoryId)
            .eq('business_id', businessId);

        await supabase
            .from('OrderCategory')
            .delete()
            .eq('category_id', categoryId)
            .eq('business_id', businessId);
    } catch (err) {
        console.error('[order-categories/:id/duplicate] rollback failed:', err);
    }
}
