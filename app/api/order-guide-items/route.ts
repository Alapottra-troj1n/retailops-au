import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse, validateRequiredFields } from '@/lib/api-helpers';

/**
 * GET /api/order-guide-items
 * List products. Filterable by category_id, is_active, order_day.
 * Access: Owner, Manager
 */
export async function GET(request: NextRequest) {
    try {
        const authUser = await requirePermission('order_guide', 'read', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { searchParams } = new URL(request.url);
        const categoryId = searchParams.get('category_id');
        const isActive   = searchParams.get('is_active');

        const supabase = await createClient();

        let query = supabase
            .from('OrderGuideItem')
            .select(`
                *,
                category:OrderCategory(category_id, category_name),
                supplier:OrderSupplier(supplier_id, supplier_name)
            `)
            .eq('business_id', authUser.business_id)
            .order('sort_order', { ascending: true });

        if (categoryId) query = query.eq('category_id', categoryId);
        if (isActive !== null) query = query.eq('is_active', isActive === 'true');

        const { data, error } = await query;
        if (error) return errorResponse(error.message, 400);

        return successResponse(data, `Found ${data.length} item(s)`);
    } catch (err) {
        console.error('[order-guide-items GET]', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * POST /api/order-guide-items
 * Create a new product in the order guide.
 * Access: Owner, Manager
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requirePermission('order_guide', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json();
        const validationError = validateRequiredFields(body, ['category_id', 'product_name', 'unit']);
        if (validationError) return errorResponse(validationError, 400);

        // Validate min <= max
        const min = Number(body.min_stock_qty ?? 0);
        const max = Number(body.max_stock_qty ?? 0);
        if (max < min) {
            return errorResponse('max_stock_qty must be greater than or equal to min_stock_qty', 400);
        }

        const supabase = await createClient();

        // Verify category belongs to this business
        const { data: cat } = await supabase
            .from('OrderCategory')
            .select('category_id')
            .eq('category_id', body.category_id)
            .eq('business_id', authUser.business_id)
            .single();

        if (!cat) return errorResponse('Category not found', 404);

        const { data, error } = await supabase
            .from('OrderGuideItem')
            .insert({
                business_id:          authUser.business_id,
                category_id:          body.category_id,
                supplier_id:          body.supplier_id          ?? null,
                product_name:         body.product_name,
                product_code:         body.product_code         ?? null,
                is_priority:          body.is_priority          ?? false,
                min_stock_qty:        min,
                max_stock_qty:        max,
                default_order_qty:    body.default_order_qty    ?? null,
                unit:                 body.unit,
                ordering_method:      body.ordering_method      ?? null,
                ordering_instruction: body.ordering_instruction ?? null,
                comment:              body.comment              ?? null,
                is_active:            body.is_active !== false,
                sort_order:           body.sort_order           ?? 0,
            })
            .select()
            .single();

        if (error) return errorResponse(error.message, 400);

        // Sync with today's daily order checklist
        if (data.is_active) {
            const { syncDailyOrdersAfterProductChange } = await import('@/lib/order-guide-engine');
            await syncDailyOrdersAfterProductChange(
                authUser.business_id,
                data.category_id,
                data.item_id,
                'create',
                supabase
            );
        }

        return successResponse(data, 'Product added to order guide', 201);
    } catch (err) {
        console.error('[order-guide-items POST]', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * PATCH /api/order-guide-items
 * Bulk update multiple products.
 * Access: Owner, Manager
 */
export async function PATCH(request: NextRequest) {
    try {
        const authUser = await requirePermission('order_guide', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json();
        const { items } = body;

        if (!Array.isArray(items) || items.length === 0) {
            return errorResponse('Missing or invalid items array', 400);
        }

        const supabase = await createClient();
        const { syncDailyOrdersAfterProductChange } = await import('@/lib/order-guide-engine');
        const updatedItems = [];

        for (const entry of items) {
            const { item_id, updates } = entry;
            if (!item_id || !updates) continue;

            const min = updates.min_stock_qty !== undefined ? Number(updates.min_stock_qty) : undefined;
            const max = updates.max_stock_qty !== undefined ? Number(updates.max_stock_qty) : undefined;

            if (min !== undefined && max !== undefined && max < min) {
                continue; // skip invalid limits
            }

            const { data, error } = await supabase
                .from('OrderGuideItem')
                .update({
                    min_stock_qty:        min,
                    max_stock_qty:        max,
                    default_order_qty:    updates.default_order_qty !== undefined ? (updates.default_order_qty === null || updates.default_order_qty === '' ? null : Number(updates.default_order_qty)) : undefined,
                    is_active:            updates.is_active !== undefined ? updates.is_active : undefined,
                    supplier_id:          updates.supplier_id !== undefined ? updates.supplier_id : undefined,
                    ordering_method:      updates.ordering_method !== undefined ? updates.ordering_method : undefined,
                    ordering_instruction: updates.ordering_instruction !== undefined ? updates.ordering_instruction : undefined,
                    comment:              updates.comment !== undefined ? updates.comment : undefined,
                })
                .eq('item_id', item_id)
                .eq('business_id', authUser.business_id)
                .select()
                .maybeSingle();

            if (error) {
                console.error(`Failed to update item ${item_id}:`, error.message);
                continue;
            }

            if (data) {
                updatedItems.push(data);
                // Trigger sync daily order tasks
                await syncDailyOrdersAfterProductChange(
                    authUser.business_id,
                    data.category_id,
                    data.item_id,
                    'update',
                    supabase,
                    {
                        is_active: updates.is_active,
                        min_stock_qty: updates.min_stock_qty !== undefined ? Number(updates.min_stock_qty) : undefined,
                        max_stock_qty: updates.max_stock_qty !== undefined ? Number(updates.max_stock_qty) : undefined,
                        default_order_qty: updates.default_order_qty !== undefined ? (updates.default_order_qty === null ? undefined : Number(updates.default_order_qty)) : undefined
                    }
                );
            }
        }

        return successResponse(updatedItems, `Updated ${updatedItems.length} item(s) successfully`);
    } catch (err) {
        console.error('[order-guide-items batch PATCH]', err);
        return errorResponse('Internal server error', 500);
    }
}
