import { errorResponse, successResponse, validateRequiredFields } from '@/lib/api-helpers';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { createClient } from '@/lib/supabase/server';
import { NextRequest } from 'next/server';
import { readWindowFields } from '@/lib/scheduled-task-fields';

function packDescription(description: string | null | undefined, category: string, selected_categories: any): string | null {
    const rawDesc = (description || '').replace(/\s*\[schedule:[0-9]+\]\s*/g, '').trim();
    if (['weekly', 'fortnightly', 'monthly'].includes(category)) {
        const day = Array.isArray(selected_categories) && selected_categories[0] ? selected_categories[0] : '1';
        return rawDesc ? `${rawDesc} [schedule:${day}]` : `[schedule:${day}]`;
    }
    return rawDesc || null;
}

function unpackTemplate(t: any) {
    if (!t) return t;
    if (['weekly', 'fortnightly', 'monthly'].includes(t.category)) {
        let scheduleDay = '1';
        if (t.description) {
            const match = t.description.match(/\[schedule:([0-9]+)\]/);
            if (match) scheduleDay = match[1];
        }
        const cleanDesc = t.description ? t.description.replace(/\s*\[schedule:[0-9]+\]\s*/g, '').trim() : null;
        return {
            ...t,
            description: cleanDesc || null,
            selected_categories: [scheduleDay]
        };
    }
    return t;
}

/**
 * GET /api/checklist-templates
 * 
 * List all reusable checklist templates for the business
 * Access: Owner, Manager
 */
export async function GET(request: NextRequest) {
    try {
        const authUser = await requirePermission('checklists', 'read', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { searchParams } = new URL(request.url);
        const category = searchParams.get('category');
        const isActive = searchParams.get('is_active');

        const supabase = await createClient();

        let query = supabase
            .from('ChecklistTemplate')
            .select(`
                *,
                item_count:ChecklistTemplateItem(count)
            `)
            .eq('business_id', authUser.business_id)
            .order('category', { ascending: true })
            .order('sort_order', { ascending: true });

        if (category) {
            query = query.eq('category', category);
        }
        if (isActive !== null && isActive !== undefined) {
            query = query.eq('is_active', isActive === 'true');
        }

        const { data: templates, error } = await query;

        if (error) return errorResponse(error.message, 400);

        // Format item_count properly and unpack schedule info
        const formattedTemplates = (templates || []).map((t: any) => {
            let count = (t.item_count as any)?.[0]?.count || 0;
            return unpackTemplate({
                ...t,
                item_count: count
            });
        });

        return successResponse(formattedTemplates, `Found ${formattedTemplates.length} template(s)`);
    } catch (err) {
        console.error('List templates error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * POST /api/checklist-templates
 * 
 * Create a new reusable checklist template
 * Access: Owner, Manager
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requirePermission('checklists', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json();
        const validationError = validateRequiredFields(body, ['name', 'category']);
        if (validationError) return errorResponse(validationError, 400);

        const { name, category, description, is_active, selected_categories } = body;

        const supabase = await createClient();

        // Get the highest sort_order in this category to assign the next one
        const { data: maxOrderData } = await supabase
            .from('ChecklistTemplate')
            .select('sort_order')
            .eq('business_id', authUser.business_id)
            .eq('category', category)
            .order('sort_order', { ascending: false })
            .limit(1)
            .maybeSingle();

        const nextSortOrder = (maxOrderData?.sort_order ?? -1) + 1;

        const packedDesc = packDescription(description, category, selected_categories);
        // A Monthly template may have a deadline window (migration 069).
        const window = readWindowFields(body, category);
        if ('error' in window) return errorResponse(window.error, 400);

        const { data: template, error } = await supabase
            .from('ChecklistTemplate')
            .insert({
                business_id: authUser.business_id,
                name,
                category,
                description: packedDesc,
                is_active: is_active !== false,
                sort_order: nextSortOrder,
                created_by: authUser.user_id,
                ...window.fields,
                selected_categories: category === 'ordering' ? (selected_categories || null) : null
            })
            .select()
            .single();

        if (error) return errorResponse(error.message, 400);

        if (category === 'ordering' && Array.isArray(selected_categories) && selected_categories.length > 0) {
            try {
                const { getBusinessTimezone } = await import('@/lib/auth');
                const { getDateInTimezone } = await import('@/lib/timezone-utils');
                const { generateDailyOrderTasks } = await import('@/lib/order-guide-engine');
                
                const timezone = await getBusinessTimezone(authUser.business_id);
                const todayStr = getDateInTimezone(new Date().toISOString(), timezone);

                await generateDailyOrderTasks(
                    authUser.business_id,
                    todayStr,
                    supabase,
                    undefined,
                    authUser.user_id,
                    selected_categories
                );
            } catch (genErr) {
                console.error('[ChecklistTemplate POST] Failed to generate daily order tasks:', genErr);
            }
        }

        return successResponse(unpackTemplate(template), 'Template created successfully', 201);
    } catch (err) {
        console.error('Create template error:', err);
        return errorResponse('Internal server error', 500);
    }
}
