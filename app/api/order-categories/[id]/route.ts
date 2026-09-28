import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import {
    orderTaskScopeChanged,
    removePendingOrderCategoryTasks,
    renameOrderCategoryTasks,
    resyncOrderCategoryShifts,
} from '@/lib/checklist-engine';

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

        const warnings: string[] = [];

        // Rename: default-worded template items and PENDING tasks on upcoming
        // shifts take the new name. Custom wording and ticked tasks are kept
        // (ROSTER_AUDIT.md 9.16).
        if (body.category_name && body.category_name !== existingCat.category_name) {
            try {
                await renameOrderCategoryTasks(id, existingCat.category_name, body.category_name, authUser.business_id, supabase);
            } catch (renameErr: any) {
                console.error('[order-categories/:id PATCH] Renaming shift tasks failed:', renameErr?.message ?? renameErr);
                warnings.push('Upcoming shift tasks could not be renamed.');
            }
        }

        // Who gets the task, on which days, and whether it exists at all
        // decide upcoming shifts' order tasks: bring them in line now.
        if (orderTaskScopeChanged(existingCat, data)) {
            try {
                if (data.is_active === false || data.is_archived === true) {
                    await removePendingOrderCategoryTasks(id, authUser.business_id, supabase);
                }
                await resyncOrderCategoryShifts(id, authUser.business_id, supabase);
            } catch (syncErr: any) {
                console.error('[order-categories/:id PATCH] Re-sync of upcoming shifts failed:', syncErr?.message ?? syncErr);
                warnings.push('Upcoming shifts could not be updated; their order tasks may be out of date.');
            }
        }

        const syncWarning = warnings.length > 0 ? `Category updated, but: ${warnings.join(' ')}` : null;
        return successResponse({ ...data, sync_warning: syncWarning }, syncWarning ?? 'Category updated successfully');
    } catch (err) {
        console.error('[order-categories/:id PATCH]', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * DELETE /api/order-categories/[id]
 *
 * A category with history is SOFT deleted: archived and switched off
 * (is_archived = true, is_active = false). Its order reports, placed orders
 * and ticked "Order X" tasks are kept (ROSTER_AUDIT.md 9.14); only PENDING,
 * untouched order tasks for it on shifts that have not started are removed,
 * since nobody can order it any more.
 *
 * A category that was never used — no order report, no placed order, no task
 * for it ever ticked or photographed — is deleted for real, so its name can be
 * reused straight away.
 *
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
        const businessId = authUser.business_id;

        const { data: categoryData, error: catFetchError } = await supabase
            .from('OrderCategory')
            .select('category_id, category_name')
            .eq('category_id', id)
            .eq('business_id', businessId)
            .maybeSingle();

        if (catFetchError) return errorResponse(catFetchError.message, 400);
        if (!categoryData) return errorResponse('Category not found', 404);

        // Has it any history? Each check fails closed: an error counts as "used".
        const [reports, actedTasks, placedOrders] = await Promise.all([
            supabase.from('OrderReport')
                .select('report_id', { count: 'exact', head: true })
                .eq('business_id', businessId)
                .eq('category_id', id),
            supabase.from('ShiftChecklistItem')
                .select('checklist_item_id', { count: 'exact', head: true })
                .eq('business_id', businessId)
                .eq('order_category_id', id)
                .or('status.neq.pending,proof_image_url.not.is.null'),
            supabase.from('DailyOrderTask')
                .select('order_task_id', { count: 'exact', head: true })
                .eq('business_id', businessId)
                .eq('category_id', id)
                .neq('order_status', 'pending'),
        ]);
        const hasHistory = [reports, actedTasks, placedOrders].some(r => r.error || (r.count ?? 0) > 0);

        if (hasHistory) {
            const { data, error } = await supabase
                .from('OrderCategory')
                .update({ is_active: false, is_archived: true })
                .eq('category_id', id)
                .eq('business_id', businessId)
                .select()
                .single();

            if (error) return errorResponse(error.message, 400);
            if (!data)  return errorResponse('Category not found', 404);

            let syncWarning: string | null = null;
            try {
                await removePendingOrderCategoryTasks(id, businessId, supabase);
            } catch (syncErr: any) {
                console.error('[order-categories/:id DELETE] Removing pending tasks failed:', syncErr?.message ?? syncErr);
                syncWarning = 'Pending order tasks on upcoming shifts could not be removed.';
            }

            return successResponse(
                { archived: true, deleted: false, sync_warning: syncWarning },
                `"${categoryData.category_name}" has order history, so it was archived instead of deleted. Its past orders are kept.`
            );
        }

        // ── Never used: delete for real ──

        // Pending tasks for it (none were ever acted on — checked above).
        const { error: tasksError } = await supabase
            .from('ShiftChecklistItem')
            .delete()
            .eq('business_id', businessId)
            .eq('order_category_id', id)
            .eq('status', 'pending')
            .is('proof_image_url', null);
        if (tasksError) return errorResponse(tasksError.message, 400);

        // Take it out of ordering templates' selections. An EMPTY selection
        // means "every category", so a template whose only selection was this
        // category keeps the now-dangling id, which selects nothing.
        const { data: templates } = await supabase
            .from('ChecklistTemplate')
            .select('template_id, selected_categories')
            .eq('business_id', businessId)
            .eq('category', 'ordering');

        for (const t of templates || []) {
            const selected: string[] = t.selected_categories || [];
            if (!selected.includes(id)) continue;
            const nextSelected = selected.filter((cid: string) => cid !== id);
            if (nextSelected.length === 0) continue;
            await supabase
                .from('ChecklistTemplate')
                .update({ selected_categories: nextSelected })
                .eq('template_id', t.template_id)
                .eq('business_id', businessId);
        }

        // Unconfirmed drafts (their FK has no cascade), then its products.
        const { error: draftsError } = await supabase
            .from('DailyOrderTask')
            .delete()
            .eq('category_id', id)
            .eq('business_id', businessId);
        if (draftsError) return errorResponse(draftsError.message, 400);

        const { error: productsError } = await supabase
            .from('OrderGuideItem')
            .delete()
            .eq('category_id', id)
            .eq('business_id', businessId);
        if (productsError) return errorResponse(productsError.message, 400);

        const { data, error } = await supabase
            .from('OrderCategory')
            .delete()
            .eq('category_id', id)
            .eq('business_id', businessId)
            .select()
            .single();

        if (error) return errorResponse(error.message, 400);
        if (!data)  return errorResponse('Category not found', 404);

        return successResponse({ archived: false, deleted: true }, 'Category deleted successfully');
    } catch (err) {
        console.error('[order-categories/:id DELETE]', err);
        return errorResponse('Internal server error', 500);
    }
}
