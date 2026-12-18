import { errorResponse, successResponse } from '@/lib/api-helpers';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { createClient } from '@/lib/supabase/server';
import { NextRequest } from 'next/server';
import { detachTemplateTasks, resyncTemplateShifts, templateScopeChanged } from '@/lib/checklist-engine';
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
 * GET /api/checklist-templates/[id]
 * 
 * Get a single template with all its items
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

        const { data: template, error } = await supabase
            .from('ChecklistTemplate')
            .select(`
                *,
                items:ChecklistTemplateItem(*)
            `)
            .eq('template_id', id)
            .eq('business_id', authUser.business_id)
            .single();

        if (error) return errorResponse(error.message, 400);
        if (!template) return errorResponse('Template not found', 404);

        // Sort items by sort_order
        if (template.items) {
            template.items.sort((a: any, b: any) => a.sort_order - b.sort_order);
        }

        return successResponse(unpackTemplate(template), 'Template retrieved successfully');
    } catch (err) {
        console.error('Get template error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * PUT /api/checklist-templates/[id]
 * 
 * Update template metadata
 * Access: Owner, Manager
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
        
        const supabase = await createClient();

        // First get the current template to check if category is changing
        const { data: currentTemplate, error: fetchError } = await supabase
            .from('ChecklistTemplate')
            .select('*') // also the monthly window (migration 069)
            .eq('template_id', id)
            .eq('business_id', authUser.business_id)
            .single();

        if (fetchError) return errorResponse(fetchError.message, 400);
        if (!currentTemplate) return errorResponse('Template not found', 404);

        const packedDesc = packDescription(body.description, body.category, body.selected_categories);
        const window = readWindowFields(body, body.category);
        if ('error' in window) return errorResponse(window.error, 400);

        const { data: template, error } = await supabase
            .from('ChecklistTemplate')
            .update({
                name: body.name,
                category: body.category,
                description: packedDesc,
                is_active: body.is_active,
                selected_categories: body.category === 'ordering' ? (body.selected_categories || null) : null,
                ...window.fields,
                updated_at: new Date().toISOString()
            })
            .eq('template_id', id)
            .eq('business_id', authUser.business_id)
            .select()
            .single();

        if (error) return errorResponse(error.message, 400);
        if (!template) return errorResponse('Template not found', 404);

        if (body.category === 'ordering' && Array.isArray(body.selected_categories) && body.selected_categories.length > 0) {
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
                    body.selected_categories
                );
            } catch (genErr) {
                console.error('[ChecklistTemplate PUT] Failed to generate daily order tasks:', genErr);
            }
        }

        // If category changed, recalculate sort_order for both categories
        if (currentTemplate.category !== body.category) {
            // Get all templates in both the old and new categories
            const { data: allTemplates } = await supabase
                .from('ChecklistTemplate')
                .select('template_id, category, sort_order')
                .eq('business_id', authUser.business_id)
                .in('category', [currentTemplate.category, body.category])
                .order('category', { ascending: true })
                .order('sort_order', { ascending: true });

            if (allTemplates) {
                // Group by category and assign new sort_order
                const grouped: Record<string, any[]> = {};
                allTemplates.forEach((t: any) => {
                    if (!grouped[t.category]) grouped[t.category] = [];
                    grouped[t.category].push(t);
                });

                // Build updates for both categories
                const updates: any[] = [];
                Object.entries(grouped).forEach(([category, templates]) => {
                    templates.forEach((t, index) => {
                        updates.push({
                            template_id: t.template_id,
                            sort_order: index
                        });
                    });
                });

                // Batch update sort_order for all affected templates
                for (const update of updates) {
                    await supabase
                        .from('ChecklistTemplate')
                        .update({ sort_order: update.sort_order })
                        .eq('template_id', update.template_id);
                }
            }
        }

        // A change to what the template gives which shifts (its schedule, its
        // order categories, switching it on/off) reaches upcoming shifts now,
        // for this template only. Ticked tasks and started shifts are kept.
        let syncWarning: string | null = null;
        if (templateScopeChanged(currentTemplate, template)) {
            try {
                await resyncTemplateShifts([id], authUser.business_id, supabase);
            } catch (syncErr: any) {
                console.error('[ChecklistTemplate PUT] Re-sync of upcoming shifts failed:', syncErr?.message ?? syncErr);
                syncWarning = 'Template saved, but upcoming shifts could not be updated. Their checklists may be out of date.';
            }
        }

        return successResponse({ ...template, sync_warning: syncWarning }, syncWarning ?? 'Template updated successfully');
    } catch (err) {
        console.error('Update template error:', err);
        return errorResponse('Internal server error', 500);
    }
}

export async function DELETE(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authUser = await requirePermission('checklists', 'delete', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const supabase = await createClient();

        // 1. Verify template ownership and existence
        const { data: template, error: findError } = await supabase
            .from('ChecklistTemplate')
            .select('template_id')
            .eq('template_id', id)
            .eq('business_id', authUser.business_id)
            .maybeSingle();

        if (findError) return errorResponse(findError.message, 400);
        if (!template) return errorResponse('Template not found or access denied', 404);

        // 2. Delete any default mappings in ShiftTypeTemplateDefault
        const { error: mappingError } = await supabase
            .from('ShiftTypeTemplateDefault')
            .delete()
            .eq('template_id', id);

        if (mappingError) {
            console.error('Failed to delete template mappings:', mappingError);
            return errorResponse(mappingError.message, 400);
        }

        // 3. Tasks made from this template are history (ROSTER_AUDIT.md 9.13):
        //    only pending, untouched tasks on shifts that have not started are
        //    removed; ticked tasks, proof photos and compliance links stay,
        //    detached from the template.
        try {
            await detachTemplateTasks(id, authUser.business_id, supabase);
        } catch (detachErr: any) {
            console.error('Failed to detach tasks from template:', detachErr);
            return errorResponse(detachErr?.message ?? 'Could not detach tasks from this template', 400);
        }

        // 4. Delete all items associated with this template
        const { error: itemsError } = await supabase
            .from('ChecklistTemplateItem')
            .delete()
            .eq('template_id', id);

        if (itemsError) return errorResponse(itemsError.message, 400);

        // 5. Delete the template itself
        const { error: deleteError } = await supabase
            .from('ChecklistTemplate')
            .delete()
            .eq('template_id', id)
            .eq('business_id', authUser.business_id);

        if (deleteError) return errorResponse(deleteError.message, 400);

        return successResponse(null, 'Template deleted successfully');
    } catch (err) {
        console.error('Delete template error:', err);
        return errorResponse('Internal server error', 500);
    }
}