import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { CATEGORY_NAME_MAX, ensureCategories } from '@/lib/training-engine';

/**
 * GET /api/training/categories
 * The business's training categories (defaults are seeded on first read).
 * Access: Owner, Manager, Supervisor, or "Training" on a custom role.
 */
export async function GET() {
    try {
        const authUser = await requirePermission('training', 'read', 'owner', 'manager', 'supervisor');
        if (!authUser) return errorResponse('Unauthorized', 401);
        return successResponse(await ensureCategories(createAdminClient(), authUser.business_id));
    } catch (err) {
        console.error('[training/categories GET]', err);
        return errorResponse('Could not load categories.', 500);
    }
}

/**
 * POST /api/training/categories   { name }
 * Access: Owner, Manager, or "Training: Add & edit" on a custom role.
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requirePermission('training', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json().catch(() => ({}));
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        if (!name) return errorResponse('Give the category a name.', 400);
        if (name.length > CATEGORY_NAME_MAX) return errorResponse(`Keep the name to ${CATEGORY_NAME_MAX} characters.`, 400);

        const db = createAdminClient();
        const existing = await ensureCategories(db, authUser.business_id);
        if (existing.some(c => c.name.toLowerCase() === name.toLowerCase())) {
            return errorResponse('There is already a category with that name.', 409);
        }

        const { data, error } = await db
            .from('TrainingCategory')
            .insert({
                business_id: authUser.business_id,
                name,
                sort_order: existing.reduce((max, c) => Math.max(max, c.sort_order), -1) + 1,
            })
            .select('category_id, name, sort_order')
            .single();
        if (error) return errorResponse(error.message, 400);

        return successResponse(data, 'Category added', 201);
    } catch (err) {
        console.error('[training/categories POST]', err);
        return errorResponse('Could not add the category.', 500);
    }
}
