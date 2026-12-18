import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getBusinessTimezone } from '@/lib/auth';
import { requireAnyPermission, requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse, validateRequiredFields } from '@/lib/api-helpers';
import { assertBelongsToBusiness } from '@/lib/tenant';
import { businessNow, hasShiftEnded, localDateOf } from '@/lib/business-time';
import { describeDueTime, parseDueTimes } from '@/lib/scheduled-tasks';
import { buildTemplateTasks, linkShopTasks, loadScheduleContexts, rememberAttachedTemplates, roleMayOrderCategory, shiftTaskKey } from '@/lib/checklist-engine';
import { categoryOrdersOnDate } from '@/lib/order-guide-engine';
import { callerEmployeeId, canManageShiftTasks } from '@/lib/roster-guards';

/*
 * A shift's task list belongs to TASK MANAGEMENT, not to the roster.
 *
 * Rostering someone and deciding what they must do on that shift are two
 * different jobs, and an owner grants them separately: "Roster: Full access"
 * publishes and staffs the roster, and adding tasks to a shift needs Task
 * Management on top. 'shifts' is accepted on the READ only, because this is
 * also how a person works through the checklist on their OWN shift — and then
 * only for a shift assigned to them. Adding or attaching tasks needs Task
 * Management (ROSTER_AUDIT.md 1.2).
 */

const DAY_NAMES: Record<string, string> = {
    Sun: 'Sunday', Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday',
};

/** "Monday, Wednesday and Friday" */
function listDays(days: string[]): string {
    const names = days.map(d => DAY_NAMES[d] ?? d);
    return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * Why attaching these templates gave no tasks, in plain words: a short
 * message for the toast, and one line per template for its details. The most
 * common cause is a template whose name lists different days from its order
 * category's order days — the category's days are the ones that count.
 */
function explainNoTasks(
    templates: { template_id: string; name: string; category: string | null; selected_categories?: string[] | null }[],
    templateItems: { template_id: string; due_times?: unknown }[],
    categories: { category_id: string; category_name: string; responsible_role?: string | null; order_days?: string[] | null }[],
    shiftDate: string,
    empRole: string
): { message: string; details: string[] } {
    const weekday = DAY_NAMES[['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(`${shiftDate}T00:00:00Z`).getUTCDay()]];
    const details: string[] = [];
    const notOrderedToday: string[] = [];

    for (const t of templates) {
        if (t.category !== 'ordering') {
            const own = templateItems.filter(i => i.template_id === t.template_id);
            if (own.length === 0) {
                details.push(`"${t.name}" has no tasks in it yet. Add tasks to it in Task Management.`);
            } else if (own.every(i => parseDueTimes(i.due_times).length > 0)) {
                // Timed tasks (migration 069) go only on shifts working at their due time.
                const times = Array.from(new Set(own.flatMap(i => parseDueTimes(i.due_times).map(d => describeDueTime(d)))));
                details.push(`"${t.name}" only has timed tasks (${times.join(', ')}), and this shift is not working at those times.`);
            }
            continue;
        }

        const selected = t.selected_categories || [];
        const cats = selected.length > 0 ? categories.filter(c => selected.includes(c.category_id)) : categories;
        if (selected.length > cats.length) {
            details.push(`"${t.name}" uses an order category that is switched off or archived. Turn it back on in the Order Guide, or pick another category for this template.`);
        }
        if (selected.length === 0 && cats.length === 0) {
            details.push(`"${t.name}" has no order categories to order. Set up categories in the Order Guide first.`);
        }

        for (const cat of cats) {
            const days = cat.order_days ?? [];
            if (!roleMayOrderCategory(empRole, cat.responsible_role)) {
                details.push(`"${cat.category_name}" (in "${t.name}") can only be ordered by a ${cat.responsible_role}. The person on this shift is ${empRole === 'employee' ? 'an employee' : `a ${empRole}`}.`);
            } else if (!categoryOrdersOnDate(cat, shiftDate)) {
                notOrderedToday.push(cat.category_name);
                details.push(`"${t.name}" uses the order category "${cat.category_name}", which is ordered on ${listDays(days)}. This shift is on ${weekday}, so there is nothing to order. If the template name lists other days, change the order days of "${cat.category_name}" in the Order Guide to match.`);
            } else {
                details.push(`"${cat.category_name}" (in "${t.name}") is already added by another template you picked.`);
            }
        }
    }

    if (details.length === 0) details.push('These templates have no active tasks. Add tasks to them in Task Management.');

    const message = notOrderedToday.length > 0 && notOrderedToday.length === details.length
        ? notOrderedToday.length === 1
            ? `No tasks added. ${notOrderedToday[0]} is not ordered on ${weekday}s.`
            : `No tasks added. None of these orders happen on ${weekday}s.`
        : 'No tasks added for this shift.';

    return { message, details };
}

/**
 * Timed checks first, by due time (the owner's "sorted by time"), then every
 * other task in its own order, then monthly tasks by deadline. A list with
 * no shared tasks comes back exactly as it was.
 */
function orderBySchedule<T extends { shop?: Record<string, unknown> | null }>(items: T[]): T[] {
    const due = (t: T) => String(t.shop?.due_local ?? '');
    const timed = items.filter(t => t.shop?.kind === 'timed').sort((a, b) => due(a).localeCompare(due(b)));
    const monthly = items.filter(t => t.shop?.kind === 'monthly').sort((a, b) => due(a).localeCompare(due(b)));
    if (timed.length + monthly.length === 0) return items;
    return [...timed, ...items.filter(t => !t.shop), ...monthly];
}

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

        // The shift must be in the caller's business. Anyone without Task
        // Management (staff, and 'My Shifts' roles) may only read the list
        // of a PUBLISHED shift assigned to THEM (1.3). The check used to be an
        // empty `if`, and it compared the shift's employee_id to the caller's
        // user_id — two different ids — so any colleague's list was readable.
        const { data: shift } = await supabase
            .from('Shift')
            .select('employee_id, shift_status')
            .eq('shift_id', id)
            .eq('business_id', authUser.business_id)
            .maybeSingle();
        if (!shift) return errorResponse('Shift not found', 404);

        if (!canManageShiftTasks(authUser, 'read')) {
            const ownId = await callerEmployeeId(authUser, supabase);
            if (!ownId || shift.employee_id !== ownId || shift.shift_status !== 'published') {
                return errorResponse('Shift not found', 404);
            }
        }

        const { data: items, error } = await supabase
            .from('ShiftChecklistItem')
            .select('*')
            .eq('shift_id', id)
            .order('sort_order', { ascending: true });

        if (error) return errorResponse(error.message, 400);

        // Who ticked each task. A shift can change hands after tasks were done,
        // so the list shows "Done by <name>" rather than implying the current
        // assignee did it. Names only, and only for this business's people.
        // Staff are found in Employee (most completers have no User row);
        // owners without an Employee row fall back to User. Read with the admin
        // client because Employee rows are hidden from staff sessions by RLS.
        const completerIds = Array.from(new Set(items.map((i: { completed_by: string | null }) => i.completed_by).filter(Boolean))) as string[];
        const nameById = new Map<string, string>();
        if (completerIds.length > 0) {
            const admin = createAdminClient();
            const { data: employees } = await admin
                .from('Employee')
                .select('user_id, first_name, last_name')
                .eq('business_id', authUser.business_id)
                .in('user_id', completerIds);
            for (const e of employees || []) {
                if (e.user_id) nameById.set(e.user_id, [e.first_name, e.last_name].filter(Boolean).join(' '));
            }
            const missing = completerIds.filter(uid => !nameById.has(uid));
            if (missing.length > 0) {
                const { data: users } = await admin
                    .from('User')
                    .select('user_id, first_name, last_name')
                    .eq('business_id', authUser.business_id)
                    .in('user_id', missing);
                for (const u of users || []) {
                    nameById.set(u.user_id, [u.first_name, u.last_name].filter(Boolean).join(' '));
                }
            }
        }
        // Shared tasks (migration 069): when each is due, and the late reason.
        // Read with the admin client: the copies were already filtered above.
        const shopIds = Array.from(new Set(items.map((i: { shop_task_id?: string | null }) => i.shop_task_id).filter(Boolean))) as string[];
        const shopById = new Map<string, Record<string, unknown>>();
        if (shopIds.length > 0) {
            const { data: shops } = await createAdminClient()
                .from('ShopTask')
                .select('shop_task_id, kind, occurrence_key, period_key, opens_local, due_local, overdue_local, late_reason')
                .eq('business_id', authUser.business_id)
                .in('shop_task_id', shopIds);
            for (const t of shops || []) shopById.set(t.shop_task_id, t);
        }

        const withNames = items.map((i: { completed_by: string | null; shop_task_id?: string | null }) => ({
            ...i,
            completed_by_name: i.completed_by ? nameById.get(i.completed_by) || null : null,
            shop: i.shop_task_id ? shopById.get(i.shop_task_id) ?? null : null,
        }));

        return successResponse(orderBySchedule(withNames), `Found ${items.length} task(s)`);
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
        const authUser = await requirePermission('checklists', 'write', 'owner', 'manager');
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
            .eq('business_id', authUser.business_id)
            .single();

        if (shiftError || !shift) return errorResponse('Shift not found', 404);

        const tz = await getBusinessTimezone(shift.business_id);
        if (shift.shift_status === 'published' && hasShiftEnded(shift, businessNow(tz))) {
            return errorResponse('Cannot modify checklist after the shift has completed.', 400);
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
        // A one-off Sales Entry task: always required, completed only by
        // submitting the docket (lib/sales-entry.ts).
        const isSalesEntry = body.item_type === 'sales_entry';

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
                is_required: isSalesEntry || body.is_required === true,
                sort_order: body.sort_order ?? newSortOrder,
                status: 'pending',
                item_type: isComplianceLog ? 'compliance_log' : isSalesEntry ? 'sales_entry' : 'task',
                compliance_template_id: isComplianceLog ? body.compliance_template_id : null,
                // Typed in by hand: task re-sync never touches it.
                attach_source: 'adhoc'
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
        const authUser = await requirePermission('checklists', 'write', 'owner', 'manager');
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
                shift_status, shift_type, start_time, end_time, business_id, shift_date, employee_id,
                Employee:employee_id(
                    employee_id, first_name, last_name, role, user_id
                )
            `)
            .eq('shift_id', id)
            .eq('business_id', authUser.business_id)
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
        if (shift.shift_status === 'published' && hasShiftEnded(shift, businessNow(tz))) {
            return errorResponse('Cannot modify checklist after the shift has completed.', 400);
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

        // Fetch templates (this business's only)
        // '*': also the monthly window (migration 069) where it exists.
        const { data: templates, error: templatesError } = await supabase
            .from('ChecklistTemplate')
            .select('*')
            .eq('business_id', authUser.business_id)
            .in('template_id', template_ids);

        if (templatesError || !templates || templates.length === 0) {
            return errorResponse(templatesError?.message || 'Templates not found', 400);
        }

        // A switched-off template gives no tasks anywhere else; attaching it
        // here would add tasks the next re-sync takes away again.
        const inactive = templates.filter((t: any) => t.is_active === false);
        if (inactive.length > 0) {
            return errorResponse(`${inactive.map((t: any) => `"${t.name}"`).join(', ')} is switched off. Turn it on in Task Management first.`, 400);
        }

        const shiftDate = localDateOf(shift.shift_date);
        const employee = (shift as any)?.Employee;
        const empRole = userRole || employee?.role || 'employee';
        const orderingTemplates = templates.filter((t: any) => t.category === 'ordering');

        const [itemsRes, categoriesRes] = await Promise.all([
            supabase
                .from('ChecklistTemplateItem')
                .select('*')
                .in('template_id', templates.map((t: any) => t.template_id))
                .eq('is_active', true),
            orderingTemplates.length > 0
                ? supabase
                    .from('OrderCategory')
                    .select('category_id, category_name, responsible_role, order_days')
                    .eq('business_id', shift.business_id)
                    .eq('is_active', true)
                    .eq('is_archived', false)
                : Promise.resolve({ data: [], error: null }),
        ]);
        if (itemsRes.error) return errorResponse(itemsRes.error.message, 400);
        if (categoriesRes.error) return errorResponse(categoriesRes.error.message, 400);
        const categories = (categoriesRes.data || []) as any[];

        // An ordering template naming a category this person may not order
        // (on a day that category is ordered) is refused with the reason,
        // rather than silently attaching fewer tasks than the manager chose.
        for (const t of orderingTemplates as any[]) {
            const selectedCats: string[] = t.selected_categories || [];
            const catsToUse = selectedCats.length > 0 ? categories.filter((c: any) => selectedCats.includes(c.category_id)) : categories;
            for (const cat of catsToUse) {
                if (!categoryOrdersOnDate(cat, shiftDate)) continue;
                const respRole = cat.responsible_role ?? 'employee';
                const empName = employee ? `${employee.first_name} ${employee.last_name}` : 'assigned employee';
                if (respRole === 'owner' && empRole !== 'owner') {
                    return errorResponse(`Cannot assign checklist: Category "${cat.category_name}" is restricted to "owner" role, but the employee assigned to this shift (${empName}) is a "${empRole}".`, 400);
                }
                if (respRole === 'manager' && empRole !== 'owner' && empRole !== 'manager') {
                    return errorResponse(`Cannot assign checklist: Category "${cat.category_name}" is restricted to "manager" role, but the employee assigned to this shift (${empName}) is an "employee".`, 400);
                }
            }
        }

        // The tasks themselves come from the same builder as the automatic
        // path and task re-sync (lib/checklist-engine.ts buildTemplateTasks),
        // as 'manual' attachments: order tasks only on each category's order
        // days and always linked by order_category_id, so a later re-sync
        // keeps exactly what was attached here.
        const templateOrder = new Map<string, number>(template_ids.map((tid: string, i: number) => [tid, i]));
        // Timed and monthly-window tasks need the shift's times (migration 069).
        const contexts = await loadScheduleContexts({
            supabase,
            businessId: authUser.business_id,
            shifts: [{ shift_id: id, shift_type: shift.shift_type ?? null, shift_date: shiftDate, start_time: shift.start_time ?? null, end_time: shift.end_time ?? null }],
            templates,
            templateItems: itemsRes.data || [],
            manualByShift: { [id]: template_ids },
        });
        const built = buildTemplateTasks({
            shiftId: id,
            businessId: authUser.business_id,
            shiftDate,
            empRole,
            templates: [...templates]
                .sort((a: any, b: any) => (templateOrder.get(a.template_id) ?? 0) - (templateOrder.get(b.template_id) ?? 0))
                .map((t: any) => ({
                    template_id: t.template_id,
                    category: t.category,
                    description: t.description,
                    selected_categories: t.selected_categories,
                    window_start_day: t.window_start_day ?? null,
                    window_due_day: t.window_due_day ?? null,
                    window_due_time: t.window_due_time ?? null,
                    source: 'manual' as const,
                })),
            templateItems: (itemsRes.data || []) as any[],
            categories,
            schedule: contexts?.get(id) ?? null,
        });

        // Get current max sort_order, and append after it
        const { data: lastItem } = await supabase
            .from('ShiftChecklistItem')
            .select('sort_order')
            .eq('shift_id', id)
            .order('sort_order', { ascending: false })
            .limit(1)
            .maybeSingle();

        let currentSortOrder = (lastItem?.sort_order ?? -1) + 1;
        const newItems = built.map(item => ({ ...item, sort_order: currentSortOrder++, attach_source: 'manual' as const }));

        if (newItems.length === 0) {
            const { message, details } = explainNoTasks(templates as any[], (itemsRes.data || []) as any[], categories, shiftDate, empRole);
            return errorResponse(message, 400, { details });
        }

        const rows = await linkShopTasks(authUser.business_id, newItems, itemsRes.data || []);
        const { data: insertedItems, error: insertError } = await supabase
            .from('ShiftChecklistItem')
            .insert(rows)
            .select();

        if (insertError) return errorResponse(insertError.message, 400);

        // Remember the attachment itself, so re-syncs keep the template even
        // when role rules leave it with no tasks for a while, and bring back
        // any of its tasks that were removed from this shift earlier.
        await rememberAttachedTemplates(
            supabase,
            authUser.business_id,
            id,
            template_ids,
            ((insertedItems || []) as { order_category_id?: string | null; source_item_id?: string | null }[])
                .map(item => shiftTaskKey(item))
                .filter((k): k is string => Boolean(k)),
            authUser.user_id
        );

        return successResponse(insertedItems, `Successfully attached ${insertedItems.length} task(s)`);
    } catch (err) {
        console.error('Attach templates error:', err);
        return errorResponse('Internal server error', 500);
    }
}
