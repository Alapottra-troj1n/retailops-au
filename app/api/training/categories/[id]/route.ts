import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { CATEGORY_NAME_MAX } from '@/lib/training-engine';

/**
 * PATCH /api/training/categories/[id]   { name?, sort_order? }
 * Access: Owner, Manager, or "Training: Add & edit" on a custom role.
 */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    try {
        const authUser = await requirePermission('training', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);
        const { id } = await params;

        const body = await request.json().catch(() => ({}));
        const update: Record<string, unknown> = {};

        if (body.name !== undefined) {
            const name = typeof body.name === 'string' ? body.name.trim() : '';
            if (!name) return errorResponse('Give the category a name.', 400);
            if (name.length > CATEGORY_NAME_MAX) return errorResponse(`Keep the name to ${CATEGORY_NAME_MAX} characters.`, 400);
            update.name = name;
        }
        if (body.sort_order !== undefined) {
            const n = Number(body.sort_order);
            if (!Number.isInteger(n) || n < 0) return errorResponse('Invalid position.', 400);
            update.sort_order = n;
        }
        if (Object.keys(update).length === 0) return errorResponse('Nothing to change.', 400);

        const db = createAdminClient();

        if (update.name) {
            const { data: clash } = await db
                .from('TrainingCategory')
                .select('category_id')
                .eq('business_id', authUser.business_id)
                .ilike('name', String(update.name).replace(/[%_\\]/g, '\\$&'))
                .neq('category_id', id)
                .limit(1);
            if ((clash ?? []).length > 0) return errorResponse('There is already a category with that name.', 409);
        }

        const { data, error } = await db
            .from('TrainingCategory')
            .update(update)
            .eq('category_id', id)
            .eq('business_id', authUser.business_id)
            .select('category_id, name, sort_order')
            .maybeSingle();
        if (error) return errorResponse(error.message, 400);
        if (!data) return errorResponse('Category not found.', 404);

        return successResponse(data, 'Category saved');
    } catch (err) {
        console.error('[training/categories PATCH]', err);
        return errorResponse('Could not save the category.', 500);
    }
}

/**
 * DELETE /api/training/categories/[id]
 * Items in it are kept and become uncategorised (ON DELETE SET NULL).
 * Access: Owner, Manager, or "Training: Full access" on a custom role.
 */
export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    try {
        const authUser = await requirePermission('training', 'delete', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);
        const { id } = await params;

        const { data, error } = await createAdminClient()
            .from('TrainingCategory')
            .delete()
            .eq('category_id', id)
            .eq('business_id', authUser.business_id)
            .select('category_id');
        if (error) return errorResponse(error.message, 400);
        if ((data ?? []).length === 0) return errorResponse('Category not found.', 404);

        return successResponse({ category_id: id }, 'Category deleted');
    } catch (err) {
        console.error('[training/categories DELETE]', err);
        return errorResponse('Could not delete the category.', 500);
    }
}
