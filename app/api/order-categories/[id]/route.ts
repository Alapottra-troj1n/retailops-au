import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';

/**
 * GET /api/order-categories/[id]
 * Returns category detail with all its active products.
 * Access: Owner, Manager (Liquor filtered by permission)
 */
export async function GET(
    _request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authUser = await requirePermission('order_guide', 'read', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const supabase = await createClient();

        const { data, error } = await supabase
            .from('OrderCategory')
            .select(`
                *,
                supplier:OrderSupplier(*),
                items:OrderGuideItem(
                    *,
                    supplier:OrderSupplier(supplier_id, supplier_name)
                )
            `)
            .eq('category_id', id)
            .eq('business_id', authUser.business_id)
            .single();

        if (error) return errorResponse(error.message, 400);
        if (!data)  return errorResponse('Category not found', 404);

        // Liquor guard
        if (
            data.category_name.toLowerCase().includes('liquor') &&
            authUser.role !== 'owner' &&
            !authUser.can_order_liquor
        ) {
            return errorResponse('Access denied to Liquor category', 403);
        }

        // Responsible role guard
        if (data.responsible_role === 'owner' && authUser.role !== 'owner') {
            return errorResponse('Access denied to owner-restricted category', 403);
        }

        // Sort items by sort_order
        if (data.items) {
            (data.items as any[]).sort((a, b) => a.sort_order - b.sort_order);
        }

        return successResponse(data);
    } catch (err) {
        console.error('[order-categories/:id GET]', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * PATCH /api/order-categories/[id]
 * Access: Owner, Manager
 */
export async function PATCH(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authUser = await requirePermission('order_guide', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const body = await request.json();
        const supabase = await createClient();

        // Prevent managers from renaming to Liquor
        if (
            body.category_name?.toLowerCase().includes('liquor') &&
            authUser.role !== 'owner'
        ) {
            return errorResponse('Only the owner can assign Liquor to a category name', 403);
        }

        // Fetch current category to verify existing permission & check manager permissions
        const { data: existingCat, error: fetchError } = await supabase
            .from('OrderCategory')
            .select('*')
            .eq('category_id', id)
            .eq('business_id', authUser.business_id)
            .single();

        if (fetchError || !existingCat) {
            return errorResponse('Category not found', 404);
        }

        // Responsible role guard
        if (existingCat.responsible_role === 'owner' && authUser.role !== 'owner') {
            return errorResponse('Access denied: only owner can edit an owner-restricted category', 403);
        }

        // Also prevent a manager from changing a category's responsible_role to 'owner'
        if (body.responsible_role === 'owner' && authUser.role !== 'owner') {
            return errorResponse('Access denied: only owner can restrict a category to owner-only', 403);
        }

        const { data, error } = await supabase
            .from('OrderCategory')
            .update({
                category_name:           body.category_name,
                default_supplier_id:     body.default_supplier_id,
                default_ordering_method: body.default_ordering_method,
                order_days:              body.order_days,
                cutoff_time:             body.cutoff_time,
                responsible_role:        body.responsible_role,
                is_active:               body.is_active,
                is_archived:             body.is_archived,
                sort_order:              body.sort_order,
            })
            .eq('category_id', id)
            .eq('business_id', authUser.business_id)
            .select()
            .single();

        if (error) return errorResponse(error.message, 400);
        if (!data)  return errorResponse('Category not found', 404);

        // Sync category name change with ChecklistTemplateItem and ShiftChecklistItem
        if (body.category_name && body.category_name !== existingCat.category_name) {
            // Update ChecklistTemplateItem task_text and instructions
            const { data: templateItems } = await supabase
                .from('ChecklistTemplateItem')
                .select('*')
                .like('instructions', `%[category_id:${id}]%`);

            if (templateItems && templateItems.length > 0) {
                for (const item of templateItems) {
                    await supabase
                        .from('ChecklistTemplateItem')
                        .update({
                            task_text: `Order ${body.category_name}`,
                            instructions: `Complete product order checklist tasks for ${body.category_name}. [category_id:${id}]`
                        })
                        .eq('item_id', item.item_id);
                }
            }

            // Update ShiftChecklistItem task_text and instructions
            const { data: shiftItems } = await supabase
                .from('ShiftChecklistItem')
                .select('*')
                .like('instructions', `%[category_id:${id}]%`);

            if (shiftItems && shiftItems.length > 0) {
                for (const item of shiftItems) {
                    await supabase
                        .from('ShiftChecklistItem')
                        .update({
                            task_text: `Order ${body.category_name}`,
                            instructions: `Complete product order checklist tasks for ${body.category_name}. [category_id:${id}]`
                        })
                        .eq('item_id', item.item_id);
                }
            }
        }

        return successResponse(data, 'Category updated successfully');
    } catch (err) {
        console.error('[order-categories/:id PATCH]', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * DELETE /api/order-categories/[id]
 * Soft delete — sets is_active = false.
 * Access: Owner only (to prevent accidental category removal by managers)
 */
export async function DELETE(
    _request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authUser = await requirePermission('order_guide', 'delete', 'owner');
        if (!authUser) return errorResponse('Unauthorized — only owner can delete categories', 403);

        const { id } = await params;
        const supabase = await createClient();

        // 1. Fetch category name before deletion to clean up shift tasks
        const { data: categoryData, error: catFetchError } = await supabase
            .from('OrderCategory')
            .select('category_name')
            .eq('category_id', id)
            .eq('business_id', authUser.business_id)
            .maybeSingle();

        if (catFetchError) return errorResponse(catFetchError.message, 400);
        if (!categoryData) return errorResponse('Category not found', 404);

        const categoryName = categoryData.category_name;

        // 2. Remove this category from all ordering checklist templates
        const { data: templates } = await supabase
            .from('ChecklistTemplate')
            .select('template_id, selected_categories')
            .eq('business_id', authUser.business_id)
            .eq('category', 'ordering');

        if (templates && templates.length > 0) {
            for (const t of templates) {
                const selected = t.selected_categories || [];
                if (selected.includes(id)) {
                    const nextSelected = selected.filter((cid: string) => cid !== id);
                    await supabase
                        .from('ChecklistTemplate')
                        .update({ selected_categories: nextSelected.length > 0 ? nextSelected : [] })
                        .eq('template_id', t.template_id)
                        .eq('business_id', authUser.business_id);
                }
            }
        }

        // 3. Delete generated ShiftChecklistItem tasks matching "Order <CategoryName>"
        await supabase
            .from('ShiftChecklistItem')
            .delete()
            .eq('business_id', authUser.business_id)
            .eq('task_text', `Order ${categoryName}`);

        // 4. Delete dependent DailyOrderTask records
        await supabase
            .from('DailyOrderTask')
            .delete()
            .eq('category_id', id)
            .eq('business_id', authUser.business_id);

        // 5. Delete dependent OrderGuideItem records
        await supabase
            .from('OrderGuideItem')
            .delete()
            .eq('category_id', id)
            .eq('business_id', authUser.business_id);

        // 6. Delete the category itself
        const { data, error } = await supabase
            .from('OrderCategory')
            .delete()
            .eq('category_id', id)
            .eq('business_id', authUser.business_id)
            .select()
            .single();

        if (error) return errorResponse(error.message, 400);
        if (!data)  return errorResponse('Category not found', 404);

        return successResponse(null, 'Category deleted successfully');
    } catch (err) {
        console.error('[order-categories/:id DELETE]', err);
        return errorResponse('Internal server error', 500);
    }
}
