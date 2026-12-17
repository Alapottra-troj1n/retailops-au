import { NextRequest } from 'next/server';
import { isOrderCategoryItem, ORDER_TEMPLATE_TASK_MESSAGE } from '@/lib/sales-entry';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse, validateRequiredFields } from '@/lib/api-helpers';
import { syncTemplateItemInsert, syncTemplateItemsBulk } from '@/lib/checklist-engine';
import { readScheduleFields } from '@/lib/scheduled-task-fields';

/**
 * GET /api/checklist-templates/[id]/items
 * 
 * List all items for a template
 * Access: Owner, Manager
 */
export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authUser = await requirePermission('checklists', 'read', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const supabase = await createClient();

        const { data: template, error: templateError } = await supabase
            .from('ChecklistTemplate')
            .select('category, selected_categories, created_at')
            .eq('template_id', id)
            .eq('business_id', authUser.business_id)
            .maybeSingle();

        if (templateError) return errorResponse(templateError.message, 400);
        if (!template) return errorResponse('Template not found', 404);

        if (template.category === 'ordering') {
            const { data: categories } = await supabase
                .from('OrderCategory')
                .select('category_id, category_name')
                .eq('business_id', authUser.business_id)
                .eq('is_active', true)
                .eq('is_archived', false);

            const selectedCats = template.selected_categories || [];
            const catsToUse = selectedCats.length > 0
                ? categories?.filter((c: any) => selectedCats.includes(c.category_id))
                : categories;

            const dynamicItems = (catsToUse || []).map((cat: any, index: number) => ({
                item_id: `dynamic-${cat.category_id}`,
                template_id: id,
                business_id: authUser.business_id,
                task_text: `Order ${cat.category_name}`,
                instructions: `Complete product order checklist tasks for ${cat.category_name}.`,
                is_required: true,
                is_active: true,
                sort_order: index,
                created_at: template.created_at
            }));

            return successResponse(dynamicItems, `Found ${dynamicItems.length} item(s)`);
        }

        const { data: items, error } = await supabase
            .from('ChecklistTemplateItem')
            .select('*')
            .eq('template_id', id)
            .order('sort_order', { ascending: true });

        if (error) return errorResponse(error.message, 400);

        return successResponse(items, `Found ${items.length} item(s)`);
    } catch (err) {
        console.error('List template items error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * POST /api/checklist-templates/[id]/items
 * 
 * Add a new item to a template
 * Access: Owner, Manager
 */
export async function POST(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authUser = await requirePermission('checklists', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const body = await request.json();
        const validationError = validateRequiredFields(body, ['task_text']);
        if (validationError) return errorResponse(validationError, 400);

        const supabase = await createClient();

        // An order template takes only its order-category rows; any other task
        // added to it is never copied to a shift (see ORDER_TEMPLATE_TASK_MESSAGE).
        const { data: template } = await supabase
            .from('ChecklistTemplate')
            .select('category')
            .eq('template_id', id)
            .eq('business_id', authUser.business_id)
            .maybeSingle();
        if (!template) return errorResponse('Template not found', 404);
        if (template.category === 'ordering' && !isOrderCategoryItem(body.instructions)) {
            return errorResponse(ORDER_TEMPLATE_TASK_MESSAGE, 400);
        }

        // Due times (migration 069): only plain tasks and compliance logs on
        // non-ordering templates. A Sales Entry is the person's own end-of-shift job.
        const schedule = readScheduleFields(body, { itemType: body.item_type || 'task', templateCategory: template.category });
        if ('error' in schedule) return errorResponse(schedule.error, 400);

                // Get current max sort_order
        const { data: lastItem } = await supabase
            .from('ChecklistTemplateItem')
            .select('sort_order')
            .eq('template_id', id)
            .order('sort_order', { ascending: false })
            .limit(1)
            .maybeSingle();

        const newSortOrder = (lastItem?.sort_order ?? -1) + 1;

        // A Sales Entry task is always required and carries its own photo step
        // (the docket upload), so the generic proof photo is never asked for.
        const isSalesEntry = body.item_type === 'sales_entry';

        const { data: item, error } = await supabase
            .from('ChecklistTemplateItem')
            .insert({
                template_id: id,
                business_id: authUser.business_id,
                task_text: body.task_text,
                instructions: body.instructions || null,
                is_required: isSalesEntry || body.is_required === true,
                proof_image_required: !isSalesEntry && body.proof_image_required === true,
                is_active: body.is_active !== false,
                sort_order: body.sort_order ?? newSortOrder,
                item_type: body.item_type || 'task',
                compliance_template_id: isSalesEntry ? null : body.compliance_template_id || null,
                ...schedule.fields,
            })
            .select()
            .single();

        if (error) return errorResponse(error.message, 400);

        // Sync to open shifts. The template row is already committed, so a sync
        // failure must not fail the request — but it must not be silent either.
        let syncWarning: string | null = null;
        try {
            await syncTemplateItemInsert(item.item_id, authUser.business_id, supabase, item);
        } catch (syncErr: any) {
            console.error('[checklist-templates] Sync after item insert failed:', syncErr?.message ?? syncErr);
            syncWarning = 'Item saved, but it could not be added to already-open shifts. Their checklists may be out of date.';
        }

        // See the note on the same field in the [itemId] route.
        return successResponse(
            { ...item, sync_warning: syncWarning },
            syncWarning ?? 'Item added successfully',
            201
        );
    } catch (err) {
        console.error('Add template item error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * PUT /api/checklist-templates/[id]/items
 * 
 * Bulk update/reorder items
 * Access: Owner, Manager
 * 
 * Body: { items: [{ item_id, sort_order, ... }] }
 */
export async function PUT(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authUser = await requirePermission('checklists', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const body = await request.json();
        const { items } = body;

        if (!items || !Array.isArray(items)) {
            return errorResponse('Items array is required', 400);
        }

        const supabase = await createClient();

        // Perform bulk update (Supabase doesn't have a true bulk update with different values per row in a single query easily, 
        // but we can use upsert if the PKs are provided)
        const { data: updatedItems, error } = await supabase
            .from('ChecklistTemplateItem')
            .upsert(
                items.map(item => ({
                    ...item,
                    template_id: id,
                    business_id: authUser.business_id
                }))
            )
            .select();

        if (error) return errorResponse(error.message, 400);

        // Sync to open shifts — already-committed write, so warn rather than fail.
        let syncWarning: string | null = null;
        if (updatedItems && updatedItems.length > 0) {
            try {
                await syncTemplateItemsBulk(updatedItems, authUser.business_id, supabase);
            } catch (syncErr: any) {
                console.error('[checklist-templates] Bulk sync failed:', syncErr?.message ?? syncErr);
                syncWarning = `Updated ${updatedItems.length} items, but syncing them to already-open shifts failed. Their checklists may be out of date.`;
            }
        }

        return successResponse(updatedItems, syncWarning ?? `Updated ${updatedItems.length} items`);
    } catch (err) {
        console.error('Bulk update items error:', err);
        return errorResponse('Internal server error', 500);
    }
}
