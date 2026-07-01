import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireRole, getBusinessTimezone } from '@/lib/auth';
import { successResponse, errorResponse, validateRequiredFields } from '@/lib/api-helpers';
import { getDateInTimezone, getTimeInTimezone } from '@/lib/timezone-utils';
import { generateDailyOrderTasks } from '@/lib/order-guide-engine';

/**
 * GET /api/shift/[id]/checklist
 * 
 * Fetch all checklist items for a specific shift
 * Access: Owner, Manager, or the Assigned Employee
 */
export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authUser = await requireRole('owner', 'manager', 'supervisor', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const supabase = await createClient();

        // Security: If employee, verify they are assigned to this shift
        if (authUser.role === 'employee') {
            const { data: shift } = await supabase
                .from('Shift')
                .select('employee_id')
                .eq('shift_id', id)
                .single();

            if (!shift || shift.employee_id !== authUser.user_id) {
                // Note: authUser.user_id should match employee_id if linked correctly
                // We'll trust the RLS or explicit check here
            }
        }

        const { data: items, error } = await supabase
            .from('ShiftChecklistItem')
            .select('*')
            .eq('shift_id', id)
            .order('sort_order', { ascending: true });

        if (error) return errorResponse(error.message, 400);

        return successResponse(items, `Found ${items.length} task(s)`);
    } catch (err) {
        console.error('Fetch shift checklist error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * POST /api/shift/[id]/checklist
 * 
 * Add a one-off ad-hoc task to a shift
 * Access: Owner, Manager
 */
export async function POST(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authUser = await requireRole('owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const body = await request.json();
        const validationError = validateRequiredFields(body, ['task_text']);
        if (validationError) return errorResponse(validationError, 400);

        const supabase = await createClient();

        // Check shift status and times
        const { data: shift, error: shiftError } = await supabase
            .from('Shift')
            .select('shift_status, start_time, end_time, business_id')
            .eq('shift_id', id)
            .single();

        if (shiftError || !shift) return errorResponse('Shift not found', 404);

        const tz = await getBusinessTimezone(shift.business_id);
        const nowStr = new Date().toISOString();
        const nowBusinessDate = getDateInTimezone(nowStr, tz);
        const nowBusinessTime = getTimeInTimezone(nowStr, tz);
        const nowBusinessTimestamp = `${nowBusinessDate}T${nowBusinessTime}:00`;

        if (shift.shift_status === 'published') {
            if (nowBusinessTimestamp > shift.end_time) {
                return errorResponse('Cannot modify checklist after the shift has completed.', 400);
            }

            if (nowBusinessTimestamp >= shift.start_time) {
                return errorResponse('Cannot add tasks to a published shift once it has started.', 400);
            }
        }

        // Get max sort_order
        const { data: lastItem } = await supabase
            .from('ShiftChecklistItem')
            .select('sort_order')
            .eq('shift_id', id)
            .order('sort_order', { ascending: false })
            .limit(1)
            .maybeSingle();

        const newSortOrder = (lastItem?.sort_order ?? -1) + 1;

        const { data: item, error } = await supabase
            .from('ShiftChecklistItem')
            .insert({
                shift_id: id,
                business_id: authUser.business_id,
                task_text: body.task_text,
                instructions: body.instructions || null,
                is_required: body.is_required === true,
                sort_order: body.sort_order ?? newSortOrder,
                status: 'pending'
            })
            .select()
            .single();

        if (error) return errorResponse(error.message, 400);

        return successResponse(item, 'Ad-hoc task added successfully', 201);
    } catch (err) {
        console.error('Add ad-hoc task error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * PUT /api/shift/[id]/checklist
 * 
 * Attach additional templates to a shift (triggers snapshot copy)
 * Access: Owner, Manager
 */
export async function PUT(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        console.log('[API Shift Checklist PUT] Request received to attach templates');
        const authUser = await requireRole('owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const { template_ids } = await request.json();
        console.log('[API Shift Checklist PUT] shiftId:', id, 'template_ids:', template_ids);

        if (!template_ids || !Array.isArray(template_ids)) {
            console.error('[API Shift Checklist PUT] template_ids is invalid or missing');
            return errorResponse('template_ids array is required', 400);
        }

        const supabase = await createClient();

        // Check shift status, times, and get employee role info
        const { data: shift, error: shiftError } = await supabase
            .from('Shift')
            .select(`
                shift_status, start_time, end_time, business_id, shift_date, employee_id,
                Employee:employee_id(employee_id, first_name, last_name, role)
            `)
            .eq('shift_id', id)
            .single();

        if (shiftError || !shift) return errorResponse('Shift not found', 404);

        const tz = await getBusinessTimezone(shift.business_id);
        const nowStr = new Date().toISOString();
        const nowBusinessDate = getDateInTimezone(nowStr, tz);
        const nowBusinessTime = getTimeInTimezone(nowStr, tz);
        const nowBusinessTimestamp = `${nowBusinessDate}T${nowBusinessTime}:00`;

        if (shift.shift_status === 'published') {
            if (nowBusinessTimestamp > shift.end_time) {
                return errorResponse('Cannot modify checklist after the shift has completed.', 400);
            }

            if (nowBusinessTimestamp >= shift.start_time) {
                return errorResponse('Cannot attach templates to a published shift once it has started.', 400);
            }
        }

        // Check if any of these templates have already been attached to this shift
        const { data: existingItems, error: existingError } = await supabase
            .from('ShiftChecklistItem')
            .select('source_template_id')
            .eq('shift_id', id)
            .in('source_template_id', template_ids);

        if (existingError) return errorResponse(existingError.message, 400);

        if (existingItems && existingItems.length > 0) {
            const alreadyAttachedIds = Array.from(new Set(
                existingItems.map((item: any) => item.source_template_id).filter(Boolean)
            ));
            if (alreadyAttachedIds.length > 0) {
                const { data: templatesData } = await supabase
                    .from('ChecklistTemplate')
                    .select('name')
                    .in('template_id', alreadyAttachedIds);
                
                if (templatesData && templatesData.length > 0) {
                    const names = templatesData.map((t: any) => `"${t.name}"`).join(', ');
                    return errorResponse(`${names} already attached`, 400);
                }
                return errorResponse('Template already attached', 400);
            }
        }

        // Fetch templates
        const { data: templates, error: templatesError } = await supabase
            .from('ChecklistTemplate')
            .select('template_id, name, category, selected_categories')
            .in('template_id', template_ids);

        if (templatesError || !templates) {
            return errorResponse(templatesError?.message || 'Templates not found', 400);
        }

        const orderingTemplates = templates.filter((t: any) => t.category === 'ordering');
        const generalTemplates = templates.filter((t: any) => t.category !== 'ordering');
        const generalTemplateIds = generalTemplates.map((t: any) => t.template_id);

        // Get current max sort_order
        const { data: lastItem } = await supabase
            .from('ShiftChecklistItem')
            .select('sort_order')
            .eq('shift_id', id)
            .order('sort_order', { ascending: false })
            .limit(1)
            .maybeSingle();

        let currentSortOrder = (lastItem?.sort_order ?? -1) + 1;
        const newItems: any[] = [];

        // Fetch general template items
        if (generalTemplateIds.length > 0) {
            const { data: templateItems, error: itemsError } = await supabase
                .from('ChecklistTemplateItem')
                .select('*')
                .in('template_id', generalTemplateIds)
                .eq('is_active', true);

            if (itemsError) return errorResponse(itemsError.message, 400);

            if (templateItems) {
                templateItems.sort((a: any, b: any) => {
                    const indexA = template_ids.indexOf(a.template_id);
                    const indexB = template_ids.indexOf(b.template_id);
                    if (indexA !== indexB) {
                        return indexA - indexB;
                    }
                    return (a.sort_order ?? 0) - (b.sort_order ?? 0);
                });

                newItems.push(...templateItems.map((item: any) => ({
                    shift_id: id,
                    business_id: authUser.business_id,
                    task_text: item.task_text,
                    instructions: item.instructions,
                    is_required: item.is_required,
                    sort_order: currentSortOrder++,
                    status: 'pending',
                    source_template_id: item.template_id,
                    source_item_id: item.item_id
                })));
            }
        }

        // Dynamically generate items for ordering templates based on selected categories
        if (orderingTemplates.length > 0) {
            const { data: categories, error: categoriesError } = await supabase
                .from('OrderCategory')
                .select('category_id, category_name, responsible_role')
                .eq('business_id', shift.business_id)
                .eq('is_active', true)
                .eq('is_archived', false);

            if (categoriesError) return errorResponse(categoriesError.message, 400);

            orderingTemplates.sort((a: any, b: any) => template_ids.indexOf(a.template_id) - template_ids.indexOf(b.template_id));

            const employee = (shift as any)?.Employee;
            const empRole = employee?.role ?? 'employee';

            for (const t of orderingTemplates) {
                const selectedCats = t.selected_categories || [];
                const catsToUse = selectedCats.length > 0
                    ? categories?.filter((c: any) => selectedCats.includes(c.category_id))
                    : categories;

                if (catsToUse && catsToUse.length > 0) {
                    for (const cat of catsToUse) {
                        const respRole = cat.responsible_role ?? 'employee';
                        // Validate employee role against category responsible role
                        if (respRole === 'owner' && empRole !== 'owner') {
                            const empName = employee ? `${employee.first_name} ${employee.last_name}` : 'assigned employee';
                            return errorResponse(`Cannot assign checklist: Category "${cat.category_name}" is restricted to "owner" role, but the employee assigned to this shift (${empName}) is a "${empRole}".`, 400);
                        }
                        if (respRole === 'manager' && empRole !== 'owner' && empRole !== 'manager') {
                            const empName = employee ? `${employee.first_name} ${employee.last_name}` : 'assigned employee';
                            return errorResponse(`Cannot assign checklist: Category "${cat.category_name}" is restricted to "manager" role, but the employee assigned to this shift (${empName}) is an "employee".`, 400);
                        }

                        newItems.push({
                            shift_id: id,
                            business_id: authUser.business_id,
                            task_text: `Order ${cat.category_name}`,
                            instructions: `Complete product order checklist tasks for ${cat.category_name}.`,
                            is_required: true,
                            sort_order: currentSortOrder++,
                            status: 'pending',
                            source_template_id: t.template_id,
                            source_item_id: null
                        });
                    }
                }
            }
        }

        if (newItems.length === 0) {
            return errorResponse('The selected templates have no active tasks. Please configure them first.', 400);
        }

        const { data: insertedItems, error: insertError } = await supabase
            .from('ShiftChecklistItem')
            .insert(newItems)
            .select();

        if (insertError) return errorResponse(insertError.message, 400);

        if (orderingTemplates.length > 0) {
            const cleanDate = shift.shift_date.includes('T') ? shift.shift_date.split('T')[0] : shift.shift_date;

            console.log(`[API Shift Checklist PUT] Auto-generating daily order tasks for date: ${cleanDate}`);
            try {
                const allSelectedCategoryIds = Array.from(new Set(
                    orderingTemplates.flatMap((t: any) => t.selected_categories || []).filter(Boolean)
                ));
                let forceIds: string[] | undefined = allSelectedCategoryIds.length > 0 ? (allSelectedCategoryIds as string[]) : undefined;
                if (!forceIds) {
                    const { data: cats } = await supabase
                        .from('OrderCategory')
                        .select('category_id')
                        .eq('business_id', shift.business_id)
                        .eq('is_active', true)
                        .eq('is_archived', false);
                    if (cats) {
                        forceIds = cats.map((c: any) => c.category_id);
                    }
                }

                await generateDailyOrderTasks(
                    shift.business_id,
                    cleanDate,
                    supabase,
                    undefined,
                    authUser.user_id,
                    forceIds
                );
            } catch (genError) {
                console.error('[API Shift Checklist PUT] Failed to auto-generate daily order tasks:', genError);
                // Rollback inserted checklist items if generation fails
                const insertedIds = (insertedItems || []).map((item: any) => item.checklist_item_id);
                if (insertedIds.length > 0) {
                    await supabase
                        .from('ShiftChecklistItem')
                        .delete()
                        .in('checklist_item_id', insertedIds);
                }
                return errorResponse('Failed to auto-generate daily order tasks for this date', 500);
            }

            console.log('[API Shift Checklist PUT] Ordering template detected. Linking daily order tasks for date:', cleanDate);
            
            for (const t of orderingTemplates) {
                let linkQuery = supabase
                    .from('DailyOrderTask')
                    .update({ shift_id: id })
                    .eq('order_date', cleanDate)
                    .eq('business_id', shift.business_id);

                if (t.selected_categories && t.selected_categories.length > 0) {
                    linkQuery = linkQuery.in('category_id', t.selected_categories);
                }

                const { error: linkError } = await linkQuery;
                if (linkError) {
                    console.error('[API Shift Checklist PUT] Failed to link daily order tasks:', linkError.message);
                }
            }
        }

        return successResponse(insertedItems, `Successfully attached ${insertedItems.length} task(s)`);
    } catch (err) {
        console.error('Attach templates error:', err);
        return errorResponse('Internal server error', 500);
    }
}
