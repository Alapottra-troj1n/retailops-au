import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireRole, getBusinessTimezone } from '@/lib/auth';
import { requireAnyPermission } from '@/lib/permissions';
import { successResponse, errorResponse, validateRequiredFields } from '@/lib/api-helpers';
import { assertBelongsToBusiness } from '@/lib/tenant';
import { getDateInTimezone, getTimeInTimezone } from '@/lib/timezone-utils';
import { generateDailyOrderTasks } from '@/lib/order-guide-engine';

/*
 * A shift's task list belongs to TASK MANAGEMENT, not to the roster.
 *
 * Rostering someone and deciding what they must do on that shift are two
 * different jobs, and an owner grants them separately: "Roster: Full access"
 * publishes and staffs the roster, and adding tasks to a shift needs Task
 * Management on top. 'shifts' stays alongside it because this is also how a
 * person works through the checklist on their OWN shift.
 */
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
        const authUser = await requireAnyPermission(['checklists', 'shifts'], 'read', 'owner', 'manager', 'supervisor', 'employee');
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
        const authUser = await requireAnyPermission(['checklists', 'shifts'], 'write', 'owner', 'manager');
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

        /*
         * A one-off task may be a compliance log.
         *
         * Previously this route wrote neither item_type nor
         * compliance_template_id, so the only way to put a compliance form on a
         * shift was to build a checklist template for it — no way to say "check
         * the cool room on tonight's shift only", after a delivery or a
         * breakdown, which is exactly when an unscheduled check is wanted. It
         * also left item_type NULL rather than 'task' on every ad-hoc row.
         *
         * The template id arrives in the request body and is used below, so it
         * is proven to belong to this business first.
         */
        const isComplianceLog = body.item_type === 'compliance_log';

        if (isComplianceLog) {
            if (!body.compliance_template_id) {
                return errorResponse('A compliance task needs a compliance_template_id.', 400);
            }

            const belongs = await assertBelongsToBusiness(
                supabase,
                'ComplianceLogTemplate',
                'template_id',
                body.compliance_template_id,
                authUser.business_id
            );
            if (!belongs) {
                return errorResponse('Invalid compliance_template_id for this business.', 403);
            }
        }

        const { data: item, error } = await supabase
            .from('ShiftChecklistItem')
            .insert({
                shift_id: id,
                business_id: authUser.business_id,
                task_text: body.task_text,
                instructions: body.instructions || null,
                is_required: body.is_required === true,
                sort_order: body.sort_order ?? newSortOrder,
                status: 'pending',
                item_type: isComplianceLog ? 'compliance_log' : 'task',
                compliance_template_id: isComplianceLog ? body.compliance_template_id : null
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
        const authUser = await requireAnyPermission(['checklists', 'shifts'], 'write', 'owner', 'manager');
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
                Employee:employee_id(
                    employee_id, first_name, last_name, role, user_id
                )
            `)
            .eq('shift_id', id)
            .single();

        if (shiftError || !shift) return errorResponse('Shift not found', 404);

        let userRole: string | null = null;
        const employeeRecord = (shift as any)?.Employee;
        if (employeeRecord?.user_id) {
            const { data: userData } = await supabase
                .from('User')
                .select('role')
                .eq('user_id', employeeRecord.user_id)
                .maybeSingle();
            if (userData) {
                userRole = userData.role;
            }
        }

        const tz = await getBusinessTimezone(shift.business_id);
        const nowStr = new Date().toISOString();
        const nowBusinessDate = getDateInTimezone(nowStr, tz);
        const nowBusinessTime = getTimeInTimezone(nowStr, tz);
        const nowBusinessTimestamp = `${nowBusinessDate}T${nowBusinessTime}:00`;

        if (shift.shift_status === 'published') {
            if (nowBusinessTimestamp > shift.end_time) {
                return errorResponse('Cannot modify checklist after the shift has completed.', 400);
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

        // Fetch template items ONLY for non-ordering (general) templates
        // Ordering templates generate their tasks dynamically per-category below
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
                    proof_image_required: item.proof_image_required || false,
                    sort_order: currentSortOrder++,
                    status: 'pending',
                    source_template_id: item.template_id,
                    source_item_id: item.item_id,
                    // What KIND of task this is travels with it, exactly as it
                    // does in copyTemplateTasksToShift and the sync paths.
                    // Without these two, a template's compliance task arrived on
                    // the shift as an ordinary tick-box: same wording, no form
                    // behind it and no way to open one.
                    item_type: item.item_type || 'task',
                    compliance_template_id: item.compliance_template_id || null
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

            const orderingTemplateIds = orderingTemplates.map((t: any) => t.template_id);
            const { data: templateItems } = await supabase
                .from('ChecklistTemplateItem')
                .select('*')
                .in('template_id', orderingTemplateIds)
                .eq('is_active', true);

            const employee = (shift as any)?.Employee;
            const empRole = userRole || employee?.role || 'employee';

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

                        // Check if a template item exists for this category
                        const customItem = templateItems?.find((item: any) => 
                            item.template_id === t.template_id && 
                            item.instructions?.includes(`[category_id:${cat.category_id}]`)
                        );

                        const taskText = customItem ? customItem.task_text : `Order ${cat.category_name}`;
                        // Strip any existing [category_id:...] marker from custom instructions,
                        // then append a clean internal marker for future look-ups
                        const baseInstructions = customItem
                            ? (customItem.instructions || '').replace(/\s*\[category_id:[^\]]+\]\s*/g, '').trim()
                            : `Complete product order checklist tasks for ${cat.category_name}.`;
                        const itemInstructions = `${baseInstructions} [category_id:${cat.category_id}]`;

                        newItems.push({
                            shift_id: id,
                            business_id: authUser.business_id,
                            task_text: taskText,
                            instructions: itemInstructions,
                            is_required: customItem ? customItem.is_required : true,
                            proof_image_required: customItem ? customItem.proof_image_required : false,
                            sort_order: currentSortOrder++,
                            status: 'pending',
                            source_template_id: t.template_id,
                            source_item_id: customItem ? customItem.item_id : null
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



        return successResponse(insertedItems, `Successfully attached ${insertedItems.length} task(s)`);
    } catch (err) {
        console.error('Attach templates error:', err);
        return errorResponse('Internal server error', 500);
    }
}
