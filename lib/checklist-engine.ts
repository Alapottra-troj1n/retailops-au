import { SupabaseClient } from '@supabase/supabase-js';
import { ChecklistTemplateItem, ShiftChecklistItemInsert, ShiftChecklistItemStatus } from '@/types/database';
import { createNotification } from '@/lib/notifications';
import { validateOrderCompletion } from './order-guide-engine';
import { getBusinessTimezone } from '@/lib/auth';
import { getDateInTimezone, getTimeInTimezone } from '@/lib/timezone-utils';

/**
 * Core engine for the Shift Checklist System
 */

/**
 * Copies all active tasks from default templates assigned to a shift type into a specific shift.
 * This is a "snapshot" — editing these tasks later only affects this shift.
 */
function getWeekNumber(d: Date) {
    const date = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    const dayNum = date.getUTCDay() || 7;
    date.setUTCDate(date.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
    const weekNo = Math.ceil((((date.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
    return weekNo;
}

function isTargetDayOfMonth(date: Date, targetDayStr: string): boolean {
    const targetDay = parseInt(targetDayStr, 10);
    const actualDay = date.getUTCDate();
    const year = date.getUTCFullYear();
    const month = date.getUTCMonth();
    const totalDaysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    
    if (targetDay >= totalDaysInMonth) {
        return actualDay === totalDaysInMonth;
    }
    return actualDay === targetDay;
}

function getWeekNumberSundayStart(d: Date) {
    const shifted = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1));
    return getWeekNumber(shifted);
}

export async function copyTemplateTasksToShift(
    shiftId: string,
    shiftType: string,
    businessId: string,
    supabase: SupabaseClient
) {
    try {
        console.log(`[ChecklistEngine] Copying templates for shift ${shiftId} (${shiftType})`);

        // 1. Find default templates for this shift type
        const { data: mappings, error: mapError } = await supabase
            .from('ShiftTypeTemplateDefault')
            .select('template_id')
            .eq('business_id', businessId)
            .eq('shift_type', shiftType.toLowerCase());

        if (mapError) throw mapError;
        if (!mappings || mappings.length === 0) {
            console.log(`[ChecklistEngine] No default templates for shift type: ${shiftType}`);
            return;
        }

        const templateIds = mappings.map(m => m.template_id);

        // Fetch templates to distinguish category types
        const { data: templates, error: templatesError } = await supabase
            .from('ChecklistTemplate')
            .select('template_id, name, category, selected_categories')
            .in('template_id', templateIds);

        if (templatesError || !templates) {
            console.error(`[ChecklistEngine] Failed to fetch templates:`, templatesError);
            return;
        }

        const orderingTemplates = templates.filter((t: any) => t.category === 'ordering');
        const generalTemplates = templates.filter((t: any) => t.category !== 'ordering');

        const newItems: ShiftChecklistItemInsert[] = [];
        let currentSortOrder = 0;

        // Fetch shift details for date and employee role checking
        const { data: shift, error: shiftError } = await supabase
            .from('Shift')
            .select(`
                shift_date, employee_id,
                Employee:employee_id(
                    employee_id, first_name, last_name, role, user_id
                )
            `)
            .eq('shift_id', shiftId)
            .single();

        if (shiftError || !shift) {
            console.error(`[ChecklistEngine] Shift ${shiftId} not found:`, shiftError);
            return;
        }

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

        // Filter general templates based on calendar date frequency
        const filteredGeneralTemplates = generalTemplates.filter((t: any) => {
            const dateStr = shift.shift_date.includes('T') ? shift.shift_date.split('T')[0] : shift.shift_date;
            const date = new Date(dateStr);
            const dayOfWeek = date.getUTCDay(); // 0 = Sunday, 1 = Monday, etc.
            const dayOfMonth = date.getUTCDate(); // 1 - 31

            const scheduleDay = t.selected_categories?.[0] || "1"; // Default to 1 (Monday/1st)

            if (t.category === 'weekly') {
                return dayOfWeek === parseInt(scheduleDay, 10);
            }
            if (t.category === 'fortnightly') {
                const targetDayOfWeek = parseInt(scheduleDay, 10);
                const weekNo = (targetDayOfWeek === 0) ? getWeekNumberSundayStart(date) : getWeekNumber(date);
                const isOddWeek = weekNo % 2 === 1;
                return dayOfWeek === targetDayOfWeek && isOddWeek;
            }
            if (t.category === 'monthly') {
                return isTargetDayOfMonth(date, scheduleDay);
            }
            return true;
        });

        const generalTemplateIds = filteredGeneralTemplates.map((t: any) => t.template_id);

        // 2. Fetch general template items
        if (generalTemplateIds.length > 0) {
            const { data: templateItems, error: itemsError } = await supabase
                .from('ChecklistTemplateItem')
                .select('*')
                .in('template_id', generalTemplateIds)
                .eq('is_active', true);

            if (itemsError) throw itemsError;

            if (templateItems) {
                templateItems.sort((a: any, b: any) => {
                    const indexA = templateIds.indexOf(a.template_id);
                    const indexB = templateIds.indexOf(b.template_id);
                    if (indexA !== indexB) {
                        return indexA - indexB;
                    }
                    return (a.sort_order ?? 0) - (b.sort_order ?? 0);
                });

                newItems.push(...templateItems.map((item: any): ShiftChecklistItemInsert => ({
                    shift_id: shiftId,
                    business_id: businessId,
                    task_text: item.task_text,
                    instructions: item.instructions,
                    is_required: item.is_required,
                    proof_image_required: item.proof_image_required || false,
                    sort_order: currentSortOrder++,
                    status: 'pending',
                    reason: null,
                    completed_by: null,
                    completed_at: null,
                    source_template_id: item.template_id,
                    source_item_id: item.item_id,
                    item_type: item.item_type || 'task',
                    compliance_template_id: item.compliance_template_id || null
                })));
            }
        }

        // 3. Dynamically generate items for ordering templates
        if (orderingTemplates.length > 0) {
            const { data: categories, error: categoriesError } = await supabase
                .from('OrderCategory')
                .select('category_id, category_name, responsible_role')
                .eq('business_id', businessId)
                .eq('is_active', true)
                .eq('is_archived', false);

            if (categoriesError) throw categoriesError;

            const orderingTemplateIds = orderingTemplates.map(t => t.template_id);
            const { data: templateItems } = await supabase
                .from('ChecklistTemplateItem')
                .select('*')
                .in('template_id', orderingTemplateIds)
                .eq('is_active', true);

            const { data: existingShiftItems } = await supabase
                .from('ShiftChecklistItem')
                .select('task_text')
                .eq('shift_id', shiftId);

            const existingTasksSet = new Set((existingShiftItems || []).map((item: any) => item.task_text));
            const addedCategoryIds = new Set<string>();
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
                            console.warn(`[ChecklistEngine] Skip category "${cat.category_name}": restricted to "owner", employee is "${empRole}".`);
                            continue;
                        }
                        if (respRole === 'manager' && empRole !== 'owner' && empRole !== 'manager') {
                            console.warn(`[ChecklistEngine] Skip category "${cat.category_name}": restricted to "manager", employee is "${empRole}".`);
                            continue;
                        }

                        // Check if a template item exists for this category
                        const customItem = templateItems?.find((item: any) => 
                            item.template_id === t.template_id && 
                            item.instructions?.includes(`[category_id:${cat.category_id}]`)
                        );

                        const taskText = customItem ? customItem.task_text : `Order ${cat.category_name}`;
                        if (existingTasksSet.has(taskText) || addedCategoryIds.has(cat.category_id)) {
                            console.log(`[ChecklistEngine] Skip duplicate category task "${taskText}" for shift ${shiftId}`);
                            continue;
                        }

                        addedCategoryIds.add(cat.category_id);

                        const itemInstructions = customItem 
                            ? customItem.instructions 
                            : `Complete product order checklist tasks for ${cat.category_name}. [category_id:${cat.category_id}]`;

                        newItems.push({
                            shift_id: shiftId,
                            business_id: businessId,
                            task_text: taskText,
                            instructions: itemInstructions,
                            is_required: customItem ? customItem.is_required : true,
                            proof_image_required: customItem ? customItem.proof_image_required : false,
                            sort_order: currentSortOrder++,
                            status: 'pending',
                            reason: null,
                            completed_by: null,
                            completed_at: null,
                            source_template_id: t.template_id,
                            source_item_id: customItem ? customItem.item_id : null
                        });
                    }
                }
            }
        }

        if (newItems.length === 0) {
            console.log(`[ChecklistEngine] No items to insert for shift ${shiftId}`);
            return;
        }

        // 4. Batch insert into ShiftChecklistItem
        const { data: insertedItems, error: insertError } = await supabase
            .from('ShiftChecklistItem')
            .insert(newItems)
            .select();

        if (insertError) throw insertError;

        console.log(`[ChecklistEngine] Successfully copied ${newItems.length} tasks to shift ${shiftId}`);

        // 5. Trigger ordering tasks generation and linkage
    } catch (err) {
        console.error('[ChecklistEngine] Failed to copy template tasks:', err);
        throw err;
    }
}

/**
 * Returns task progress for a shift
 */
export async function getShiftChecklistProgress(shiftId: string, supabase: SupabaseClient) {
    const { data: items, error } = await supabase
        .from('ShiftChecklistItem')
        .select('status, is_required')
        .eq('shift_id', shiftId);

    if (error) throw error;
    if (!items) return { total: 0, done: 0, pending: 0, not_done: 0, not_applicable: 0, required_pending: 0 };

    const stats = items.reduce((acc, item) => {
        acc.total++;
        acc[item.status as ShiftChecklistItemStatus]++;
        if (item.is_required && item.status === 'pending') {
            acc.required_pending++;
        }
        return acc;
    }, { total: 0, done: 0, pending: 0, not_done: 0, not_applicable: 0, required_pending: 0 });

    return stats;
}

/**
 * Validates if an employee can clock out.
 * Blocks only if required tasks are incomplete:
 * - Status is 'pending'
 * - Status is 'not_done' and reason is empty/missing
 */
export async function validateClockOutChecklist(shiftId: string, supabase: SupabaseClient) {
    const { data: items, error } = await supabase
        .from('ShiftChecklistItem')
        .select('task_text, status, reason')
        .eq('shift_id', shiftId)
        .eq('is_required', true);

    if (error) throw error;

    const incompleteRequiredTasks = items?.filter(item =>
        item.status === 'pending' ||
        (item.status === 'not_done' && (!item.reason || item.reason.trim() === ''))
    ) || [];

    const pendingCount = incompleteRequiredTasks.length;

    return {
        blocked: pendingCount > 0,
        pendingCount,
        pendingTasks: incompleteRequiredTasks.map(i => i.task_text)
    };
}

/**
 * Triggers an in-app + push notification to the employee about their shift checklist.
 * - CLOCK_IN_REMINDER: sent when they clock in and have pending checklist tasks
 * - CLOCK_OUT_BLOCKED: sent when they try to clock out with incomplete required tasks
 */
export async function notifyChecklistStatus(
    userId: string,
    businessId: string,
    type: 'CLOCK_IN_REMINDER' | 'CLOCK_OUT_BLOCKED',
    shiftType: string,
    pendingCount: number,
    shiftId?: string
) {
    const title = type === 'CLOCK_IN_REMINDER' ? '📋 Shift Checklist' : '⚠️ Clock-Out Blocked';
    const message = type === 'CLOCK_IN_REMINDER'
        ? `You've clocked in for your ${shiftType} shift. You have ${pendingCount} task${pendingCount !== 1 ? 's' : ''} to complete — open the app to get started.`
        : `Clock-out blocked — you have ${pendingCount} required task${pendingCount !== 1 ? 's' : ''} to complete. Finish your checklist, then try again.`;

    await createNotification({
        business_id: businessId,
        user_ids: [userId],
        type: 'CHECKLIST_REMINDER',
        title,
        message,
        entity_id: shiftId || null,
        entity_type: 'shift',
        link_url: shiftId ? `/shifts?shiftId=${shiftId}` : '/shifts'
    });
}

/**
 * Duplicates a checklist from one shift to another (used during roster copying).
 * Resets all statuses to 'pending' and clears completion data.
 */
export async function duplicateChecklist(
    sourceShiftId: string,
    targetShiftId: string,
    businessId: string,
    supabase: SupabaseClient
) {
    try {
        // 1. Fetch source checklist items
        const { data: sourceItems, error: fetchError } = await supabase
            .from('ShiftChecklistItem')
            .select('*')
            .eq('shift_id', sourceShiftId);

        if (fetchError) throw fetchError;
        if (!sourceItems || sourceItems.length === 0) return;

        // Extract unique template IDs attached to the source shift
        const templateIds = Array.from(
            new Set(
                sourceItems
                    .map(item => item.source_template_id)
                    .filter((id): id is string => id !== null && id !== undefined)
            )
        );

        const newItems: ShiftChecklistItemInsert[] = [];
        let currentSortOrder = 0;

        // Fetch latest active tasks for the referenced templates
        const templateItemsMap = new Map<string, any[]>();
        if (templateIds.length > 0) {
            const { data: latestItems, error: latestItemsError } = await supabase
                .from('ChecklistTemplateItem')
                .select('*')
                .in('template_id', templateIds)
                .eq('is_active', true);

            if (latestItemsError) {
                console.error('[ChecklistEngine] Failed to fetch latest template items for duplication:', latestItemsError);
            } else if (latestItems) {
                // Group template items by template_id
                latestItems.forEach((item: any) => {
                    const tId = item.template_id;
                    if (!templateItemsMap.has(tId)) {
                        templateItemsMap.set(tId, []);
                    }
                    templateItemsMap.get(tId)!.push(item);
                });
            }
        }

        // For each template, add its latest active items
        templateIds.forEach(tId => {
            const items = templateItemsMap.get(tId) || [];
            // Sort by their defined sort_order
            items.sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
            
            items.forEach(item => {
                newItems.push({
                    shift_id: targetShiftId,
                    business_id: businessId,
                    task_text: item.task_text,
                    instructions: item.instructions,
                    is_required: item.is_required,
                    proof_image_required: item.proof_image_required || false,
                    sort_order: currentSortOrder++,
                    status: 'pending',
                    reason: null,
                    completed_by: null,
                    completed_at: null,
                    source_template_id: item.template_id,
                    source_item_id: item.item_id,
                    item_type: item.item_type || 'task',
                    compliance_template_id: item.compliance_template_id || null
                });
            });
        });

        // Copy any custom ad-hoc tasks that do not belong to any template
        const adHocItems = sourceItems.filter(item => !item.source_template_id);
        adHocItems.sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
        
        adHocItems.forEach(item => {
            newItems.push({
                shift_id: targetShiftId,
                business_id: businessId,
                task_text: item.task_text,
                instructions: item.instructions,
                is_required: item.is_required,
                proof_image_required: item.proof_image_required || false,
                sort_order: currentSortOrder++,
                status: 'pending',
                reason: null,
                completed_by: null,
                completed_at: null,
                source_template_id: null,
                source_item_id: null
            });
        });

        if (newItems.length > 0) {
            const { error: insertError } = await supabase
                .from('ShiftChecklistItem')
                .insert(newItems);

            if (insertError) throw insertError;
        }
    } catch (err) {
        console.error(`[ChecklistEngine] Failed to duplicate checklist from ${sourceShiftId} to ${targetShiftId}:`, err);
    }
}

/**
 * Duplicates checklists in bulk from source shifts to target shifts.
 * This avoids the N+1 database queries problem when duplicating rosters.
 */
export async function duplicateChecklistsBulk(
    mappings: { sourceShiftId: string; targetShiftId: string }[],
    businessId: string,
    supabase: SupabaseClient
) {
    try {
        if (mappings.length === 0) return;

        const sourceShiftIds = mappings.map(m => m.sourceShiftId);
        
        // 1. Fetch source checklist items for all source shifts
        const { data: allSourceItems, error: fetchError } = await supabase
            .from('ShiftChecklistItem')
            .select('*')
            .in('shift_id', sourceShiftIds);

        if (fetchError) throw fetchError;
        if (!allSourceItems || allSourceItems.length === 0) return;

        // Group source items by shift_id
        const itemsByShift = new Map<string, any[]>();
        allSourceItems.forEach(item => {
            if (!itemsByShift.has(item.shift_id)) {
                itemsByShift.set(item.shift_id, []);
            }
            itemsByShift.get(item.shift_id)!.push(item);
        });

        // Extract unique template IDs attached to any of the source shifts
        const templateIds = Array.from(
            new Set(
                allSourceItems
                    .map(item => item.source_template_id)
                    .filter((id): id is string => id !== null && id !== undefined)
            )
        );

        // Fetch latest active tasks for the referenced templates in bulk
        const templateItemsMap = new Map<string, any[]>();
        if (templateIds.length > 0) {
            const { data: latestItems, error: latestItemsError } = await supabase
                .from('ChecklistTemplateItem')
                .select('*')
                .in('template_id', templateIds)
                .eq('is_active', true);

            if (latestItemsError) {
                console.error('[ChecklistEngine] Failed to fetch latest template items for bulk duplication:', latestItemsError);
            } else if (latestItems) {
                // Group template items by template_id
                latestItems.forEach((item: any) => {
                    const tId = item.template_id;
                    if (!templateItemsMap.has(tId)) {
                        templateItemsMap.set(tId, []);
                    }
                    templateItemsMap.get(tId)!.push(item);
                });
            }
        }

        const newItems: ShiftChecklistItemInsert[] = [];

        // For each mapping, build the new items
        mappings.forEach(({ sourceShiftId, targetShiftId }) => {
            const sourceItems = itemsByShift.get(sourceShiftId) || [];
            if (sourceItems.length === 0) return;

            // Extract template IDs for this specific shift
            const shiftTemplateIds = Array.from(
                new Set(
                    sourceItems
                        .map(item => item.source_template_id)
                        .filter((id): id is string => id !== null && id !== undefined)
                )
            );

            let currentSortOrder = 0;

            // For each template on this shift, add its latest active items
            shiftTemplateIds.forEach(tId => {
                const items = [...(templateItemsMap.get(tId) || [])];
                // Sort by their defined sort_order
                items.sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
                
                items.forEach(item => {
                    newItems.push({
                        shift_id: targetShiftId,
                        business_id: businessId,
                        task_text: item.task_text,
                        instructions: item.instructions,
                        is_required: item.is_required,
                        proof_image_required: item.proof_image_required || false,
                        sort_order: currentSortOrder++,
                        status: 'pending',
                        reason: null,
                        completed_by: null,
                        completed_at: null,
                        source_template_id: item.template_id,
                        source_item_id: item.item_id,
                        item_type: item.item_type || 'task',
                        compliance_template_id: item.compliance_template_id || null
                    });
                });
            });

            // Copy any custom ad-hoc tasks that do not belong to any template for this shift
            const adHocItems = sourceItems.filter(item => !item.source_template_id);
            adHocItems.sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
            
            adHocItems.forEach(item => {
                newItems.push({
                    shift_id: targetShiftId,
                    business_id: businessId,
                    task_text: item.task_text,
                    instructions: item.instructions,
                    is_required: item.is_required,
                    proof_image_required: item.proof_image_required || false,
                    sort_order: currentSortOrder++,
                    status: 'pending',
                    reason: null,
                    completed_by: null,
                    completed_at: null,
                    source_template_id: null,
                    source_item_id: null
                });
            });
        });

        if (newItems.length > 0) {
            const { error: insertError } = await supabase
                .from('ShiftChecklistItem')
                .insert(newItems);

            if (insertError) throw insertError;
        }
    } catch (err) {
        console.error('[ChecklistEngine] Bulk duplication failed:', err);
        throw err;
    }
}


/**
 * Validates if an employee can clock out based on daily ordering requirements.
 * Delegated to the order guide engine.
 */
export async function validateClockOutOrdering(
    shiftId: string,
    businessId: string,
    date: string,
    supabase: SupabaseClient
) {
    return validateOrderCompletion(businessId, date, shiftId, supabase);
}

/**
 * Synchronize a new template task to all active/modifiable shifts that should have this template.
 */
export async function syncTemplateItemInsert(
    itemId: string,
    businessId: string,
    supabase: SupabaseClient,
    itemData?: ChecklistTemplateItem
) {
    try {
        let item = itemData;
        if (!item) {
            const { data, error } = await supabase
                .from('ChecklistTemplateItem')
                .select('*')
                .eq('item_id', itemId)
                .single();
            if (error || !data) {
                console.error('[ChecklistEngine] Template item not found for sync insert:', itemId);
                return;
            }
            item = data;
        }

        if (!item) return;
        if (!item.is_active) return;

        // Fetch modifiable shifts
        const tz = await getBusinessTimezone(businessId);
        const nowStr = new Date().toISOString();
        const nowBusinessDate = getDateInTimezone(nowStr, tz);
        const nowBusinessTime = getTimeInTimezone(nowStr, tz);
        const nowBusinessTimestamp = `${nowBusinessDate}T${nowBusinessTime}:00`;

        const { data: shifts, error: shiftsError } = await supabase
            .from('Shift')
            .select('shift_id, shift_status, start_time, end_time, shift_type, shift_date')
            .eq('business_id', businessId)
            .or(`shift_status.eq.draft,end_time.gte.${nowBusinessTimestamp}`);

        if (shiftsError || !shifts || shifts.length === 0) return;

        const modifiableShifts = shifts.filter(s => {
            if (s.shift_status === 'draft') return true;
            if (s.shift_status === 'published' && nowBusinessTimestamp < s.end_time) return true;
            return false;
        });

        if (modifiableShifts.length === 0) return;

        const modifiableShiftIds = modifiableShifts.map(s => s.shift_id);

        // Fetch template category to apply frequency scheduling rules
        const { data: template } = await supabase
            .from('ChecklistTemplate')
            .select('category, selected_categories')
            .eq('template_id', item.template_id)
            .single();

        const category = template?.category;
        const scheduleDay = template?.selected_categories?.[0] || "1";

        // Fetch default mapping for this template
        const { data: defaultMappings } = await supabase
            .from('ShiftTypeTemplateDefault')
            .select('shift_type')
            .eq('business_id', businessId)
            .eq('template_id', item.template_id);

        const defaultShiftTypes = new Set((defaultMappings || []).map(m => m.shift_type.toLowerCase()));

        // Fetch manual attachments
        const { data: manualShifts } = await supabase
            .from('ShiftChecklistItem')
            .select('shift_id')
            .eq('source_template_id', item.template_id)
            .in('shift_id', modifiableShiftIds);

        const shiftsWithTemplate = new Set((manualShifts || []).map(ms => ms.shift_id));

        const shiftsToInsert = modifiableShifts.filter(s => {
            const hasMapping = defaultShiftTypes.has(s.shift_type.toLowerCase()) || shiftsWithTemplate.has(s.shift_id);
            if (!hasMapping) return false;

            // Apply category frequency filters
            const dateStr = s.shift_date.includes('T') ? s.shift_date.split('T')[0] : s.shift_date;
            const date = new Date(dateStr);
            const dayOfWeek = date.getUTCDay();
            const dayOfMonth = date.getUTCDate();

            if (category === 'weekly') {
                return dayOfWeek === parseInt(scheduleDay, 10);
            }
            if (category === 'fortnightly') {
                const targetDayOfWeek = parseInt(scheduleDay, 10);
                const weekNo = (targetDayOfWeek === 0) ? getWeekNumberSundayStart(date) : getWeekNumber(date);
                const isOddWeek = weekNo % 2 === 1;
                return dayOfWeek === targetDayOfWeek && isOddWeek;
            }
            if (category === 'monthly') {
                return isTargetDayOfMonth(date, scheduleDay);
            }
            return true;
        });

        if (shiftsToInsert.length > 0) {
            for (const shift of shiftsToInsert) {
                // Double check to prevent duplicate key
                const { data: exists } = await supabase
                    .from('ShiftChecklistItem')
                    .select('checklist_item_id')
                    .eq('shift_id', shift.shift_id)
                    .eq('source_item_id', item.item_id)
                    .maybeSingle();

                if (exists) continue;

                const { data: lastItem } = await supabase
                    .from('ShiftChecklistItem')
                    .select('sort_order')
                    .eq('shift_id', shift.shift_id)
                    .order('sort_order', { ascending: false })
                    .limit(1)
                    .maybeSingle();

                const newSortOrder = (lastItem?.sort_order ?? -1) + 1;

                await supabase
                    .from('ShiftChecklistItem')
                    .insert({
                        shift_id: shift.shift_id,
                        business_id: businessId,
                        task_text: item.task_text,
                        instructions: item.instructions,
                        is_required: item.is_required,
                        proof_image_required: item.proof_image_required || false,
                        sort_order: newSortOrder,
                        status: 'pending',
                        source_template_id: item.template_id,
                        source_item_id: item.item_id,
                        item_type: item.item_type || 'task',
                        compliance_template_id: item.compliance_template_id || null
                    });
            }
        }
    } catch (err) {
        console.error('[ChecklistEngine] Error syncing template item insert:', err);
    }
}

/**
 * Synchronize template task updates/deactivation to active/modifiable shifts.
 */
export async function syncTemplateItemUpdate(
    itemId: string,
    businessId: string,
    supabase: SupabaseClient,
    itemData?: ChecklistTemplateItem
) {
    try {
        let item = itemData;
        if (!item) {
            const { data, error } = await supabase
                .from('ChecklistTemplateItem')
                .select('*')
                .eq('item_id', itemId)
                .single();
            if (error || !data) {
                console.error('[ChecklistEngine] Template item not found for sync update:', itemId);
                return;
            }
            item = data;
        }

        if (!item) return;

        // Fetch modifiable shifts
        const tz = await getBusinessTimezone(businessId);
        const nowStr = new Date().toISOString();
        const nowBusinessDate = getDateInTimezone(nowStr, tz);
        const nowBusinessTime = getTimeInTimezone(nowStr, tz);
        const nowBusinessTimestamp = `${nowBusinessDate}T${nowBusinessTime}:00`;

        const { data: shifts, error: shiftsError } = await supabase
            .from('Shift')
            .select('shift_id, shift_status, start_time, end_time, shift_type, shift_date')
            .eq('business_id', businessId)
            .or(`shift_status.eq.draft,end_time.gte.${nowBusinessTimestamp}`);

        if (shiftsError || !shifts || shifts.length === 0) return;

        const modifiableShifts = shifts.filter(s => {
            if (s.shift_status === 'draft') return true;
            if (s.shift_status === 'published' && nowBusinessTimestamp < s.end_time) return true;
            return false;
        });

        if (modifiableShifts.length === 0) return;

        const modifiableShiftIds = modifiableShifts.map(s => s.shift_id);

        if (!item.is_active) {
            // Delete from modifiable shifts if deactivated, but only if they are still pending
            await supabase
                .from('ShiftChecklistItem')
                .delete()
                .eq('source_item_id', itemId)
                .eq('status', 'pending')
                .in('shift_id', modifiableShiftIds);

            // Nullify template links for completed tasks so they remain in history but are detached
            await supabase
                .from('ShiftChecklistItem')
                .update({ source_item_id: null, source_template_id: null })
                .eq('source_item_id', itemId)
                .neq('status', 'pending')
                .in('shift_id', modifiableShiftIds);
        } else {
            // Fetch template category to apply frequency scheduling rules
            const { data: template } = await supabase
                .from('ChecklistTemplate')
                .select('category, selected_categories')
                .eq('template_id', item.template_id)
                .single();

            const category = template?.category;
            const scheduleDay = template?.selected_categories?.[0] || "1";

            // Update existing checklist items in modifiable shifts
            await supabase
                .from('ShiftChecklistItem')
                .update({
                    task_text: item.task_text,
                    instructions: item.instructions,
                    is_required: item.is_required,
                    proof_image_required: item.proof_image_required,
                    sort_order: item.sort_order,
                    item_type: item.item_type || 'task',
                    compliance_template_id: item.compliance_template_id || null
                })
                .eq('source_item_id', itemId)
                .in('shift_id', modifiableShiftIds);

            // Reactivate/Add if shift should have template but does not have this item
            const { data: existingItems } = await supabase
                .from('ShiftChecklistItem')
                .select('shift_id')
                .eq('source_item_id', itemId)
                .in('shift_id', modifiableShiftIds);

            const shiftsWithItem = new Set((existingItems || []).map(ei => ei.shift_id));

            // Fetch default mapping
            const { data: defaultMappings } = await supabase
                .from('ShiftTypeTemplateDefault')
                .select('shift_type')
                .eq('business_id', businessId)
                .eq('template_id', item.template_id);

            const defaultShiftTypes = new Set((defaultMappings || []).map(m => m.shift_type.toLowerCase()));

            // Fetch manual attachments
            const { data: manualShifts } = await supabase
                .from('ShiftChecklistItem')
                .select('shift_id')
                .eq('source_template_id', item.template_id)
                .in('shift_id', modifiableShiftIds);

            const shiftsWithTemplate = new Set((manualShifts || []).map(ms => ms.shift_id));

            const shiftsToInsert = modifiableShifts.filter(s => {
                const isMappedDefault = defaultShiftTypes.has(s.shift_type.toLowerCase());
                const isManuallyAttached = shiftsWithTemplate.has(s.shift_id);
                const hasItemAlready = shiftsWithItem.has(s.shift_id);
                const hasMapping = (isMappedDefault || isManuallyAttached) && !hasItemAlready;
                if (!hasMapping) return false;

                // Apply category frequency filters
                const dateStr = s.shift_date.includes('T') ? s.shift_date.split('T')[0] : s.shift_date;
                const date = new Date(dateStr);
                const dayOfWeek = date.getUTCDay();
                const dayOfMonth = date.getUTCDate();

                if (category === 'weekly') {
                    return dayOfWeek === parseInt(scheduleDay, 10);
                }
                if (category === 'fortnightly') {
                    const targetDayOfWeek = parseInt(scheduleDay, 10);
                    const weekNo = (targetDayOfWeek === 0) ? getWeekNumberSundayStart(date) : getWeekNumber(date);
                    const isOddWeek = weekNo % 2 === 1;
                    return dayOfWeek === targetDayOfWeek && isOddWeek;
                }
                if (category === 'monthly') {
                    return isTargetDayOfMonth(date, scheduleDay);
                }
                return true;
            });

            if (shiftsToInsert.length > 0) {
                for (const shift of shiftsToInsert) {
                    const { data: lastItem } = await supabase
                        .from('ShiftChecklistItem')
                        .select('sort_order')
                        .eq('shift_id', shift.shift_id)
                        .order('sort_order', { ascending: false })
                        .limit(1)
                        .maybeSingle();

                    const newSortOrder = (lastItem?.sort_order ?? -1) + 1;

                    await supabase
                        .from('ShiftChecklistItem')
                        .insert({
                            shift_id: shift.shift_id,
                            business_id: businessId,
                            task_text: item.task_text,
                            instructions: item.instructions,
                            is_required: item.is_required,
                            proof_image_required: item.proof_image_required || false,
                            sort_order: newSortOrder,
                            status: 'pending',
                            source_template_id: item.template_id,
                            source_item_id: item.item_id,
                            item_type: item.item_type || 'task',
                            compliance_template_id: item.compliance_template_id || null
                        });
                }
            }
        }
    } catch (err) {
        console.error('[ChecklistEngine] Error syncing template item update:', err);
    }
}

/**
 * Delete a template item from modifiable shifts, and nullify references for history.
 */
export async function syncTemplateItemDelete(
    itemId: string,
    businessId: string,
    supabase: SupabaseClient
) {
    try {
        // Fetch modifiable shifts
        const tz = await getBusinessTimezone(businessId);
        const nowStr = new Date().toISOString();
        const nowBusinessDate = getDateInTimezone(nowStr, tz);
        const nowBusinessTime = getTimeInTimezone(nowStr, tz);
        const nowBusinessTimestamp = `${nowBusinessDate}T${nowBusinessTime}:00`;

        const { data: shifts, error: shiftsError } = await supabase
            .from('Shift')
            .select('shift_id, shift_status, start_time, end_time')
            .eq('business_id', businessId)
            .or(`shift_status.eq.draft,end_time.gte.${nowBusinessTimestamp}`);

        if (shiftsError || !shifts) {
            console.error('[ChecklistEngine] Failed to fetch shifts for delete sync:', shiftsError);
            return;
        }

        const modifiableShifts = shifts.filter(s => {
            if (s.shift_status === 'draft') return true;
            if (s.shift_status === 'published' && nowBusinessTimestamp < s.end_time) return true;
            return false;
        });

        const modifiableShiftIds = modifiableShifts.map(s => s.shift_id);

        if (modifiableShiftIds.length > 0) {
            // Delete pending items from modifiable shifts
            await supabase
                .from('ShiftChecklistItem')
                .delete()
                .eq('source_item_id', itemId)
                .eq('status', 'pending')
                .in('shift_id', modifiableShiftIds);

            // Nullify template links for completed tasks so they remain in history but are detached
            await supabase
                .from('ShiftChecklistItem')
                .update({ source_item_id: null, source_template_id: null })
                .eq('source_item_id', itemId)
                .neq('status', 'pending')
                .in('shift_id', modifiableShiftIds);
        }

        // Set source_item_id to null for historical shifts to satisfy FK constraints when template item is deleted
        await supabase
            .from('ShiftChecklistItem')
            .update({ source_item_id: null })
            .eq('source_item_id', itemId);
    } catch (err) {
        console.error('[ChecklistEngine] Error syncing template item delete:', err);
    }
}

/**
 * Bulk synchronize template items to modifiable shifts.
 */
export async function syncTemplateItemsBulk(
    items: ChecklistTemplateItem[],
    businessId: string,
    supabase: SupabaseClient
) {
    for (const item of items) {
        await syncTemplateItemUpdate(item.item_id, businessId, supabase, item);
    }
}

/**
 * Checks if a specific checklist item is an ordering task.
 * If yes, verifies if all today's ordering tasks are completed.
 * Returns { allowed: true } or { allowed: false, message: string }.
 */
export async function verifyOrderingTaskCompleteness(
    checklistitem: { task_text: string; source_template_id: string | null; business_id: string; shift_id: string; current_status?: string },
    supabase: SupabaseClient
): Promise<{ allowed: boolean; message?: string }> {
    // 1. Check if the task is ordering-related
    let isOrdering = checklistitem.task_text?.toLowerCase().includes('ordering') ||
        checklistitem.task_text?.toLowerCase().includes('order guide');

    if (!isOrdering && checklistitem.source_template_id) {
        const { data: template } = await supabase
            .from('ChecklistTemplate')
            .select('category')
            .eq('template_id', checklistitem.source_template_id)
            .maybeSingle();
        if (template?.category?.toLowerCase() === 'ordering') {
            isOrdering = true;
        }
    }

    if (!isOrdering) return { allowed: true };

    // 2. If the task is already confirmed as 'done', allow it.
    if (checklistitem.current_status === 'done') {
        return { allowed: true };
    }

    // 3. Fetch the shift details to get the date
    const { data: shift } = await supabase
        .from('Shift')
        .select('shift_date')
        .eq('shift_id', checklistitem.shift_id)
        .single();

    if (!shift) return { allowed: true };

    // Extract the category name from task_text (e.g. "Order Fruit & Veg" -> "Fruit & Veg")
    let categoryName = '';
    if (checklistitem.task_text.startsWith('Order ')) {
        categoryName = checklistitem.task_text.substring(6).trim();
    }

    if (!categoryName) return { allowed: true };

    // 4. Resolve the category ID
    const { data: category } = await supabase
        .from('OrderCategory')
        .select('category_id')
        .eq('business_id', checklistitem.business_id)
        .eq('category_name', categoryName)
        .eq('is_active', true)
        .eq('is_archived', false)
        .maybeSingle();

    if (!category) return { allowed: true };

    // 5. Query if there is a finalized report for this category and shift date
    const { data: auditReports } = await supabase
        .from('AuditLog')
        .select('after_value')
        .eq('business_id', checklistitem.business_id)
        .eq('table_name', 'OrderReport')
        .eq('record_id', category.category_id);

    const targetShiftId = checklistitem.shift_id || null;
    const hasReport = (auditReports || []).some((r: any) => 
        r.after_value?.date === shift.shift_date && 
        (r.after_value?.shiftId || null) === targetShiftId
    );

    if (!hasReport) {
        return {
            allowed: false,
            message: `Cannot mark ordering checklist task as done. You still have pending items in Today's Orders for "${categoryName}". Please confirm the order on the ordering page.`
        };
    }

    return { allowed: true };
}

/**
 * Automatically checks if all daily order tasks for a given shift and category
 * are completed, and if so, marks the corresponding checklist task as 'done'.
 * If they are not all completed, sets the status back to 'pending'.
 */
export async function autoUpdateChecklistStatus(
    shiftId: string,
    categoryId: string,
    supabase: SupabaseClient
) {
    try {
        // 1. Get the category name
        const { data: category } = await supabase
            .from('OrderCategory')
            .select('category_name')
            .eq('category_id', categoryId)
            .single();

        if (!category) return;

        // 2. Fetch the shift details to get the date
        const { data: shift } = await supabase
            .from('Shift')
            .select('shift_date, business_id')
            .eq('shift_id', shiftId)
            .single();

        if (!shift) return;

        // 3. Query if there is a finalized report for this category and shift date
        const { data: auditReports } = await supabase
            .from('AuditLog')
            .select('after_value')
            .eq('business_id', shift.business_id)
            .eq('table_name', 'OrderReport')
            .eq('record_id', categoryId);

        const targetShiftId = shiftId || null;
        const hasReport = (auditReports || []).some((r: any) => 
            r.after_value?.date === shift.shift_date && 
            (r.after_value?.shiftId || null) === targetShiftId
        );
        const allCompleted = hasReport;

        // 4. Find the matching ShiftChecklistItem
        const targetTaskText = `Order ${category.category_name}`;

        const { data: checklistItem } = await supabase
            .from('ShiftChecklistItem')
            .select('*')
            .eq('shift_id', shiftId)
            .eq('task_text', targetTaskText)
            .eq('is_active', true)
            .maybeSingle();

        if (checklistItem) {
            const newStatus = allCompleted ? 'done' : 'pending';
            if (checklistItem.status !== newStatus) {
                await supabase
                    .from('ShiftChecklistItem')
                    .update({ status: newStatus })
                    .eq('checklist_item_id', checklistItem.checklist_item_id);
            }
        }
    } catch (err) {
        console.error('[autoUpdateChecklistStatus] Error:', err);
    }
}




